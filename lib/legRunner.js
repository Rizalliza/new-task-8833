'use strict';

function isExecutableResult(result) {
    return result && (result.status === 'success' || result.status === 'dry_run');
}

function defaultRequote(leg) {
    if (!leg || !leg.data) return { ok: false, error: 'missing_leg_data' };
    var bid = parseFloat(leg.data.b);
    var ask = parseFloat(leg.data.a);
    var rate = parseFloat(leg.data.rate);
    if (!(rate > 0) && !(bid > 0) && !(ask > 0)) {
        return { ok: false, error: 'invalid_quote' };
    }
    var input = parseFloat((leg.order && (leg.order.amountIn || leg.order.quoteOrderQty || leg.order.quantity)) || 0);
    return { ok: true, quote: leg.data, inputAmount: input, simulatedOutput: input * (rate || bid || (ask > 0 ? 1 / ask : 0)) };
}

async function reQuoteLeg(leg, opts) {
    opts = opts || {};
    var quoteProvider = opts.quoteProvider;
    var logger = opts.logger || console;
    var startedAt = Date.now();

    try {
        var simulation;
        if (leg.executor && typeof leg.executor.simulateOrder === 'function') {
            simulation = await leg.executor.simulateOrder(leg.order, leg.data);
        } else if (quoteProvider && typeof quoteProvider.requoteLeg === 'function') {
            simulation = await quoteProvider.requoteLeg(leg);
        } else {
            simulation = defaultRequote(leg);
        }

        simulation = simulation || { ok: false, error: 'empty_requote' };
        simulation.inputAmount = parseFloat((leg.order && (leg.order.amountIn || leg.order.quoteOrderQty || leg.order.quantity)) || 0);
        simulation.durationMs = Date.now() - startedAt;
        simulation.legIndex = leg.index;
        return simulation;
    } catch (err) {
        logger.warn('[leg' + (leg.index + 1) + '] reQuote failed: ' + err.message);
        return { ok: false, error: err.message, durationMs: Date.now() - startedAt, legIndex: leg.index };
    }
}

async function runLeg(leg, opts) {
    opts = opts || {};
    var logger = opts.logger || console;
    var startedAt = Date.now();
    var reQuote = opts.preflightReQuote || await reQuoteLeg(leg, opts);

    if (!reQuote.ok) {
        return {
            status: 'gated',
            legIndex: leg.index,
            venue: leg.venue,
            order: leg.order,
            reQuote: reQuote,
            error: reQuote.error || 'requote_rejected',
            durationMs: Date.now() - startedAt
        };
    }

    try {
        var result;
        if (leg.venue === 'pancakeswap') {
            if (!leg.executor) throw new Error('pancakeswap_executor_unavailable');
            result = await leg.executor.executeSwap(leg.order);
        } else {
            if (!leg.executor) throw new Error('binance_executor_unavailable');
            result = await leg.executor.executeOrder(leg.order);
        }

        result = result || { status: 'failed', error: 'empty_execution_result' };
        result.legIndex = leg.index;
        result.venue = leg.venue;
        result.reQuote = reQuote;
        result.durationMs = Date.now() - startedAt;
        return result;
    } catch (err) {
        logger.error('[leg' + (leg.index + 1) + '] execution exception: ' + err.message);
        return {
            status: 'failed',
            legIndex: leg.index,
            venue: leg.venue,
            order: leg.order,
            reQuote: reQuote,
            error: err.message,
            durationMs: Date.now() - startedAt
        };
    }
}

module.exports = { runLeg: runLeg, reQuoteLeg: reQuoteLeg, isExecutableResult: isExecutableResult };
