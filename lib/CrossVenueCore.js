var EventEmitter = require('events').EventEmitter;
var inherits = require('util').inherits;

module.exports = CrossVenueCore;

function CrossVenueCore(opts) {
  if (!(this instanceof CrossVenueCore)) return new CrossVenueCore(opts);

  this._binanceCore = opts.binanceCore;
  this._pancakeCore = opts.pancakeCore;
  this._logger = opts.logger || console;
  this._minPancakeLiquidity = opts.minPancakeLiquidity || '1000000000000000000';
  this._enabledVenues = opts.enabledVenues || ['binance', 'pancakeswap'];
  this._pancakeTokenAllowlist = opts.pancakeTokenAllowlist || [];
  this._routeTokenAllowlist = opts.routeTokenAllowlist && opts.routeTokenAllowlist.length ? opts.routeTokenAllowlist : this._pancakeTokenAllowlist;
  this._includeBinanceOnlyRoutes = opts.includeBinanceOnlyRoutes !== false;
  this._paperOnly = opts.paperOnly !== false;

  EventEmitter.call(this);
}

inherits(CrossVenueCore, EventEmitter);

// Get currency from either Binance stream or PancakeSwap
CrossVenueCore.prototype.getCurrencyFromStream = async function (stream, fromCur, toCur, preferredVenue) {
  preferredVenue = preferredVenue || 'binance';

  // Try Binance first if preferred or if PancakeSwap not enabled
  if (this._enabledVenues.indexOf('binance') !== -1 && preferredVenue === 'binance') {
    var binanceResult = this._getBinanceCurrency(stream, fromCur, toCur);
    if (binanceResult) return binanceResult;
  }

  // Try PancakeSwap
  if (this._enabledVenues.indexOf('pancakeswap') !== -1) {
    try {
      var pcsResult = await this._getPancakeCurrency(fromCur, toCur);
      if (pcsResult) return pcsResult;
    } catch (err) {
      this._logger.warn('[PancakeSwap] Quote skipped for ' + fromCur + '->' + toCur + ': ' + err.message);
    }
  }

  // Fallback to Binance only for generic lookups. A requested Pancake leg must stay Pancake.
  if (this._enabledVenues.indexOf('binance') !== -1 && preferredVenue !== 'binance' && preferredVenue !== 'pancakeswap') {
    return this._getBinanceCurrency(stream, fromCur, toCur);
  }

  return null;
};

CrossVenueCore.prototype._getBinanceCurrency = function (stream, fromCur, toCur) {
  if (!stream || !fromCur || !toCur) return null;

  var currency = stream.obj[toCur + fromCur];
  if (currency) {
    currency = Object.assign({}, currency);
    currency.flipped = false;
    currency.rate = (1 / parseFloat(currency.a));
    currency._venue = 'binance';
  } else {
    currency = stream.obj[fromCur + toCur];
    if (!currency) return null;
    currency = Object.assign({}, currency);
    currency.flipped = true;
    currency.rate = parseFloat(currency.b);
    currency._venue = 'binance';
  }

  currency.stepFrom = fromCur;
  currency.stepTo = toCur;
  currency.tradeInfo = {
    symbol: currency.s,
    side: currency.flipped ? 'SELL' : 'BUY',
    type: 'MARKET',
    quantity: 1,
    venue: 'binance'
  };

  return currency;
};

CrossVenueCore.prototype._getPancakeCurrency = async function (fromCur, toCur) {
  if (!this._pancakeCore) return null;
  if (!this.isPancakeTokenAllowed(fromCur) || !this.isPancakeTokenAllowed(toCur)) return null;
  if (this._pancakeCore.hasToken && (!this._pancakeCore.hasToken(fromCur) || !this._pancakeCore.hasToken(toCur))) {
    return null;
  }

  var ticker = await this._pancakeCore.getTicker(fromCur, toCur);
  if (!ticker) return null;

  // Check minimum liquidity
  try {
    if (BigInt(ticker.B) < BigInt(this._minPancakeLiquidity)) {
      return null;
    }
  } catch (e) {
    // If BigInt fails, skip liquidity check
  }

  ticker.flipped = false;
  ticker.rate = parseFloat(ticker.b);
  ticker.stepFrom = fromCur;
  ticker.stepTo = toCur;
  ticker.tradeInfo = {
    symbol: ticker.s,
    side: 'SELL',
    type: 'MARKET',
    quantity: 1,
    venue: 'pancakeswap',
    pool: ticker._pool,
    fee: ticker._fee,
    fromAddr: ticker._fromAddr,
    toAddr: ticker._toAddr
  };

  return ticker;
};

