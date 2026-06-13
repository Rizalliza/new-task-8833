#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { generateTradeReports } = require('../../tradeReportGenerator');

const DEFAULT_INPUT = 'log/paper_trades.jsonl';
const DEFAULT_OUTPUT_DIR = 'reports';
const RAW_SCALE = 1000000000;

function parseArgs(argv) {
  const args = {
    input: DEFAULT_INPUT,
    outputDir: DEFAULT_OUTPUT_DIR,
    topN: 'all',
    rankBy: 'profitBps',
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if ((arg === '--input' || arg === '-i') && next) {
      args.input = next;
      i++;
    } else if ((arg === '--out' || arg === '--output-dir' || arg === '-o') && next) {
      args.outputDir = next;
      i++;
    } else if (arg === '--top' && next) {
      args.topN = next;
      i++;
    } else if (arg === '--rank-by' && next) {
      args.rankBy = next;
      i++;
    }
  }

  return args;
}

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toRaw(value) {
  return String(Math.round(toNumber(value, 0) * RAW_SCALE));
}

function readJsonLines(inputPath) {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input file not found: ${inputPath}`);
  }

  const lines = fs.readFileSync(inputPath, 'utf8').split(/\r?\n/);
  const records = [];
  let skipped = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    try {
      records.push(JSON.parse(trimmed));
    } catch (_err) {
      skipped++;
    }
  }

  return { records, skipped };
}

function legRate(leg) {
  const bid = toNumber(leg.bid, 0);
  const ask = toNumber(leg.ask, 0);
  if (leg.side === 'BUY') return ask > 0 ? 1 / ask : 0;
  return bid;
}

function convertPaperTrade(record, index) {
  const startAmount = toNumber(record.startAmount, 0);
  let runningAmount = startAmount;

  const routeId = `paper-${String(index + 1).padStart(6, '0')}`;
  const legs = (record.legs || []).map((leg, legIndex) => {
    const inputAmount = toNumber(leg.inputAmount, runningAmount);
    const outputAmount = toNumber(leg.outputAmount, inputAmount * legRate(leg));
    runningAmount = outputAmount;

    return {
      legIndex: legIndex + 1,
      dexType: leg.venue === 'pancakeswap' ? 'PANCAKESWAP_V3' : 'BINANCE_SPOT',
      inputSymbol: leg.from,
      outputSymbol: leg.to,
      inAmountRaw: toRaw(inputAmount),
      outAmountRaw: toRaw(outputAmount),
      inputAmount: toRaw(inputAmount),
      expectedOutputAmount: toRaw(outputAmount),
      feeBps: toNumber(leg.feeUsed, 0) * 10000,
      impactBps: 0,
      tradeRatioPct: 0,
      grossImpactPct: 0,
      poolAddress: leg.pool || leg.symbol,
      quoteSource: `${leg.side} bid=${leg.bid} ask=${leg.ask}`,
    };
  });
  const finalAmount = toNumber(record.finalAmountBnbFee, toNumber(record.finalAmount, runningAmount));
  const executableProfitBps = startAmount > 0
    ? ((finalAmount - startAmount) / startAmount) * 10000
    : 0;
  const loggedNetBps = toNumber(record.netBnbPct, toNumber(record.netPct, 0)) * 100;
  const loggedRawBps = toNumber(record.rawPct, 0) * 100;

  return {
    routeId,
    sourceTimestamp: record.ts,
    routePath: record.route,
    routePathSymbols: record.route,
    startAmount: toRaw(startAmount),
    finalAmount: toRaw(finalAmount),
    profitLamports: String(Math.round((finalAmount - startAmount) * RAW_SCALE)),
    profitBps: Number(executableProfitBps.toFixed(4)),
    loggedNetBps: Number(loggedNetBps.toFixed(4)),
    loggedRawBps: Number(loggedRawBps.toFixed(4)),
    loggedNetFinalAmount: toRaw(startAmount * toNumber(record.netBnbRate, toNumber(record.netRate, record.rawRate))),
    loggedRawFinalAmount: toRaw(startAmount * toNumber(record.rawRate, 0)),
    reportNote: 'profitBps/finalAmount are reconstructed from executable BUY/SELL bid-ask leg flow; loggedNetBps/loggedRawBps are the original bot paper-trade estimate.',
    netNormalBps: Number((toNumber(record.netNormalPct, 0) * 100).toFixed(4)),
    hits: record.hits || 0,
    startAsset: record.startAsset,
    legs,
  };
}

async function main() {
  const args = parseArgs(process.argv);
  const inputPath = path.resolve(process.cwd(), args.input);
  const outputDir = path.resolve(process.cwd(), args.outputDir);
  const { records, skipped } = readJsonLines(inputPath);

  if (records.length === 0) {
    console.error(`[paper-report] No valid paper trades found in ${inputPath}`);
    if (skipped) console.error(`[paper-report] Skipped ${skipped} invalid line(s)`);
    process.exit(1);
  }

  const routes = records.map(convertPaperTrade);
  const engineResult = {
    topRoutes: routes,
    scannerPositiveTopRoutes: routes,
  };

  fs.mkdirSync(outputDir, { recursive: true });
  const result = await generateTradeReports(
    engineResult,
    path.join(outputDir, '04_PAPER_RUNTIME_RESULTS.json'),
    {
      csvPath: path.join(outputDir, '05_PAPER_COMPARE.csv'),
      htmlJsonPath: path.join(outputDir, '06_PAPER_RESULT_DATA.json'),
      htmlPath: path.join(outputDir, '07_PAPER_RESULTS_REPORT.html'),
      topN: args.topN,
      rankBy: args.rankBy,
    }
  );

  fs.writeFileSync(
    path.join(outputDir, '04_PAPER_RUNTIME_RESULTS.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), input: inputPath, skippedInvalidLines: skipped, topRoutes: routes }, null, 2),
    'utf8'
  );

  console.log(`[paper-report] Parsed ${records.length} paper trade(s) from ${inputPath}`);
  if (skipped) console.log(`[paper-report] Skipped ${skipped} invalid line(s)`);
  console.log(`[paper-report] CSV: ${result.csv}`);
  console.log(`[paper-report] JSON: ${result.htmlJson}`);
  console.log(`[paper-report] HTML: ${result.html}`);
}

main().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
//. node ./utilities/generate_paper_trade_report.js
