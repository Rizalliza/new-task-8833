'use strict';

function BinanceExecutor(opts) {
    if (!(this instanceof BinanceExecutor)) return new BinanceExecutor(opts);
    this._restClient = opts.restClient;
    this._logger = opts.logger || console;
    this._dryRun = opts.dryRun !== false;
    this._maxWaitMs = opts.maxWaitMs || 30000;
    this._pollIntervalMs = opts.pollIntervalMs || 500;
}

BinanceExecutor.prototype.executeOrder = async function(order) {
    const startTime = Date.now();

    try {
        if (this._dryRun) {
            this._logger.info('[BinanceExecutor] DRY RUN: Would ' + order.side + ' ' + (order.quantity || order.quoteOrderQty) + ' ' + order.symbol);
            return {
                status: 'dry_run',
                order: order,
                orderId: null,
                executedQty: '0',
                executedQuoteQty: '0',
                avgPrice: '0',
                commission: '0',
                durationMs: Date.now() - startTime
            };
        }

        // Place market order
        const response = await this._restClient.newOrder({
            symbol: order.symbol,
            side: order.side,
            type: order.type || 'MARKET',
            quantity: order.quantity,
            quoteOrderQty: order.quoteOrderQty,
            newOrderRespType: 'FULL'
        });

        if (!response || response.status !== 'FILLED') {
            // Poll until filled or timeout
            const filled = await this._pollUntilFilled(response.orderId, order.symbol);
            if (!filled) {
                throw new Error('Order not filled within timeout: ' + response.orderId);
            }
            return this._formatFill(filled, order, startTime);
        }

        return this._formatFill(response, order, startTime);

    } catch (err) {
        this._logger.error('[BinanceExecutor] Order failed: ' + err.message);
        return {
            status: 'failed',
            order: order,
            error: err.message,
            durationMs: Date.now() - startTime
        };
    }
};

BinanceExecutor.prototype.simulateOrder = async function(order, legData) {
    if (!order || !legData) return { ok: false, error: 'missing_order_or_quote' };

    var bid = parseFloat(legData.b);
    var ask = parseFloat(legData.a);
    if (order.side === 'BUY' && !(ask > 0)) return { ok: false, error: 'missing_ask' };
    if (order.side === 'SELL' && !(bid > 0)) return { ok: false, error: 'missing_bid' };

    var input = parseFloat(order.quoteOrderQty || order.quantity || 0);
    var simulatedOutput = order.side === 'BUY' ? input / ask : input * bid;
    return { ok: simulatedOutput > 0, quote: legData, simulatedOutput: simulatedOutput };
};

BinanceExecutor.prototype._pollUntilFilled = async function(orderId, symbol) {
    const start = Date.now();
    while (Date.now() - start < this._maxWaitMs) {
        try {
            const order = await this._restClient.queryOrder({ symbol, orderId });
            if (order.status === 'FILLED') return order;
            if (['CANCELED', 'REJECTED', 'EXPIRED'].includes(order.status)) {
                return null;
            }
        } catch (err) {
            this._logger.warn('[BinanceExecutor] Poll error: ' + err.message);
        }
        await new Promise(r => setTimeout(r, this._pollIntervalMs));
    }
    return null;
};

BinanceExecutor.prototype._formatFill = function(response, originalOrder, startTime) {
    const fills = response.fills || [];
    let executedQty = 0;
    let executedQuoteQty = 0;
    let totalCommission = 0;
    let avgPrice = 0;

    if (fills.length > 0) {
        fills.forEach(f => {
            executedQty += parseFloat(f.qty);
            executedQuoteQty += parseFloat(f.price) * parseFloat(f.qty);
            totalCommission += parseFloat(f.commission);
        });
        avgPrice = executedQuoteQty / executedQty;
    } else {
        executedQty = parseFloat(response.executedQty);
        executedQuoteQty = parseFloat(response.cummulativeQuoteQty);
        avgPrice = executedQty > 0 ? executedQuoteQty / executedQty : 0;
    }

    return {
        status: 'success',
        order: originalOrder,
        orderId: response.orderId,
        symbol: response.symbol,
        side: response.side,
        executedQty: executedQty.toFixed(8),
        executedQuoteQty: executedQuoteQty.toFixed(8),
        avgPrice: avgPrice.toFixed(8),
        commission: totalCommission.toFixed(8),
        commissionAsset: fills[0]?.commissionAsset || 'BNB',
        durationMs: Date.now() - startTime
    };
};

module.exports = BinanceExecutor;
