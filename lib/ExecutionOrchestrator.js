'use strict';

const EventEmitter = require('events');
const util = require('util');
const runLeg1 = require('./leg1');
const runLeg2 = require('./leg2');
const runLeg3 = require('./leg3');
const legRunner = require('./legRunner');
const fs = require('fs');
const path = require('path');
const timing = require('./timing');
const routeMath = require('./routeMath');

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
    this._quoteProvider = opts.quoteProvider || null;
    this._legAmounts = opts.legAmounts || null;
    this._concurrentLegExecution = opts.concurrentLegExecution === true || process.env.concurrentLegExecution === 'true';
    this._requireAllLegSimulations = opts.requireAllLegSimulations !== false;
    this._verificationLog = opts.verificationLog || 'log/verification_signals.jsonl';
    this._feeBnbRate = parseFloat(opts.feeBnbRate || process.env.feeBnbRate || 0.00075);
}

util.inherits(ExecutionOrchestrator, EventEmitter);

ExecutionOrchestrator.prototype.executeRoute = async function(route, liveRate) {
    const routeKey = route.a_step_from + '>' + route.a_step_to + '>' + route.b_step_to + '>' + route.c_step_to;
    const startTime = Date.now();
    let status = 'pending';

    this._logger.info('[ExecutionOrchestrator] Starting funded-leg route: ' + routeKey + ' startAmount=' + (route.startAmount || 1) + ' ' + (route.startAsset || route.a_step_from));

    const legs = this._buildLegs(route, liveRate);
    const runners = [runLeg1, runLeg2, runLeg3];
    const preflight = await this._simulateLegs(routeKey, legs);
    const rejectedPreflight = preflight.filter(result => !result.ok);
    const preflightSummary = this._summarizePreflight(route, preflight);
    const minNetProfitPct = parseFloat(route.minNetProfitPct || process.env.minNetProfitPct || 0);

    this._appendVerificationLog({
        stage: 'preflight_simulated',
        route: routeKey,
        greenOnly: true,
        allPassed: rejectedPreflight.length === 0,
        rejectedLegs: rejectedPreflight.length,
        selectedNetPct: route.selectedNetPct,
        minNetProfitPct: minNetProfitPct,
        preflightNetPct: preflightSummary.netPct,
        preflightFinalAmount: preflightSummary.finalAmount,
        legs: preflight.map(this._formatSimulationForLog)
    });

    if (this._requireAllLegSimulations && (rejectedPreflight.length > 0 || preflightSummary.netPct < minNetProfitPct)) {
        const profitabilityRejected = rejectedPreflight.length === 0 && preflightSummary.netPct < minNetProfitPct;
        if (profitabilityRejected) {
            this._appendVerificationLog({
                stage: 'preflight_profitability_rejected',
                route: routeKey,
                greenOnly: true,
                selectedNetPct: route.selectedNetPct,
                preflightNetPct: preflightSummary.netPct,
                minNetProfitPct: minNetProfitPct,
                startAmount: route.startAmount || 1,
                finalAmount: preflightSummary.finalAmount,
                reason: 'preflight_net_below_threshold'
            });
            this._logger.warn('[ExecutionOrchestrator] Preflight profitability rejected route=' + routeKey + ' netPct=' + preflightSummary.netPct.toFixed(6) + ' min=' + minNetProfitPct);
        }
        const tradeRecord = {
            route: routeKey,
            venueConfig: route.venueConfig,
            startAsset: route.startAsset || route.a_step_from,
            startAmount: route.startAmount || 1,
            fundingMode: 'sequential_chained_leg_outputs',
            concurrent: false,
            acceptedLegs: 0,
            gatedLegs: profitabilityRejected ? 1 : rejectedPreflight.length,
            failedLegs: 0,
            finalAmount: preflightSummary.finalAmount,
            grossProfit: preflightSummary.finalAmount !== null ? preflightSummary.finalAmount - (route.startAmount || 1) : null,
            gasCostBNB: 0,
            gasCostUSD: 0,
            feesPaid: 0,
            legs: preflight.map(result => ({
                status: result.ok ? 'simulated' : 'gated',
                legIndex: result.legIndex,
                reQuote: result,
                error: result.error || null
            })),
            durationMs: Date.now() - startTime,
            status: profitabilityRejected ? 'gated_preflight_profitability' : 'gated_preflight'
        };
        this._pnlEngine.recordTrade(tradeRecord);
        this.emit('routeFailed', routeKey, tradeRecord);
        return tradeRecord;
    }

    let legResults;

    if (this._concurrentLegExecution) {
        legResults = await Promise.all(legs.map((leg, index) => {
            return runners[index](leg, { logger: this._logger, quoteProvider: this._quoteProvider, preflightReQuote: preflight[index] });
        }));
    } else {
        legResults = [];
        for (let i = 0; i < legs.length; i++) {
            const preflightForLeg = i === 0 ? preflight[i] : null;
            const result = await runners[i](legs[i], { logger: this._logger, quoteProvider: this._quoteProvider, preflightReQuote: preflightForLeg });
            legResults.push(result);
            if (!legRunner.isExecutableResult(result)) break;

            if (i < legs.length - 1) {
                const outputAmount = this._getExecutionOutputAmount(result, legs[i]);
                if (!(outputAmount > 0)) {
                    this._logger.warn('[ExecutionOrchestrator] Could not derive output for leg ' + i + ', stopping sequential route');
                    break;
                }
                this._setLegOrderAmount(legs[i + 1], outputAmount);
            }
        }
    }

    const acceptedLegs = legResults.filter(legRunner.isExecutableResult);
    const gatedLegs = legResults.filter(r => r.status === 'gated');
    const failedLegs = legResults.filter(r => r.status === 'failed' || r.status === 'error');
    let finalStatus = status;
    if (acceptedLegs.length === legs.length) finalStatus = 'success';
    else if (acceptedLegs.length > 0 && gatedLegs.length > 0 && failedLegs.length === 0) finalStatus = 'partial_gated';
    else if (acceptedLegs.length > 0) finalStatus = 'partial_failed';
    else finalStatus = gatedLegs.length ? 'gated' : 'failed';

    acceptedLegs.forEach(result => {
        const leg = legs[result.legIndex];
        this._positionTracker.recordLegFill(routeKey, result.legIndex, {
            from: leg.data.stepFrom,
            to: leg.data.stepTo,
            outputAmount: result.executedQty || result.amountOut || leg.order.quantity || leg.order.amountIn,
            price: result.avgPrice || leg.data.b,
            venue: leg.venue,
            txHash: result.txHash || result.orderId
        });
        this._logger.info('[ExecutionOrchestrator] Leg ' + result.legIndex + ' completed sequentially: ' + leg.data.stepFrom + '->' + leg.data.stepTo + ' status=' + result.status);
    });

    gatedLegs.forEach(result => {
        this._logger.warn('[ExecutionOrchestrator] Leg ' + result.legIndex + ' gated by reQuote: ' + result.error);
    });

    failedLegs.forEach(result => {
        this._logger.error('[ExecutionOrchestrator] Leg ' + result.legIndex + ' failed sequentially: ' + result.error);
    });

    const totalGas = legResults.reduce((sum, r) => sum + (r.gasCostBNB || 0), 0);
    this._appendVerificationLog({
        stage: 'legs_submitted',
        route: routeKey,
        greenOnly: true,
        acceptedLegs: acceptedLegs.length,
        gatedLegs: gatedLegs.length,
        failedLegs: failedLegs.length,
        status: finalStatus,
        legs: legResults.map(this._formatExecutionForLog)
    });

    const tradeRecord = {
        route: routeKey,
        venueConfig: route.venueConfig,
        startAsset: route.startAsset || route.a_step_from,
        startAmount: route.startAmount || 1,
        fundingMode: 'sequential_chained_leg_outputs',
        concurrent: this._concurrentLegExecution,
        acceptedLegs: acceptedLegs.length,
        gatedLegs: gatedLegs.length,
        failedLegs: failedLegs.length,
        finalAmount: null,
        grossProfit: null,
        gasCostBNB: totalGas,
        gasCostUSD: totalGas * 600,
        feesPaid: 0,
        legs: legResults,
        durationMs: Date.now() - startTime,
        status: finalStatus
    };

    this._pnlEngine.recordTrade(tradeRecord);

    if (acceptedLegs.length > 0 && failedLegs.length === 0) {
        this.emit('routeCompleted', routeKey, tradeRecord);
    } else {
        this.emit('routeFailed', routeKey, tradeRecord);
    }

    return tradeRecord;
};

