#!/usr/bin/env node
'use strict';

const assert = require('assert');
const path = require('path');
const ExecutionOrchestrator = require('../lib/ExecutionOrchestrator');

function nearlyEqual(actual, expected, epsilon) {
  assert.ok(
    Math.abs(Number(actual) - Number(expected)) <= epsilon,
    'expected ' + actual + ' ~= ' + expected
  );
}

function makeFakeExecutor(label, executedOrders) {
  return {
    simulateOrder(order, legData) {
      const input = Number(order.amountIn || order.quoteOrderQty || order.quantity || 0);
      const rate = Number(legData.rate || legData.b || 0);
      const output = input * rate;
      return Promise.resolve({
        ok: output > 0,
        quote: legData,
        inputAmount: input,
        simulatedOutput: output
      });
    },
    executeOrder(order) {
      executedOrders.push({ venue: label, order: Object.assign({}, order) });
      return Promise.resolve({
        status: 'dry_run',
        order: order,
        executedQty: order.side === 'BUY' ? '0' : '0',
        executedQuoteQty: '0',
        durationMs: 0
      });
    },
    executeSwap(order) {
      executedOrders.push({ venue: label, order: Object.assign({}, order) });
      return Promise.resolve({
        status: 'dry_run',
        order: order,
        amountOut: '0',
        durationMs: 0
      });
    }
  };
}

async function main() {
  const executedOrders = [];
  const logger = { info() {}, warn: console.warn, error: console.error };
  const pnlRecords = [];
  const fills = [];

  const binanceExecutor = makeFakeExecutor('binance', executedOrders);
  const pancakeExecutor = makeFakeExecutor('pancakeswap', executedOrders);

  const orchestrator = new ExecutionOrchestrator({
    binanceExecutor,
    pancakeExecutor,
    positionTracker: { recordLegFill: (...args) => fills.push(args) },
    pnlEngine: { recordTrade: record => pnlRecords.push(record) },
    logger,
    concurrentLegExecution: false,
    verificationLog: path.join('/private/tmp', 'takraw_smoke_verification_signals.jsonl')
  });

  const route = {
    a_step_from: 'USDT',
    a_step_to: 'USDC',
    b_step_from: 'USDC',
    b_step_to: 'BNB',
    c_step_from: 'BNB',
    c_step_to: 'USDT',
    startAsset: 'USDT',
    startAmount: 1,
    minNetProfitPct: 0.1,
    venueConfig: { a: 'binance', b: 'pancakeswap', c: 'binance' }
  };

  const liveRate = {
    a: {
      _venue: 'binance',
      s: 'USDTUSDC',
      stepFrom: 'USDT',
      stepTo: 'USDC',
      b: '0.99970000',
      a: '1.00030000',
      rate: 0.9997,
      tradeInfo: { side: 'SELL' }
    },
    b: {
      _venue: 'pancakeswap',
      s: 'USDCBNB_PCS',
      stepFrom: 'USDC',
      stepTo: 'BNB',
      b: '0.0016204861',
      a: '617.09879575',
      rate: 0.0016204861,
      tradeInfo: { side: 'SELL' },
      _fromAddr: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d',
      _toAddr: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
      _fromDec: 18,
      _toDec: 18,
      _fee: 2500,
      _pool: '0x0000000000000000000000000000000000000001'
    },
    c: {
      _venue: 'binance',
      s: 'BNBUSDT',
      stepFrom: 'BNB',
      stepTo: 'USDT',
      b: '620.00000000',
      a: '620.01000000',
      rate: 620,
      tradeInfo: { side: 'SELL' }
    }
  };

  const legs = orchestrator._buildLegs(route, liveRate);
  const preflight = await orchestrator._simulateLegs('USDT>USDC>BNB>USDT', legs);

  assert.strictEqual(preflight.length, 3);
  nearlyEqual(preflight[0].inputAmount, 1, 1e-12);
  nearlyEqual(preflight[0].simulatedOutput, 0.9997, 1e-12);
  nearlyEqual(preflight[0].postFeeOutput, 0.998950225, 1e-12);
  nearlyEqual(preflight[1].inputAmount, 0.99895022, 1e-12);
  nearlyEqual(preflight[1].simulatedOutput, 0.001618784946101942, 1e-14);
  nearlyEqual(preflight[2].inputAmount, 0.00161878, 1e-12);
  nearlyEqual(preflight[2].simulatedOutput, 1.0036436, 1e-12);

  assert.strictEqual(legs[0].order.quantity, '1');
  assert.strictEqual(legs[1].order.amountIn, '0.99895022');
  assert.strictEqual(legs[2].order.quantity, '0.00161878');

  await orchestrator.executeRoute(route, liveRate);

  assert.strictEqual(executedOrders.length, 3);
  assert.strictEqual(executedOrders[0].order.quantity, '1');
  assert.strictEqual(executedOrders[1].order.amountIn, '0.99895022');
  assert.strictEqual(executedOrders[2].order.quantity, '0.00161878');
  assert.strictEqual(pnlRecords[0].fundingMode, 'sequential_chained_leg_outputs');
  assert.strictEqual(pnlRecords[0].status, 'success');

  console.log(JSON.stringify({
    route: 'USDT>USDC>BNB>USDT',
    fundingMode: pnlRecords[0].fundingMode,
    preflight: preflight.map(result => ({
      leg: result.legIndex + 1,
      input: result.inputAmount,
      output: result.simulatedOutput
    })),
    executedOrders: executedOrders.map((entry, index) => ({
      leg: index + 1,
      venue: entry.venue,
      order: entry.order
    }))
  }, null, 2));
}

main().catch(err => {
  console.error('Sequential route smoke test failed: ' + err.stack);
  process.exit(1);
});
