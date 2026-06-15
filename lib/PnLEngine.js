'use strict';

const fs = require('fs');
const path = require('path');
const timing = require('./timing');

function PnLEngine(opts) {
    if (!(this instanceof PnLEngine)) return new PnLEngine(opts);
    this._logger = opts.logger || console;
    this._logFile = opts.logFile || 'log/pnl.jsonl';
    this._startTime = Date.now();
    this._trades = [];
    this._totalGasCostBNB = 0;
    this._totalFeesPaid = 0;
    this._totalProfit = 0;
    this._tradeCount = 0;
    this._winCount = 0;
    this._lossCount = 0;
}

PnLEngine.prototype.recordTrade = function(trade) {
    const gasCostBNB = trade.gasCostBNB || 0;
    const gasCostUSD = trade.gasCostUSD || 0;
    const feesPaid = trade.feesPaid || 0;
    const grossProfit = trade.grossProfit || 0;
    const netProfit = grossProfit - gasCostUSD - feesPaid;

    this._totalGasCostBNB += gasCostBNB;
    this._totalFeesPaid += feesPaid;
    this._totalProfit += netProfit;
    this._tradeCount++;

    if (netProfit > 0) this._winCount++;
    else this._lossCount++;

    const record = {
        ts: timing.localTimestamp(),
        route: trade.route,
        venueConfig: trade.venueConfig,
        startAsset: trade.startAsset,
        startAmount: trade.startAmount,
        finalAmount: trade.finalAmount,
        grossProfit: grossProfit,
        gasCostBNB: gasCostBNB,
        gasCostUSD: gasCostUSD,
        feesPaid: feesPaid,
        netProfit: netProfit,
        netProfitPct: (netProfit / trade.startAmount) * 100,
        legs: trade.legs.map(l => ({
            symbol: l.symbol, venue: l.venue, side: l.side,
            inputAmount: l.inputAmount, outputAmount: l.outputAmount,
            feeUsed: l.feeUsed, txHash: l.txHash || null,
            gasUsed: l.gasUsed || 0, status: l.status || 'unknown'
        })),
        durationMs: trade.durationMs || 0,
        status: trade.status || 'completed'
    };

    this._trades.push(record);

    const logPath = path.resolve(process.cwd(), this._logFile);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, JSON.stringify(record) + '\n');

    this._logger.info('[PnL] Route=' + trade.route + ' net=$' + netProfit.toFixed(4) + ' gas=' + gasCostBNB.toFixed(6) + 'BNB fees=$' + feesPaid.toFixed(4));

    return record;
};

PnLEngine.prototype.getSummary = function() {
    const winRate = this._tradeCount > 0 ? (this._winCount / this._tradeCount * 100) : 0;
    return {
        totalTrades: this._tradeCount,
        wins: this._winCount,
        losses: this._lossCount,
        winRatePct: winRate.toFixed(2),
        totalProfit: this._totalProfit.toFixed(4),
        totalGasCostBNB: this._totalGasCostBNB.toFixed(6),
        totalFeesPaid: this._totalFeesPaid.toFixed(4),
        avgProfitPerTrade: this._tradeCount > 0 ? (this._totalProfit / this._tradeCount).toFixed(4) : '0.0000',
        uptimeHours: ((Date.now() - this._startTime) / 3600000).toFixed(2)
    };
};

PnLEngine.prototype.printSummary = function() {
    const s = this.getSummary();
    this._logger.info('[PnL Summary] Trades=' + s.totalTrades + ' WinRate=' + s.winRatePct + '% Profit=$' + s.totalProfit + ' Gas=' + s.totalGasCostBNB + 'BNB');
};

module.exports = PnLEngine;