ExecutionOrchestrator.prototype._simulateLegs = async function(routeKey, legs) {
    const results = [];
    for (let i = 0; i < legs.length; i++) {
        const leg = legs[i];
        this._logger.info('[ExecutionOrchestrator] Preflight sim leg ' + leg.index + ' route=' + routeKey + ' venue=' + leg.venue + ' symbol=' + leg.order.symbol);
        const result = await legRunner.reQuoteLeg(leg, { logger: this._logger, quoteProvider: this._quoteProvider });
        results.push(result);
        if (!result.ok) break;

        if (i < legs.length - 1) {
            const outputAmount = this._getSimulationOutputAmount(result, leg);
            if (!(outputAmount > 0)) {
                results.push({
                    ok: false,
                    error: 'missing_simulated_output_for_next_leg',
                    legIndex: i + 1,
                    durationMs: 0
                });
                break;
            }
            this._setLegOrderAmount(legs[i + 1], outputAmount);
        }
    }
    return results;
};

ExecutionOrchestrator.prototype._formatSimulationForLog = function(result) {
    return {
        legIndex: result.legIndex,
        ok: !!result.ok,
        error: result.error || null,
        inputAmount: result.inputAmount,
        simulatedOutput: result.simulatedOutput,
        postFeeOutput: result.postFeeOutput,
        durationMs: result.durationMs,
        quote: result.quote ? {
            symbol: result.quote.s,
            venue: result.quote._venue,
            from: result.quote.stepFrom,
            to: result.quote.stepTo,
            bid: result.quote.b,
            ask: result.quote.a,
            rate: result.quote.rate,
            fee: result.quote._fee || null,
            pool: result.quote._pool || null
        } : null
    };
};