CrossVenueCore.prototype.isPancakeTokenAllowed = function (symbol) {
  if (!this._pancakeTokenAllowlist.length) return true;
  return this._pancakeTokenAllowlist.indexOf(String(symbol).toUpperCase()) !== -1;
};

CrossVenueCore.prototype.configUsesPancake = function (venueConfig) {
  return venueConfig.a === 'pancakeswap' || venueConfig.b === 'pancakeswap' || venueConfig.c === 'pancakeswap';
};

CrossVenueCore.prototype.routePassesPancakeAllowlist = function (a, b, c, venueConfig) {
  if (!this._pancakeTokenAllowlist.length) return true;
  if (venueConfig.a === 'pancakeswap' && (!this.isPancakeTokenAllowed(a) || !this.isPancakeTokenAllowed(b))) return false;
  if (venueConfig.b === 'pancakeswap' && (!this.isPancakeTokenAllowed(b) || !this.isPancakeTokenAllowed(c))) return false;
  if (venueConfig.c === 'pancakeswap' && (!this.isPancakeTokenAllowed(c) || !this.isPancakeTokenAllowed(a))) return false;
  return true;
};

CrossVenueCore.prototype.routePassesTokenAllowlist = function (a, b, c) {
  if (!this._routeTokenAllowlist.length) return true;
  return [a, b, c].every(symbol => this._routeTokenAllowlist.indexOf(String(symbol).toUpperCase()) !== -1);
};

CrossVenueCore.prototype.filterCandidatesByTokenAllowlist = function (candidates) {
  if (!this._routeTokenAllowlist.length) return candidates;
  return candidates.filter(candidate => this.routePassesTokenAllowlist(
    candidate.a_step_from,
    candidate.b_step_from,
    candidate.c_step_from
  ));
};

// Get arbitrage rate for a 3-leg route with mixed venues
CrossVenueCore.prototype.getArbitageRate = async function (stream, step1, step2, step3, venueConfig) {
  venueConfig = venueConfig || { a: 'binance', b: 'binance', c: 'pancakeswap' };

  var ret = {
    a: await this.getCurrencyFromStream(stream, step1, step2, venueConfig.a),
    b: await this.getCurrencyFromStream(stream, step2, step3, venueConfig.b),
    c: await this.getCurrencyFromStream(stream, step3, step1, venueConfig.c)
  };

  if (!ret.a || !ret.b || !ret.c) return null;

  ret.rate = (ret.a.rate) * (ret.b.rate) * (ret.c.rate);
  ret.venueConfig = venueConfig;
  return ret;
};

// Generate candidates with one PancakeSwap leg (Option A default)
CrossVenueCore.prototype.getCrossVenueCandidates = async function (stream, options) {
  var matches = [];
  var paths = options.paths || ['ETH', 'BNB'];
  var start = options.start || 'BTC';

  var pancackeEnabled = this._enabledVenues.indexOf('pancakeswap') !== -1;
  if (this._enabledVenues.indexOf('binance') !== -1 && (!pancackeEnabled || this._includeBinanceOnlyRoutes) && this._binanceCore && this._binanceCore.getDynamicCandidatesFromStream) {
    matches = matches.concat(this.filterCandidatesByTokenAllowlist(this._binanceCore.getDynamicCandidatesFromStream(stream, options)));
  }

  if (!pancackeEnabled) {
    if (matches.length) {
      matches.sort(function (a, b) { return parseFloat(b.rate) - parseFloat(a.rate); });
    }
    return matches;
  }

  for (let p = 0; p < paths.length; p++) {
    var c1 = await this._getCandidatesForConfig(stream, start, paths[p], { a: 'pancakeswap', b: 'binance', c: 'binance' });
    var c2 = await this._getCandidatesForConfig(stream, start, paths[p], { a: 'binance', b: 'pancakeswap', c: 'binance' });
    var c3 = await this._getCandidatesForConfig(stream, start, paths[p], { a: 'binance', b: 'binance', c: 'pancakeswap' });
    matches = matches.concat(c1, c2, c3);
  }

  if (matches.length) {
    matches.sort(function (a, b) { return parseFloat(b.rate) - parseFloat(a.rate); });
  }

  return matches;
};

