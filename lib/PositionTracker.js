'use strict';

const EventEmitter = require('events');
const util = require('util');

function PositionTracker(opts) {
    if (!(this instanceof PositionTracker)) return new PositionTracker(opts);
    EventEmitter.call(this);
    this._logger = opts.logger || console;
    this._positions = {}; // symbol -> { amount, avgEntryPrice, venue, timestamp }
    this._routeHistory = [];
    this._maxExposureUSD = opts.maxExposureUSD || 100;
    this._autoHedge = opts.autoHedge !== false;
    this._hedgeSlippageBps = opts.hedgeSlippageBps || 100; // 1%
}

util.inherits(PositionTracker, EventEmitter);

PositionTracker.prototype.recordLegFill = function(routeKey, legIndex, fill) {
    const symbol = fill.to;
    const amount = parseFloat(fill.outputAmount || fill.amountOut || 0);
    const price = parseFloat(fill.price || fill.rate || 0);

    if (!this._positions[symbol]) {
        this._positions[symbol] = { amount: 0, avgEntryPrice: 0, venue: fill.venue, entries: [] };
    }

    const pos = this._positions[symbol];
    const oldAmount = pos.amount;
    pos.amount += amount;
    if (pos.amount > 0) {
        pos.avgEntryPrice = ((oldAmount * pos.avgEntryPrice) + (amount * price)) / pos.amount;
    }
    pos.entries.push({
        routeKey, legIndex, amount, price, venue: fill.venue,
        timestamp: Date.now(), txHash: fill.txHash || null
    });

    this._logger.info('[PositionTracker] ' + symbol + ' position: ' + pos.amount.toFixed(8) + ' @ avg ' + pos.avgEntryPrice.toFixed(8));
    this.emit('positionChanged', symbol, pos);

    if (Math.abs(pos.amount * price) > this._maxExposureUSD) {
        this._logger.warn('[PositionTracker] Max exposure exceeded for ' + symbol + ': $' + (pos.amount * price).toFixed(2));
        this.emit('exposureLimit', symbol, pos);
    }
};

PositionTracker.prototype.getPosition = function(symbol) {
    return this._positions[symbol] || { amount: 0, avgEntryPrice: 0, venue: null, entries: [] };
};

PositionTracker.prototype.getAllPositions = function() {
    return Object.assign({}, this._positions);
};

PositionTracker.prototype.clearPosition = function(symbol) {
    delete this._positions[symbol];
    this.emit('positionCleared', symbol);
};

PositionTracker.prototype.computeRouteExposure = function(route) {
    // After leg 1: we hold leg1.to
    // After leg 2: we hold leg2.to
    // After leg 3: we should be back to start asset
    const exposures = [];
    let currentAsset = route.startAsset;
    let currentAmount = route.startAmount;

    for (let i = 0; i < route.legs.length; i++) {
        const leg = route.legs[i];
        currentAsset = leg.to;
        currentAmount = leg.outputAmount || currentAmount * (leg.rate || 0);
        exposures.push({ asset: currentAsset, amount: currentAmount, afterLeg: i + 1 });
    }
    return exposures;
};

PositionTracker.prototype.needsHedge = function(symbol) {
    const pos = this._positions[symbol];
    if (!pos || pos.amount === 0) return false;
    return Math.abs(pos.amount) > 0.000001;
};

PositionTracker.prototype.getHedgeOrder = function(symbol, currentPrice) {
    const pos = this._positions[symbol];
    if (!pos || pos.amount === 0) return null;

    const isLong = pos.amount > 0;
    const hedgePrice = isLong 
        ? currentPrice * (1 - this._hedgeSlippageBps / 10000)
        : currentPrice * (1 + this._hedgeSlippageBps / 10000);

    return {
        symbol: symbol,
        side: isLong ? 'SELL' : 'BUY',
        type: 'MARKET',
        quantity: Math.abs(pos.amount).toFixed(8),
        reason: 'auto_hedge',
        targetPrice: hedgePrice,
        originalPosition: pos
    };
};

module.exports = PositionTracker;
