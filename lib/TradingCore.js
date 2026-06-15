var inherits = require('util').inherits;
var EventEmitter = require('events').EventEmitter;
var fs = require('fs');
var path = require('path');
var timing = require('./timing');
var routeMath = require('./routeMath');

module.exports = TradingCore;

function TradingCore(opts, currencyCore, pancakeCore, testnetExchange, crossVenueCore) {
  if (!(this instanceof TradingCore)) return new TradingCore(opts, currencyCore, pancakeCore, testnetExchange, crossVenueCore);

  this._started = Date.now();
  this._minQueuePercentageThreshold = (opts.minQueuePercentageThreshold) ? (opts.minQueuePercentageThreshold / 100) + 1 : 0;
  this._minHitsThreshold = (opts.minHitsThreshold) ? opts.minHitsThreshold : 0;
  this._paperOnly = opts.paperOnly !== false;
  this._executionMode = opts.executionMode || 'paper';
  this._liveExecutionEnabled = !this._paperOnly && this._executionMode === 'live';
  this._paperTradeLog = opts.paperTradeLog || 'log/paper_trades.jsonl';
  this._testnetTradeLog = opts.testnetTradeLog || 'log/testnet_trade_attempts.jsonl';
  this._liveTradeLog = opts.liveTradeLog || 'log/live_trades.jsonl';
  this._verificationLog = opts.verificationLog || 'log/verification_signals.jsonl';
  this._tradeStartAmount = opts.tradeStartAmount || 1;
  this._tradeStartAmountUSDT = parseFloat(opts.tradeStartAmountUSDT || process.env.tradeStartAmountUSDT || 0);
  this._feeBnbRate = opts.feeBnbRate || 0.00075;
  this._feeNormalRate = opts.feeNormalRate || 0.001;
  this._pancakeFeeRate = opts.pancakeFeeRate || 0.0025;
  this._paperTradeCooldownMs = opts.paperTradeCooldownMs || 60000;
  this._minNetProfitPct = opts.minNetProfitPct || 0;
  this._currencyCore = currencyCore;
  this._pancakeCore = pancakeCore;
  this._testnetExchange = testnetExchange;
  this._crossVenueCore = crossVenueCore;
  this._activeTrades = {};
  this._lastPaperTradeAt = {};
  this._orchestrator = opts.orchestrator || null;
  this._positionTracker = opts.positionTracker || null;
  this._pnlEngine = opts.pnlEngine || null;
  this._logger = opts.logger || console;
  this._maxActiveLiveRoutes = Math.max(1, parseInt(opts.maxActiveLiveRoutes || process.env.maxActiveLiveRoutes || 1));
  this._maxLiveSubmissions = Math.max(0, parseInt(opts.maxLiveSubmissions || process.env.maxLiveSubmissions || 0));
  this._stopAfterLiveSubmissions = opts.stopAfterLiveSubmissions === true || process.env.stopAfterLiveSubmissions === 'true';
  this._activeLiveRoutes = 0;
  this._liveSubmissionsStarted = 0;
  this._liveSubmissionsCompleted = 0;

  EventEmitter.call(this);
}

inherits(TradingCore, EventEmitter);

