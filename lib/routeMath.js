'use strict';

function getExecutableLegRate(leg) {
  if (!leg || !leg.tradeInfo) return 0;
  var side = leg.tradeInfo.side;
  var bid = parseFloat(leg.b);
  var ask = parseFloat(leg.a);
  if (side === 'BUY') return ask > 0 ? 1 / ask : 0;
  if (side === 'SELL') return bid > 0 ? bid : 0;
  return parseFloat(leg.rate || 0);
}

function getLegFeeRate(leg, opts) {
  opts = opts || {};
  if (!leg || leg._venue === 'pancakeswap') return 0;
  return parseFloat(opts.binanceFeeRate || 0);
}

function getRouteKey(candidate) {
  if (!candidate) return '';
  return [
    candidate.a_step_from,
    candidate.a_step_to || candidate.b_step_from,
    candidate.b_step_to || candidate.c_step_from,
    candidate.c_step_to || candidate.a_step_from
  ].join('>');
}

function getVenuePath(venueConfig) {
  venueConfig = venueConfig || { a: 'binance', b: 'binance', c: 'binance' };
  return [venueConfig.a, venueConfig.b, venueConfig.c].map(function(venue) {
    return venue === 'pancakeswap' ? 'P' : 'B';
  }).join('/');
}

function calculateExecutablePath(liveRate, startAmount, opts) {
  opts = opts || {};
  startAmount = parseFloat(startAmount || 0);
  var amount = startAmount;
  var rawAmount = startAmount;
  var legs = liveRate ? [liveRate.a, liveRate.b, liveRate.c] : [];
  var legRecords = [];

  for (var i = 0; i < legs.length; i++) {
    var leg = legs[i];
    var legRate = getExecutableLegRate(leg);
    var inputAmount = amount;
    var rawOutputAmount = inputAmount * legRate;
    var legFee = getLegFeeRate(leg, opts);
    var outputAmount = rawOutputAmount * (1 - legFee);

    legRecords.push({
      symbol: leg.s,
      from: leg.stepFrom,
      to: leg.stepTo,
      side: leg.tradeInfo && leg.tradeInfo.side,
      bid: leg.b,
      ask: leg.a,
      rate: legRate,
      inputAmount: inputAmount,
      rawOutputAmount: rawOutputAmount,
      outputAmount: outputAmount,
      venue: leg._venue || 'binance',
      pool: leg._pool || null,
      feeUsed: legFee,
      poolFeeTier: leg._fee || null
    });
    amount = outputAmount;
    rawAmount = rawAmount * legRate;
  }

  return {
    rawFinalAmount: rawAmount,
    finalAmount: amount,
    rawRate: startAmount > 0 ? rawAmount / startAmount : 0,
    netRate: startAmount > 0 ? amount / startAmount : 0,
    rawPct: startAmount > 0 ? ((rawAmount / startAmount) - 1) * 100 : 0,
    netPct: startAmount > 0 ? ((amount / startAmount) - 1) * 100 : 0,
    legs: legRecords
  };
}

module.exports = {
  getExecutableLegRate: getExecutableLegRate,
  getLegFeeRate: getLegFeeRate,
  getRouteKey: getRouteKey,
  getVenuePath: getVenuePath,
  calculateExecutablePath: calculateExecutablePath
};
