#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');

const projectRoot = path.resolve(__dirname, '..');
try {
  require('node-env-file')(path.join(projectRoot, '.keys'));
} catch (_err) {
  // Secrets are optional for this offline check.
}
require('node-env-file')(path.join(projectRoot, 'conf.ini'));

const PancakeSwapCore = require('../lib/PancakeSwapCore');
const PancakeSwapExecutor = require('../lib/PancakeSwapExecutor');

function parseArgs(argv) {
  const args = {
    allTokenMap: false,
    json: false,
    reportPath: path.join(projectRoot, 'reports', 'bsc_checksum_report.json')
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--all-token-map') {
      args.allTokenMap = true;
    } else if (arg === '--json') {
      args.json = true;
    } else if (arg === '--report' && next) {
      args.reportPath = path.resolve(process.cwd(), next);
      i++;
    }
  }

  return args;
}

function splitList(value) {
  return String(value || '')
    .split(',')
    .map(item => item.trim().toUpperCase())
    .filter(Boolean);
}

function addSymbol(seen, symbols, symbol) {
  const normalized = String(symbol || '').trim().toUpperCase();
  if (!normalized || seen[normalized]) return;
  seen[normalized] = true;
  symbols.push(normalized);
}

function getConfiguredUniverse(allTokenMap) {
  const seen = {};
  const symbols = [];
  [
    process.env.binanceStartingPoint,
    ...splitList(process.env.binanceColumns),
    ...splitList(process.env.pancakeTokenAllowlist),
    ...splitList(process.env.routeTokenAllowlist)
  ].forEach(symbol => addSymbol(seen, symbols, symbol));

  if (allTokenMap || process.env.includeTokenMapPoolUniverse === 'true' || process.env.expandAllowlistWithTokenMap === 'true') {
    Object.keys(PancakeSwapCore.TOKEN_MAP || {}).forEach(symbol => addSymbol(seen, symbols, symbol));
  }

  return symbols;
}

function parseExtraTokens() {
  if (!process.env.pancakeExtraTokens || process.env.pancakeExtraTokens === '{}') return {};
  try {
    const parsed = JSON.parse(process.env.pancakeExtraTokens);
    const normalized = {};
    Object.keys(parsed || {}).forEach(symbol => {
      const value = parsed[symbol];
      normalized[String(symbol).toUpperCase()] = typeof value === 'string' ? value : value && value.address;
    });
    return normalized;
  } catch (err) {
    return { __parseError: err.message };
  }
}

function isUniformCase(address) {
  const body = String(address || '').replace(/^0x/, '');
  return body === body.toLowerCase() || body === body.toUpperCase();
}

function validateAddress(scope, key, address) {
  const value = String(address || '').trim();
  const result = {
    scope,
    key,
    address: value,
    ok: false,
    status: 'invalid',
    checksum: null,
    note: null
  };

  if (!value) {
    result.status = 'missing';
    return result;
  }

  try {
    result.checksum = ethers.getAddress(value);
    result.ok = true;
    if (value === result.checksum) {
      result.status = 'checksummed';
    } else if (isUniformCase(value)) {
      result.status = 'valid_not_checksummed';
      result.note = 'accepted by ethers, canonical checksum shown';
    } else {
      result.status = 'invalid_mixed_case_checksum';
      result.ok = false;
      result.note = 'mixed-case address must match EIP-55 checksum exactly';
    }
  } catch (err) {
    result.status = ethers.isAddress(value) ? 'invalid_checksum' : 'invalid_format';
    result.note = err.message;
  }

  return result;
}

function buildChecks(args) {
  const tokenMap = Object.assign({}, PancakeSwapCore.TOKEN_MAP || {}, parseExtraTokens());
  const universe = getConfiguredUniverse(args.allTokenMap);

  const rows = [
    validateAddress('constant', 'PANCAKE_V3_FACTORY', PancakeSwapCore.PANCAKE_V3_FACTORY),
    validateAddress('constant', 'PANCAKE_V3_QUOTER_CORE', PancakeSwapCore.PANCAKE_V3_QUOTER),
    validateAddress('constant', 'SWAP_ROUTER_ADDRESS', PancakeSwapExecutor.SWAP_ROUTER_ADDRESS),
    validateAddress('constant', 'PANCAKE_V3_QUOTER_EXECUTOR', PancakeSwapExecutor.PANCAKE_V3_QUOTER),
    validateAddress('constant', 'WBNB_CORE', PancakeSwapCore.WBNB),
    validateAddress('constant', 'WBNB_EXECUTOR', PancakeSwapExecutor.WBNB)
  ];

  universe.forEach(symbol => {
    rows.push(validateAddress('token_universe', symbol, tokenMap[symbol]));
  });

  if (tokenMap.__parseError) {
    rows.push({
      scope: 'config',
      key: 'pancakeExtraTokens',
      address: '',
      ok: false,
      status: 'invalid_json',
      checksum: null,
      note: tokenMap.__parseError
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    universe,
    rows,
    summary: {
      total: rows.length,
      ok: rows.filter(row => row.ok).length,
      failed: rows.filter(row => !row.ok).length,
      notChecksummed: rows.filter(row => row.status === 'valid_not_checksummed').length
    }
  };
}

function printReport(report) {
  console.log('BSC checksum check');
  console.log('  token universe: ' + report.universe.join(', '));
  console.log('  total=' + report.summary.total + ' ok=' + report.summary.ok + ' failed=' + report.summary.failed + ' valid_not_checksummed=' + report.summary.notChecksummed);
  console.log('');

  report.rows.forEach(row => {
    const marker = row.ok ? 'OK ' : 'BAD';
    const checksum = row.checksum && row.checksum !== row.address ? ' -> ' + row.checksum : '';
    const note = row.note ? ' (' + row.note + ')' : '';
    console.log(marker + ' ' + row.scope + ':' + row.key + ' ' + row.status + ' ' + row.address + checksum + note);
  });
}

function main() {
  const args = parseArgs(process.argv);
  const report = buildChecks(args);

  fs.mkdirSync(path.dirname(args.reportPath), { recursive: true });
  fs.writeFileSync(args.reportPath, JSON.stringify(report, null, 2), 'utf8');

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
    console.log('');
    console.log('Report saved: ' + args.reportPath);
  }

  if (report.summary.failed > 0) process.exit(1);
}

main();