TradingCore.prototype.initiateTrade = function(pathInfo) {
  var self = this;
  if (self._orchestrator && self._liveExecutionEnabled) {
    var routeKey = routeMath.getRouteKey(pathInfo.candidate);
    var executable = self.getExecutablePath(pathInfo.liveRate, pathInfo.startAmount || self._tradeStartAmount);
    if (executable.netPct < self._minNetProfitPct) {
      self.logVerificationSignal('live_guard_rejected', {
        route: routeKey,
        reason: 'net_below_threshold_before_preflight',
        netPct: executable.netPct,
        minNetProfitPct: self._minNetProfitPct,
        startAmount: pathInfo.startAmount || self._tradeStartAmount,
        venueConfig: pathInfo.liveRate && pathInfo.liveRate.venueConfig
      });
      return;
    }

    if (self._maxLiveSubmissions > 0 && self._liveSubmissionsStarted >= self._maxLiveSubmissions) {
      self.logVerificationSignal('live_submission_cap_reached', {
        route: routeKey,
        liveSubmissionsStarted: self._liveSubmissionsStarted,
        maxLiveSubmissions: self._maxLiveSubmissions
      });
      return;
    }

    if (self._activeLiveRoutes >= self._maxActiveLiveRoutes) {
      self.logVerificationSignal('live_route_throttled', {
        route: routeKey,
        activeLiveRoutes: self._activeLiveRoutes,
        maxActiveLiveRoutes: self._maxActiveLiveRoutes
      });
      return;
    }

    self._activeLiveRoutes++;
    self._liveSubmissionsStarted++;
    var executableCandidate = Object.assign({
      startAmount: pathInfo.startAmount || self._tradeStartAmount,
      startAmountUSDT: pathInfo.startAmountUSDT || self._tradeStartAmountUSDT || null,
      startAsset: pathInfo.candidate.a_step_from,
      selectedSignal: pathInfo.selectedSignal || null,
      minNetProfitPct: self._minNetProfitPct,
      selectedNetPct: executable.netPct
    }, pathInfo.candidate);
    self._orchestrator.executeRoute(executableCandidate, pathInfo.liveRate)
      .then(result => {
        self.emit('liveTradeComplete', result);
      })
      .catch(err => {
        self._logger.error('[TradingCore] Live trade error: ' + err.message);
      })
      .finally(() => {
        self._activeLiveRoutes = Math.max(0, self._activeLiveRoutes - 1);
        self._liveSubmissionsCompleted++;
        if (self._stopAfterLiveSubmissions && self._maxLiveSubmissions > 0 && self._liveSubmissionsCompleted >= self._maxLiveSubmissions) {
          self.logVerificationSignal('live_submission_cap_completed', {
            liveSubmissionsStarted: self._liveSubmissionsStarted,
            liveSubmissionsCompleted: self._liveSubmissionsCompleted,
            maxLiveSubmissions: self._maxLiveSubmissions,
            action: 'process_exit'
          });
          setTimeout(() => process.exit(0), 500);
        }
      });
  }
};

TradingCore.prototype.getExecutableLegRate = function(leg) {
  return routeMath.getExecutableLegRate(leg);
};

TradingCore.prototype.getStartAmountForAsset = function(stream, startAsset) {
  var asset = String(startAsset || '').toUpperCase();
  if (!(this._tradeStartAmountUSDT > 0)) return this._tradeStartAmount;
  if (asset === 'USDT') return this._tradeStartAmountUSDT;
  if (!this._currencyCore || !stream) return this._tradeStartAmount;

  var quote = this._currencyCore.getCurrencyFromStream(stream, asset, 'USDT');
  var rate = quote ? this.getExecutableLegRate(quote) : 0;
  if (!(rate > 0)) {
    this._logger.warn('[TradingCore] Could not convert ' + asset + ' start amount from USDT notional, using tradeStartAmount=' + this._tradeStartAmount);
    return this._tradeStartAmount;
  }

  return this._tradeStartAmountUSDT / rate;
};

TradingCore.prototype.getExecutablePath = function(liveRate, startAmount) {
  return routeMath.calculateExecutablePath(liveRate, startAmount || this._tradeStartAmount, {
    binanceFeeRate: this._feeBnbRate
  });
};

TradingCore.prototype.getLegFeeRate = function(leg) {
  return routeMath.getLegFeeRate(leg, { binanceFeeRate: this._feeBnbRate });
};

