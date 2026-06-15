#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { generateTradeReports } = require('./tradeReportGenerator');

const DEFAULT_INPUT = 'log/paper_trades.jsonl';
const DEFAULT_OUTPUT_DIR = 'reports';
const DEFAULT_VERIFICATION_INPUT = 'log/verification_signals.jsonl';
const DEFAULT_PNL_INPUT = 'log/pnl.jsonl';
const RAW_SCALE = 1000000000;

function parseArgs(argv) {
  const args = {
    input: DEFAULT_INPUT,
    outputDir: DEFAULT_OUTPUT_DIR,
    topN: 'all',
    rankBy: 'profitBps',
    verificationInput: DEFAULT_VERIFICATION_INPUT,
    pnlInput: DEFAULT_PNL_INPUT,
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
    } else if (arg === '--verification-input' && next) {
      args.verificationInput = next;
      i++;
    } else if (arg === '--pnl-input' && next) {
      args.pnlInput = next;
      i++;
    }
  }

  return args;
}

function readJsonLinesIfExists(inputPath) {
  if (!fs.existsSync(inputPath)) return { records: [], skipped: 0, missing: true };
  return Object.assign(readJsonLines(inputPath), { missing: false });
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

function routeKey(record) {
  return record && record.route ? String(record.route) : '';
}

function summarizeVerification(records) {
  const byRoute = {};
  records.forEach(record => {
    const route = routeKey(record);
    if (!route) return;
    if (!byRoute[route]) {
      byRoute[route] = {
        route,
        greenSelected: null,
        preflight: null,
        submitted: null,
        stages: []
      };
    }
    byRoute[route].stages.push(record.stage);
    if (record.stage === 'green_selected') byRoute[route].greenSelected = record;
    if (record.stage === 'preflight_simulated') byRoute[route].preflight = record;
    if (record.stage === 'legs_submitted') byRoute[route].submitted = record;
  });
  return byRoute;
}

function summarizePnl(records) {
  const byRoute = {};
  records.forEach(record => {
    const route = routeKey(record);
    if (!route) return;
    byRoute[route] = record;
  });
  return byRoute;
}

function compactLeg(leg, index) {
  return {
    leg: (leg.legIndex !== undefined ? leg.legIndex : index + 1),
    ok: leg.ok,
    status: leg.status,
    venue: leg.venue || (leg.quote && leg.quote.venue),
    symbol: leg.symbol || (leg.quote && leg.quote.symbol),
    from: leg.from || (leg.quote && leg.quote.from),
    to: leg.to || (leg.quote && leg.quote.to),
    side: leg.side,
    inputAmount: leg.inputAmount,
    outputAmount: leg.outputAmount,
    simulatedOutput: leg.simulatedOutput || (leg.reQuote && leg.reQuote.simulatedOutput),
    error: leg.error || (leg.reQuote && leg.reQuote.error) || null,
    txHash: leg.txHash || null,
    orderId: leg.orderId || null,
    pool: leg.pool || (leg.quote && leg.quote.pool) || null
  };
}

function selectReadableRoutes(routes, topN, rankBy) {
  const selected = routes.slice();
  selected.sort((a, b) => toNumber(b[rankBy], 0) - toNumber(a[rankBy], 0));

  if (String(topN).toLowerCase() === 'all') return selected;
  const limit = Number.parseInt(topN, 10);
  return Number.isFinite(limit) && limit > 0 ? selected.slice(0, limit) : selected;
}

function buildReadableBotReport(routes, verificationRecords, pnlRecords) {
  const verificationByRoute = summarizeVerification(verificationRecords);
  const pnlByRoute = summarizePnl(pnlRecords);

  const rows = routes.map(route => {
    const verification = verificationByRoute[route.routePath] || {};
    const preflight = verification.preflight || null;
    const submitted = verification.submitted || null;
    const pnl = pnlByRoute[route.routePath] || null;
    const gateErrors = preflight && Array.isArray(preflight.legs)
      ? preflight.legs.filter(leg => leg && leg.ok === false).map((leg, index) => ({
        leg: index + 1,
        symbol: leg.quote && leg.quote.symbol,
        error: leg.error || null
      }))
      : [];

    return {
      route: route.routePath,
      startAsset: route.startAsset,
      startAmount: Number(route.startAmount) / RAW_SCALE,
      profitBps: route.profitBps,
      loggedNetBps: route.loggedNetBps,
      loggedRawBps: route.loggedRawBps,
      hits: route.hits,
      greenTs: verification.greenSelected ? verification.greenSelected.ts : route.sourceTimestamp,
      preflightStatus: preflight ? (preflight.allPassed ? 'passed' : 'gated') : 'not_logged',
      submittedStatus: submitted ? submitted.status : 'not_submitted',
      pnlStatus: pnl ? pnl.status : null,
      acceptedLegs: submitted ? submitted.acceptedLegs : 0,
      gatedLegs: submitted ? submitted.gatedLegs : (preflight ? preflight.rejectedLegs : 0),
      failedLegs: submitted ? submitted.failedLegs : 0,
      estimatedProfit: verification.greenSelected ? verification.greenSelected.estimatedProfit : null,
      gateErrors,
      paperLegs: (route.legs || []).map(compactLeg),
      preflightLegs: preflight && Array.isArray(preflight.legs) ? preflight.legs.map(compactLeg) : [],
      submittedLegs: submitted && Array.isArray(submitted.legs) ? submitted.legs.map(compactLeg) : []
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      routes: rows.length,
      preflightPassed: rows.filter(row => row.preflightStatus === 'passed').length,
      preflightGated: rows.filter(row => row.preflightStatus === 'gated').length,
      submitted: rows.filter(row => row.submittedStatus !== 'not_submitted').length,
      pnlRecords: pnlRecords.length
    },
    routes: rows
  };
}

function csvEscape(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
  return text;
}

function writeReadableCsv(report, outputPath) {
  const header = [
    'route', 'startAsset', 'startAmount', 'profitBps', 'loggedNetBps',
    'preflightStatus', 'submittedStatus', 'pnlStatus', 'acceptedLegs',
    'gatedLegs', 'failedLegs', 'gateErrors'
  ];
  const lines = [header.join(',')];
  report.routes.forEach(row => {
    lines.push([
      row.route,
      row.startAsset,
      row.startAmount,
      row.profitBps,
      row.loggedNetBps,
      row.preflightStatus,
      row.submittedStatus,
      row.pnlStatus,
      row.acceptedLegs,
      row.gatedLegs,
      row.failedLegs,
      row.gateErrors.map(err => 'leg' + err.leg + ':' + (err.symbol || '') + ':' + (err.error || '')).join(' | ')
    ].map(csvEscape).join(','));
  });
  fs.writeFileSync(outputPath, lines.join('\n') + '\n', 'utf8');
}

async function main() {
  const args = parseArgs(process.argv);
  const inputPath = path.resolve(process.cwd(), args.input);
  const outputDir = path.resolve(process.cwd(), args.outputDir);
  const verificationPath = path.resolve(process.cwd(), args.verificationInput);
  const pnlPath = path.resolve(process.cwd(), args.pnlInput);
  const { records, skipped } = readJsonLines(inputPath);

  if (records.length === 0) {
    console.error(`[paper-report] No valid paper trades found in ${inputPath}`);
    if (skipped) console.error(`[paper-report] Skipped ${skipped} invalid line(s)`);
    process.exit(1);
  }

  const routes = records.map(convertPaperTrade);
  const verificationRead = readJsonLinesIfExists(verificationPath);
  const pnlRead = readJsonLinesIfExists(pnlPath);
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

  const readableRoutes = selectReadableRoutes(routes, args.topN, args.rankBy);
  const botReport = buildReadableBotReport(readableRoutes, verificationRead.records, pnlRead.records);
  const botReportJsonPath = path.join(outputDir, '08_BOT_SEQUENTIAL_REPORT.json');
  const botReportCsvPath = path.join(outputDir, '09_BOT_SEQUENTIAL_REPORT.csv');
  fs.writeFileSync(botReportJsonPath, JSON.stringify(botReport, null, 2), 'utf8');
  writeReadableCsv(botReport, botReportCsvPath);

  console.log(`[paper-report] Parsed ${records.length} paper trade(s) from ${inputPath}`);
  if (skipped) console.log(`[paper-report] Skipped ${skipped} invalid line(s)`);
  if (verificationRead.missing) console.log(`[paper-report] Verification log missing: ${verificationPath}`);
  else if (verificationRead.skipped) console.log(`[paper-report] Skipped ${verificationRead.skipped} invalid verification line(s)`);
  if (pnlRead.missing) console.log(`[paper-report] PnL log missing: ${pnlPath}`);
  else if (pnlRead.skipped) console.log(`[paper-report] Skipped ${pnlRead.skipped} invalid pnl line(s)`);
  console.log(`[paper-report] CSV: ${result.csv}`);
  console.log(`[paper-report] JSON: ${result.htmlJson}`);
  console.log(`[paper-report] HTML: ${result.html}`);
  console.log(`[paper-report] Bot JSON: ${botReportJsonPath}`);
  console.log(`[paper-report] Bot CSV: ${botReportCsvPath}`);
}

main().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
//. node ./utilities/generate_paper_trade_report.js