ExecutionOrchestrator.prototype._formatExecutionForLog = function(result) {
    return {
        legIndex: result.legIndex,
        venue: result.venue,
        status: result.status,
        error: result.error || null,
        orderId: result.orderId || null,
        txHash: result.txHash || null,
        durationMs: result.durationMs,
        reQuote: result.reQuote ? {
            ok: !!result.reQuote.ok,
            error: result.reQuote.error || null,
            simulatedOutput: result.reQuote.simulatedOutput
        } : null
    };
};

ExecutionOrchestrator.prototype._localTimestamp = function() {
    return timing.localTimestamp();
};

ExecutionOrchestrator.prototype._appendVerificationLog = function(record) {
    var logPath = path.resolve(process.cwd(), this._verificationLog);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, JSON.stringify(Object.assign({ ts: this._localTimestamp() }, record)) + '\n');
};

ExecutionOrchestrator.prototype._buildLegs = function(route, liveRate) {
    const defaultAmount = route.startAmount || 1;
    const amounts = this._legAmounts || {};
    const legData = [liveRate.a, liveRate.b, liveRate.c];
    return legData.map((data, index) => {
        const legNumber = index + 1;
        const configuredAmount = parseFloat(amounts['leg' + legNumber] || amounts[index] || defaultAmount);
        const amount = index === 0 ? configuredAmount : defaultAmount;
        const venue = data._venue || 'binance';
        return {
            index: index,
            venue: venue,
            data: data,
            order: this._buildOrder(data, amount),
            executor: venue === 'pancakeswap' ? this._pancakeExecutor : this._binanceExecutor
        };
    });
};

ExecutionOrchestrator.prototype.setQuoteProvider = function(quoteProvider) {
    this._quoteProvider = quoteProvider;
};

ExecutionOrchestrator.prototype._formatAmount = function(amount) {
    return Number(amount).toFixed(8).replace(/\.?0+$/, '');
};

ExecutionOrchestrator.prototype._setLegOrderAmount = function(leg, amount) {
    const formatted = this._formatAmount(amount);
    if (leg.venue === 'pancakeswap') {
        leg.order.amountIn = formatted;
    } else if (leg.data.tradeInfo.side === 'BUY') {
        delete leg.order.quantity;
        leg.order.quoteOrderQty = formatted;
    } else {
        delete leg.order.quoteOrderQty;
        leg.order.quantity = formatted;
    }
};

ExecutionOrchestrator.prototype._getSimulationOutputAmount = function(result, leg) {
    const simulatedOutput = parseFloat(result && result.simulatedOutput);
    if (!(simulatedOutput > 0)) return 0;
    const feeRate = leg ? routeMath.getLegFeeRate(leg.data, { binanceFeeRate: this._feeBnbRate }) : 0;
    const postFeeOutput = simulatedOutput * (1 - feeRate);
    if (result) result.postFeeOutput = postFeeOutput;
    return postFeeOutput;
};

ExecutionOrchestrator.prototype._summarizePreflight = function(route, preflight) {
    const startAmount = parseFloat(route.startAmount || 1);
    const passed = preflight.filter(result => result && result.ok);
    if (passed.length !== 3) {
        return { finalAmount: null, netPct: Number.NEGATIVE_INFINITY };
    }
    const finalAmount = parseFloat(passed[passed.length - 1].postFeeOutput || passed[passed.length - 1].simulatedOutput);
    return {
        finalAmount: finalAmount,
        netPct: startAmount > 0 && finalAmount > 0 ? ((finalAmount / startAmount) - 1) * 100 : Number.NEGATIVE_INFINITY
    };
};

ExecutionOrchestrator.prototype._getExecutionOutputAmount = function(result, leg) {
    if (!result) return 0;
    if (result.reQuote && parseFloat(result.reQuote.postFeeOutput || result.reQuote.simulatedOutput) > 0) {
        return parseFloat(result.reQuote.postFeeOutput || result.reQuote.simulatedOutput);
    }
    if (leg && leg.venue === 'binance') {
        if (leg.data.tradeInfo.side === 'BUY') return parseFloat(result.executedQty || 0);
        return parseFloat(result.executedQuoteQty || 0);
    }
    return parseFloat(result.amountOut || 0);
};

ExecutionOrchestrator.prototype._buildOrder = function(legData, amount) {
    const isPcs = legData._venue === 'pancakeswap';
    if (isPcs) {
        return {
            tokenIn: legData._fromAddr,
            tokenOut: legData._toAddr,
            fee: legData._fee || 2500,
            amountIn: this._formatAmount(amount),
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
            order.quoteOrderQty = this._formatAmount(amount);
        } else {
            order.quantity = this._formatAmount(amount);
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
