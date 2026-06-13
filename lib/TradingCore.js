var inherits = require('util').inherits;
var EventEmitter = require('events').EventEmitter;
var fs = require('fs');
var path = require('path');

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
  this._tradeStartAmount = opts.tradeStartAmount || 1;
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

  EventEmitter.call(this);
}

inherits(TradingCore, EventEmitter);

TradingCore.prototype.initiateTrade = function(pathInfo) {
  var self = this;
  if (self._orchestrator && self._liveExecutionEnabled) {
    self._orchestrator.executeRoute(pathInfo.candidate, pathInfo.liveRate)
      .then(result => {
        self.emit('liveTradeComplete', result);
      })
      .catch(err => {
        self._logger.error('[TradingCore] Live trade error: ' + err.message);
      });
  }
};

TradingCore.prototype.getExecutableLegRate = function(leg) {
  if (!leg || !leg.tradeInfo) return 0;
  var side = leg.tradeInfo.side;
  var bid = parseFloat(leg.b);
  var ask = parseFloat(leg.a);
  if (side === 'BUY') return ask > 0 ? 1 / ask : 0;
  if (side === 'SELL') return bid > 0 ? bid : 0;
  return 0;
};

TradingCore.prototype.getExecutablePath = function(liveRate) {
  var amount = this._tradeStartAmount;
  var rawAmount = amount;
  var legs = [liveRate.a, liveRate.b, liveRate.c];
  var legRecords = [];

  for (let i = 0; i < legs.length; i++) {
    var leg = legs[i];
    var legRate = this.getExecutableLegRate(leg);
    var inputAmount = amount;
    var rawOutputAmount = inputAmount * legRate;
    var legFee = this.getLegFeeRate(leg);
    var outputAmount = rawOutputAmount * (1 - legFee);

    legRecords.push({
      symbol: leg.s, from: leg.stepFrom, to: leg.stepTo,
      side: leg.tradeInfo.side, bid: leg.b, ask: leg.a,
      rate: legRate, inputAmount: inputAmount,
      rawOutputAmount: rawOutputAmount, outputAmount: outputAmount,
      venue: leg._venue || 'binance', pool: leg._pool || null,
      feeUsed: legFee
    });
    amount = outputAmount;
    rawAmount = rawAmount * legRate;
  }

  return {
    rawFinalAmount: rawAmount, finalAmount: amount,
    rawRate: this._tradeStartAmount > 0 ? rawAmount / this._tradeStartAmount : 0,
    netRate: this._tradeStartAmount > 0 ? amount / this._tradeStartAmount : 0,
    legs: legRecords
  };
};

TradingCore.prototype.getLegFeeRate = function(leg) {
  if (!leg || leg._venue === 'pancakeswap') return 0;
  return this._feeBnbRate;
};

TradingCore.prototype.recordPaperTrade = function(candidate, liveRate, elapsed) {
  var key = candidate.a_step_from + '>' + candidate.a_step_to + '>' + candidate.b_step_to + '>' + candidate.c_step_to;
  var now = Date.now();

  if (this._lastPaperTradeAt[key] && now - this._lastPaperTradeAt[key] < this._paperTradeCooldownMs) {
    return false;
  }

  var executable = this.getExecutablePath(liveRate);
  var rawRate = executable.rawRate;
  var netRate = executable.netRate;
  var netPct = (netRate - 1) * 100;

  if (netPct < this._minNetProfitPct) return false;

  this._lastPaperTradeAt[key] = now;

  var record = {
    ts: new Date(now).toISOString(), elapsedMs: elapsed,
    route: key, startAsset: candidate.a_step_from,
    startAmount: this._tradeStartAmount, rawRate: rawRate,
    rawPct: (rawRate - 1) * 100, netRate: netRate, netPct: netPct,
    netBnbRate: netRate, netBnbPct: netPct,
    estimatedProfit: this._tradeStartAmount * (netRate - 1),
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

  if (this._liveExecutionEnabled && this._orchestrator) {
    this.initiateTrade({ candidate: candidate, liveRate: liveRate });
  }

  return record;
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
    var missing = { ts: new Date().toISOString(), route: paperTrade.route, status: 'skipped_missing_testnet_credentials', acceptedLegs: 0, legs: [] };
    this.appendJsonLog(this._testnetTradeLog, missing);
    this.emit('testnetValidation', missing);
    return Promise.resolve(missing);
  }
  var orders = this.buildEstimatedOrders(liveRate);
  var result = { ts: new Date().toISOString(), route: paperTrade.route, status: 'pending', acceptedLegs: 0, legs: [] };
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
          self.emit('newTradeQueued', cand, self.time());
          if (self._paperOnly || self._executionMode === 'paper') {
            var paperTrade = self.recordPaperTrade(cand, liveRate, self.time());
            if (paperTrade && self._executionMode === 'testnet_validate') {
              self.validateTestnetTrade(paperTrade, liveRate).catch(err => {
                self.appendJsonLog(self._testnetTradeLog, { ts: new Date().toISOString(), route: paperTrade.route, status: 'error', error: err && err.message ? err.message : err });
              });
            }
          } else {
            self.recordPaperTrade(cand, liveRate, self.time());
          }
        }
      }).catch(err => {
        self.appendJsonLog(self._testnetTradeLog, { ts: new Date().toISOString(), route: cand.a_step_from + '>' + cand.a_step_to + '>' + cand.b_step_to + '>' + cand.c_step_to, status: 'quote_error', error: err && err.message ? err.message : err });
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