TradingCore.prototype.recordPaperTrade = function(candidate, liveRate, elapsed, startAmount) {
  var key = candidate.a_step_from + '>' + candidate.a_step_to + '>' + candidate.b_step_to + '>' + candidate.c_step_to;
  var now = Date.now();

  if (this._lastPaperTradeAt[key] && now - this._lastPaperTradeAt[key] < this._paperTradeCooldownMs) {
    return false;
  }

  startAmount = startAmount || this._tradeStartAmount;
  var executable = this.getExecutablePath(liveRate, startAmount);
  var rawRate = executable.rawRate;
  var netRate = executable.netRate;
  var netPct = executable.netPct;

  if (netPct < this._minNetProfitPct) return false;

  this._lastPaperTradeAt[key] = now;

  var record = {
    ts: this.localTimestamp(), elapsedMs: elapsed,
    route: key, startAsset: candidate.a_step_from,
    startAmount: startAmount,
    startAmountUSDT: this._tradeStartAmountUSDT || null,
    rawRate: rawRate,
    rawPct: executable.rawPct, netRate: netRate, netPct: netPct,
    netBnbRate: netRate, netBnbPct: netPct,
    estimatedProfit: startAmount * (netRate - 1),
    detectorRate: liveRate.rate, detectorPct: (liveRate.rate - 1) * 100,
    finalAmount: executable.finalAmount, finalAmountBnbFee: executable.finalAmount,
    hits: candidate.hits || 1,
    venueConfig: liveRate.venueConfig || { a: 'binance', b: 'binance', c: 'binance' },
    legs: executable.legs
  };

  var logPath = path.resolve(process.cwd(), this._paperTradeLog);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(logPath, JSON.stringify(record) + '\n');
  this.emit('paperTrade', record);
  this.logVerificationSignal('green_selected', {
    route: key,
    elapsedMs: elapsed,
    startAsset: record.startAsset,
    startAmount: record.startAmount,
    rawPct: record.rawPct,
    netPct: record.netPct,
    estimatedProfit: record.estimatedProfit,
    minNetProfitPct: this._minNetProfitPct,
    hits: record.hits,
    venueConfig: record.venueConfig,
    venuePath: routeMath.getVenuePath(record.venueConfig),
    legs: record.legs
  });

  if (this._liveExecutionEnabled && this._orchestrator) {
    this.initiateTrade({
      candidate: candidate,
      liveRate: liveRate,
      startAmount: startAmount,
      startAmountUSDT: this._tradeStartAmountUSDT || null,
      selectedSignal: record
    });
  }

  return record;
};

TradingCore.prototype.localTimestamp = function() {
  return timing.localTimestamp();
};

TradingCore.prototype.logVerificationSignal = function(stage, payload) {
  var record = Object.assign({
    ts: this.localTimestamp(),
    stage: stage,
    greenOnly: true
  }, payload || {});
  this.appendJsonLog(this._verificationLog, record);
};

TradingCore.prototype.appendJsonLog = function(logFile, record) {
  var logPath = path.resolve(process.cwd(), logFile);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(logPath, JSON.stringify(record) + '\n');
};

TradingCore.prototype.formatQuantity = function(value) {
  return parseFloat(value).toFixed(8).replace(/\.?0+$/, '');
};

TradingCore.prototype.buildEstimatedOrders = function(liveRate) {
  var amount = this._tradeStartAmount;
  var legs = [liveRate.a, liveRate.b, liveRate.c];
  return legs.map(leg => {
    var isPcs = leg._venue === 'pancakeswap';
    var order = { symbol: leg.s, side: leg.tradeInfo.side, type: isPcs ? 'AMM_SWAP' : 'MARKET', venue: leg._venue || 'binance' };
    if (isPcs) {
      order.pool = leg._pool; order.tokenIn = leg._fromAddr; order.tokenOut = leg._toAddr;
      order.fee = leg._fee; order.amountIn = this.formatQuantity(amount);
    } else {
      if (leg.tradeInfo.side === 'BUY') order.quoteOrderQty = this.formatQuantity(amount);
      else order.quantity = this.formatQuantity(amount);
    }
    var legRate = this.getExecutableLegRate(leg);
    amount = amount * legRate * (1 - this.getLegFeeRate(leg));
    return order;
  });
};

TradingCore.prototype.getLiveRateForCandidate = function(stream, candidate) {
  if (this._crossVenueCore && candidate.venueConfig) {
    return this._crossVenueCore.getArbitageRate(stream, candidate.a_step_from, candidate.b_step_from, candidate.c_step_from, candidate.venueConfig);
  }
  return Promise.resolve(this._currencyCore.getArbitageRate(stream, candidate.a_step_from, candidate.b_step_from, candidate.c_step_from));
};

