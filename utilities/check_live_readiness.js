#!/usr/bin/env node
'use strict';

const path = require('path');
const { ethers } = require('ethers');
const GasOracle = require('../lib/GasOracle');
const { createBscConnection } = require('../lib/BscConnectionManager');

const projectRoot = path.resolve(__dirname, '..');

require('dotenv').config({ path: path.join(projectRoot, '.env'), quiet: true });
try {
  require('node-env-file')(path.join(projectRoot, '.keys'));
} catch (_err) {}
require('node-env-file')(path.join(projectRoot, 'conf.ini'));

function normalizePrivateKey(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  return text.startsWith('0x') ? text : '0x' + text;
}

function normalizeAddress(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const prefixed = text.startsWith('0x') ? text : '0x' + text;
  return ethers.isAddress(prefixed) ? ethers.getAddress(prefixed) : '';
}

function maskAddress(address) {
  if (!address) return '<missing>';
  return address.slice(0, 6) + '...' + address.slice(-4);
}

function pickPancakeWallet() {
  const fallbackCandidates = [
    ['MAIN_PK', process.env.MAIN_PK, 'MAIN_WALLET'],
    ['MAIN_WALLET_PK', process.env.MAIN_WALLET_PK, 'MAIN_WALLET'],
    ['CAKE_PK', process.env.CAKE_PK, 'CAKE_WALLET'],
    ['BSC_WALLET_PK', process.env.BSC_WALLET_PK, 'BSC_WALLET'],
    ['BSC_PK', process.env.BSC_PK, 'BSC_WALLET']
  ];
  const requestedKey = String(process.env.pancakeExecutionWalletKey || '').trim();
  const candidates = [];
  if (requestedKey) {
    const match = fallbackCandidates.find(([pkKey]) => pkKey === requestedKey);
    candidates.push(match || [requestedKey, process.env[requestedKey], requestedKey.replace(/_PK$/, '_WALLET')]);
  }
  fallbackCandidates.forEach(candidate => {
    if (!candidates.some(([pkKey]) => pkKey === candidate[0])) candidates.push(candidate);
  });

  for (const [pkKey, pkValue, addressKey] of candidates) {
    const privateKey = normalizePrivateKey(pkValue);
    if (!privateKey) continue;
    const derivedAddress = new ethers.Wallet(privateKey).address;
    const configuredAddress = normalizeAddress(process.env[addressKey]);
    return {
      privateKeySource: pkKey,
      configuredAddressSource: addressKey,
      derivedAddress,
      configuredAddress,
      addressMatchesConfigured: configuredAddress ? configuredAddress.toLowerCase() === derivedAddress.toLowerCase() : null
    };
  }

  return null;
}

async function main() {
  const liveEnabled = process.env.paperOnly === 'false' && process.env.executionMode === 'live';
  const bscConn = createBscConnection({
    urls: process.env.BSC_RPC_URLS ? process.env.BSC_RPC_URLS.split(',') : [process.env.BSC_RPC_URL],
    cooldownMs: parseInt(process.env.RPC_COOLDOWN_MS || 2000),
    logFailures: false
  });
  const gasOracle = new GasOracle({
    bscscanApiKey: process.env.BSCSCAN_API_KEY,
    fallbackGasGwei: parseFloat(process.env.fallbackGasGwei || 1),
    cacheTtlMs: 10000,
    logger: { warn() {} }
  });

  const pancakeWallet = pickPancakeWallet();
  const blockNumber = await bscConn.getBlockNumber();
  const gasPriceGwei = await gasOracle.getGasPrice('fast');
  const estimatedSwapGasLimit = BigInt(process.env.READINESS_ESTIMATED_SWAP_GAS || 300000);
  const gasPriceWei = ethers.parseUnits(Number(gasPriceGwei).toFixed(2), 'gwei');
  const estimatedSwapGasBnb = ethers.formatEther(estimatedSwapGasLimit * gasPriceWei);

  console.log('Live readiness');
  console.log('  live mode enabled: ' + (liveEnabled ? 'yes' : 'no'));
  console.log('  paperOnly=' + process.env.paperOnly + ' executionMode=' + process.env.executionMode);
  console.log('  maxLiveSubmissions=' + (process.env.maxLiveSubmissions || '<unset>'));
  console.log('  stopAfterLiveSubmissions=' + (process.env.stopAfterLiveSubmissions || '<unset>'));
  console.log('  concurrentLegExecution=' + (process.env.concurrentLegExecution || '<unset>'));
  console.log('  BSC block: ' + blockNumber);
  console.log('  BSC fast gas: ' + gasPriceGwei + ' gwei');
  console.log('  estimated Pancake gas per swap: ' + estimatedSwapGasBnb + ' BNB at ' + gasPriceGwei + ' gwei');

  console.log('\nPancakeSwap executor wallet');
  if (!pancakeWallet) {
    console.log('  status: MISSING private key');
  } else {
    const balance = await bscConn.getBalance(pancakeWallet.derivedAddress);
    console.log('  private key source: ' + pancakeWallet.privateKeySource);
    console.log('  derived address: ' + maskAddress(pancakeWallet.derivedAddress));
    console.log('  configured address source: ' + pancakeWallet.configuredAddressSource);
    console.log('  configured address: ' + maskAddress(pancakeWallet.configuredAddress));
    console.log('  address matches configured: ' + (pancakeWallet.addressMatchesConfigured === null ? '<no configured address>' : pancakeWallet.addressMatchesConfigured ? 'yes' : 'NO'));
    console.log('  native BNB gas balance: ' + ethers.formatEther(balance));
    console.log('  can cover one estimated swap gas: ' + (balance >= estimatedSwapGasLimit * gasPriceWei ? 'yes' : 'NO'));
  }

  console.log('\nBinance executor');
  console.log('  API key present: ' + (process.env.binanceLiveKey ? 'yes' : 'no'));
  console.log('  API secret present: ' + (process.env.binanceLiveSecret ? 'yes' : 'no'));
  console.log('  gas model: Binance spot has no BSC gas; fees are exchange commissions from account balances.');

  console.log('\nPancakeSwap gas model');
  console.log('  native BNB pays transaction gas.');
  console.log('  if tokenIn is WBNB/BNB, native BNB is also sent as swap value.');
  console.log('  if tokenIn is ERC20, approval and swap both require native BNB gas.');
}

main().catch(err => {
  console.error('Live readiness check failed: ' + err.message);
  process.exit(1);
});
