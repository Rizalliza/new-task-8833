'use strict';

const EventEmitter = require('events');
const util = require('util');

function ExecutionOrchestrator(opts) {
    if (!(this instanceof ExecutionOrchestrator)) return new ExecutionOrchestrator(opts);
    EventEmitter.call(this);
    this._binanceExecutor = opts.binanceExecutor;
    this._pancakeExecutor = opts.pancakeExecutor;
    this._positionTracker = opts.positionTracker;
    this._pnlEngine = opts.pnlEngine;
    this._logger = opts.logger || console;
    this._abortOnFailure = opts.abortOnFailure !== false;
    this._autoHedge = opts.autoHedge !== false;
    this._maxLegDurationMs = opts.maxLegDurationMs || 30000;
    this._minProfitThresholdUSD = opts.minProfitThresholdUSD || 0.5;
}

util.inherits(ExecutionOrchestrator, EventEmitter);

ExecutionOrchestrator.prototype.executeRoute = async function(route, liveRate) {
    const routeKey = route.a_step_from + '>' + route.a_step_to + '>' + route.b_step_to + '>' + route.c_step_to;
    const startTime = Date.now();
    const legResults = [];
    let currentAmount = route.startAmount;
    let status = 'pending';

    this._logger.info('[ExecutionOrchestrator] Starting route: ' + routeKey + ' amount=' + currentAmount + ' ' + route.startAsset);

    const legs = [
        { index: 0, venue: liveRate.a._venue, data: liveRate.a, order: this._buildOrder(liveRate.a, currentAmount) },
        { index: 1, venue: liveRate.b._venue, data: liveRate.b, order: this._buildOrder(liveRate.b, currentAmount) },
        { index: 2, venue: liveRate.c._venue, data: liveRate.c, order: this._buildOrder(liveRate.c, currentAmount) }
    ];

    for (let i = 0; i < legs.length; i++) {
        const leg = legs[i];
        const legStart = Date.now();

        try {
            let result;
            if (leg.venue === 'pancakeswap') {
                result = await this._pancakeExecutor.executeSwap(leg.order);
            } else {
                result = await this._binanceExecutor.executeOrder(leg.order);
            }

            result.legIndex = i;
            result.durationMs = Date.now() - legStart;
            legResults.push(result);

            if (result.status === 'failed') {
                this._logger.error('[ExecutionOrchestrator] Leg ' + i + ' failed: ' + result.error);
                status = 'aborted';

                if (this._abortOnFailure) {
                    await this._handleAbort(routeKey, legResults, legs, i);
                    break;
                }
            } else if (result.status === 'success' || result.status === 'dry_run') {
                // Update position tracker
                this._positionTracker.recordLegFill(routeKey, i, {
                    from: leg.data.stepFrom,
                    to: leg.data.stepTo,
                    outputAmount: result.executedQty || result.amountOut || leg.order.quantity || leg.order.amountIn,
                    price: result.avgPrice || leg.data.b,
                    venue: leg.venue,
                    txHash: result.txHash || result.orderId
                });

                // Update running amount for next leg
                if (result.executedQty) {
                    currentAmount = parseFloat(result.executedQty);
                } else if (result.amountOut) {
                    currentAmount = parseFloat(result.amountOut);
                }

                this._logger.info('[ExecutionOrchestrator] Leg ' + i + ' completed: ' + leg.data.stepFrom + '->' + leg.data.stepTo + ' got=' + currentAmount);
            }

        } catch (err) {
            this._logger.error('[ExecutionOrchestrator] Leg ' + i + ' exception: ' + err.message);
            legResults.push({ status: 'error', error: err.message, legIndex: i });
            status = 'aborted';
            await this._handleAbort(routeKey, legResults, legs, i);
            break;
        }

        if (Date.now() - legStart > this._maxLegDurationMs) {
            this._logger.warn('[ExecutionOrchestrator] Leg ' + i + ' timeout');
            status = 'timeout';
            break;
        }
    }

    // Compute final P&L
    const finalAmount = legResults.length > 0 && legResults[legResults.length - 1].status === 'success' 
        ? currentAmount : 0;
    const grossProfit = finalAmount - route.startAmount;
    const totalGas = legResults.reduce((sum, r) => sum + (r.gasCostBNB || 0), 0);

    const tradeRecord = {
        route: routeKey,
        venueConfig: route.venueConfig,
        startAsset: route.startAsset || route.a_step_from,
        startAmount: route.startAmount || 1,
        finalAmount: finalAmount,
        grossProfit: grossProfit,
        gasCostBNB: totalGas,
        gasCostUSD: totalGas * 600, // Approx BNB price
        feesPaid: 0,
        legs: legResults,
        durationMs: Date.now() - startTime,
        status: status
    };

    this._pnlEngine.recordTrade(tradeRecord);

    if (status === 'success' || (status === 'pending' && legResults.every(r => r.status === 'success' || r.status === 'dry_run'))) {
        this.emit('routeCompleted', routeKey, tradeRecord);
    } else {
        this.emit('routeFailed', routeKey, tradeRecord);
    }

    return tradeRecord;
};

ExecutionOrchestrator.prototype._buildOrder = function(legData, amount) {
    const isPcs = legData._venue === 'pancakeswap';
    if (isPcs) {
        return {
            tokenIn: legData._fromAddr,
            tokenOut: legData._toAddr,
            fee: legData._fee || 2500,
            amountIn: amount.toFixed(8),
            decimalsIn: legData._fromDec || 18,
            decimalsOut: legData._toDec || 18,
            pool: legData._pool,
            symbol: legData.s,
            side: legData.tradeInfo.side
        };
    } else {
        const order = {
            symbol: legData.s,
            side: legData.tradeInfo.side,
            type: 'MARKET'
        };
        if (legData.tradeInfo.side === 'BUY') {
            order.quoteOrderQty = amount.toFixed(8);
        } else {
            order.quantity = amount.toFixed(8);
        }
        return order;
    }
};

ExecutionOrchestrator.prototype._handleAbort = async function(routeKey, legResults, legs, failedIndex) {
    this._logger.warn('[ExecutionOrchestrator] Aborting route ' + routeKey + ' after leg ' + failedIndex);

    if (!this._autoHedge) return;

    // Determine current exposure
    const lastSuccess = legResults.slice().reverse().find(r => r.status === 'success');
    if (!lastSuccess) return;

    const failedLeg = legs[failedIndex];
    const exposedAsset = failedLeg.data.stepFrom;

    this._logger.info('[ExecutionOrchestrator] Auto-hedge: attempting to offload ' + exposedAsset);

    // Try to hedge back to start asset via available venue
    // This is simplified - in production you'd check balances and available pairs
    this.emit('hedgeRequired', {
        routeKey,
        exposedAsset,
        targetAsset: legs[0].data.stepFrom,
        reason: 'leg_' + failedIndex + '_failed'
    });
};

module.exports = ExecutionOrchestrator;