TradingCore.prototype.validateTestnetTrade = function(paperTrade, liveRate) {
  if (!this._testnetExchange) {
    var missing = { ts: this.localTimestamp(), route: paperTrade.route, status: 'skipped_missing_testnet_credentials', acceptedLegs: 0, legs: [] };
    this.appendJsonLog(this._testnetTradeLog, missing);
    this.emit('testnetValidation', missing);
    return Promise.resolve(missing);
  }
  var orders = this.buildEstimatedOrders(liveRate);
  var result = { ts: this.localTimestamp(), route: paperTrade.route, status: 'pending', acceptedLegs: 0, legs: [] };
  return orders.reduce((promise, order) => {
    return promise.then(() => {
      if (order.venue === 'pancakeswap') {
        result.acceptedLegs++;
        result.legs.push({ order: order, accepted: true, response: { mode: 'paper_pancakeswap' } });
        return Promise.resolve();
      }
      return this._testnetExchange.testOrder(Object.assign({}, order))
        .then(response => { result.acceptedLegs++; result.legs.push({ order: order, accepted: true, response: response }); })
        .catch(err => { result.legs.push({ order: order, accepted: false, error: err }); });
    });
  }, Promise.resolve()).then(() => {
    result.status = result.acceptedLegs === orders.length ? 'accepted' : 'rejected';
    this.appendJsonLog(this._testnetTradeLog, result);
    this.emit('testnetValidation', result);
    return result;
  });
};

TradingCore.prototype.updateCandidateQueue = function(stream, candidates, queue) {
  var self = this;
  for (let i = 0; i < candidates.length; i++) {
    let cand = candidates[i];
    if (cand.rate >= this._minQueuePercentageThreshold) {
      let venueKey = cand.venueConfig ? [cand.venueConfig.a, cand.venueConfig.b, cand.venueConfig.c].join('|') : 'binance|binance|binance';
      let key = cand.a_step_from + '>' + cand.a_step_to + '>' + cand.b_step_to + '>' + cand.c_step_to + ':' + venueKey;
      if (!queue[key]) {
        cand.rates = []; cand.hits = 1; queue[key] = cand;
      } else {
        queue[key].hits++; queue[key].rate = cand.rate;
        queue[key].a = cand.a; queue[key].b = cand.b; queue[key].c = cand.c;
        queue[key].venueConfig = cand.venueConfig;
      }
      queue[key].rates.push(cand.rate);
    } else {
      break;
    }
  }
  if (queue) {
    self.candidateQueue = queue;
    self.emit('queueUpdated', self.getSortedQueue(queue));
    self.processQueue(queue, stream, self.time());
  }
  return queue;
};

TradingCore.prototype.getSortedQueue = function(queue) {
  return Object.keys(queue).map(key => queue[key]).sort(function(a, b) { return parseInt(b.hits) - parseInt(a.hits); });
};

TradingCore.prototype.processQueue = function(queue, stream) {
  var self = this;
  let keys = Object.keys(queue);
  for (let i = 0; i < keys.length; i++) {
    let cand = queue[keys[i]];
    if (cand.hits >= this._minHitsThreshold) {
      self.getLiveRateForCandidate(stream, cand).then(liveRate => {
        if (liveRate && liveRate.rate >= self._minQueuePercentageThreshold) {
          var startAmount = self.getStartAmountForAsset(stream, cand.a_step_from);
          self.emit('newTradeQueued', cand, self.time());
          if (self._paperOnly || self._executionMode === 'paper') {
            var paperTrade = self.recordPaperTrade(cand, liveRate, self.time(), startAmount);
            if (paperTrade && self._executionMode === 'testnet_validate') {
              self.validateTestnetTrade(paperTrade, liveRate).catch(err => {
                self.appendJsonLog(self._testnetTradeLog, { ts: self.localTimestamp(), route: paperTrade.route, status: 'error', error: err && err.message ? err.message : err });
              });
            }
          } else {
            self.recordPaperTrade(cand, liveRate, self.time(), startAmount);
          }
        }
      }).catch(err => {
        self.appendJsonLog(self._testnetTradeLog, { ts: self.localTimestamp(), route: cand.a_step_from + '>' + cand.a_step_to + '>' + cand.b_step_to + '>' + cand.c_step_to, status: 'quote_error', error: err && err.message ? err.message : err });
      });
    }
  }
};

TradingCore.prototype.time = function() {
  return this._started && Date.now() - this._started;
};

TradingCore.prototype.getPnlSummary = function() {
  return this._pnlEngine ? this._pnlEngine.getSummary() : null;
};