CrossVenueCore.prototype._getCandidatesForConfig = async function (stream, aPair, bPair, venueConfig) {
  var keys = {
    a: aPair.toUpperCase(),
    b: bPair.toUpperCase(),
    c: null
  };

  var apairs = stream.markets[keys.a];
  var bpairs = stream.markets[keys.b];
  if (!apairs || !bpairs) return [];

  var akeys = {};
  apairs.forEach(obj => { akeys[obj.s.replace(keys.a, '')] = obj; });
  delete akeys[keys.b];

  var bmatches = [];

  var jobs = [];
  for (let i = 0; i < bpairs.length; i++) {
    var bPairTicker = bpairs[i];
    var key = bPairTicker.s.replace(keys.b, '');

    if (akeys[key] && this.routePassesTokenAllowlist(keys.a, keys.b, key) && this.routePassesPancakeAllowlist(keys.a, keys.b, key, venueConfig)) {
      jobs.push(this.getArbitageRate(stream, keys.a, keys.b, key, venueConfig).then(comparison => {
      if (comparison && comparison.rate > 0) {
        var dt = new Date();
        var triangle = {
          ws_ts: comparison.a.E || Date.now(),
          ts: +dt,
          dt: dt,
          a: comparison.a,
          a_symbol: comparison.a.s,
          a_step_from: comparison.a.stepFrom,
          a_step_to: comparison.a.stepTo,
          a_step_type: comparison.a.tradeInfo.side,
          a_bid_price: comparison.a.b,
          a_ask_price: comparison.a.a,
          a_venue: comparison.a._venue,

          b: comparison.b,
          b_symbol: comparison.b.s,
          b_step_from: comparison.b.stepFrom,
          b_step_to: comparison.b.stepTo,
          b_step_type: comparison.b.tradeInfo.side,
          b_bid_price: comparison.b.b,
          b_ask_price: comparison.b.a,
          b_venue: comparison.b._venue,

          c: comparison.c,
          c_symbol: comparison.c.s,
          c_step_from: comparison.c.stepFrom,
          c_step_to: comparison.c.stepTo,
          c_step_type: comparison.c.tradeInfo.side,
          c_bid_price: comparison.c.b,
          c_ask_price: comparison.c.a,
          c_venue: comparison.c._venue,

          rate: comparison.rate,
          venueConfig: venueConfig,
          venuePath: [comparison.a._venue, comparison.b._venue, comparison.c._venue].map(venue => venue === 'pancakeswap' ? 'P' : 'B').join('/')
        };
        return triangle;
      }
      return null;
      }));
    }
  }

  var results = await Promise.all(jobs);
  results.forEach(triangle => {
    if (triangle) bmatches.push(triangle);
  });

  return bmatches;
};

CrossVenueCore.prototype.requoteLeg = async function(leg) {
  if (!leg || !leg.data) return { ok: false, error: 'missing_leg' };

  var venue = leg.venue || leg.data._venue || 'binance';
  var quote = leg.data;

  if (venue === 'pancakeswap') {
    quote = await this._getPancakeCurrency(leg.data.stepFrom, leg.data.stepTo);
    if (!quote) return { ok: false, error: 'pancakeswap_requote_unavailable' };
  }

  var side = quote.tradeInfo && quote.tradeInfo.side;
  var bid = parseFloat(quote.b);
  var ask = parseFloat(quote.a);
  var rate = parseFloat(quote.rate);
  if (side === 'BUY' && !(ask > 0)) return { ok: false, error: 'missing_ask', quote: quote };
  if (side === 'SELL' && !(bid > 0) && !(rate > 0)) return { ok: false, error: 'missing_bid', quote: quote };

  var input = parseFloat((leg.order && (leg.order.amountIn || leg.order.quoteOrderQty || leg.order.quantity)) || 0);
  var executableRate = side === 'BUY' ? 1 / ask : (rate || bid);
  return { ok: input > 0 && executableRate > 0, quote: quote, simulatedOutput: input * executableRate };
};

module.exports = CrossVenueCore;
