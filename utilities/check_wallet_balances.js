#!/usr/bin/env node
'use strict';

const path = require('path');
const { ethers } = require('ethers');

const projectRoot = path.resolve(__dirname, '..');

require('dotenv').config({ path: path.join(projectRoot, '.env'), quiet: true });
try {
  require('node-env-file')(path.join(projectRoot, '.keys'));
} catch (_err) {
  // .keys is optional for read-only checks when wallet addresses are provided elsewhere.
}
require('node-env-file')(path.join(projectRoot, 'conf.ini'));

const ERC20_ABI = [
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)'
];

const TOKEN_UNIVERSE = [
  {
    key: 'BNB',
    symbol: 'BNB',
    label: 'BNB native gas',
    type: 'native',
    address: null,
    decimals: 18
  },
  {
    key: 'WBNB',
    symbol: 'WBNB',
    type: 'erc20',
    address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c'
  },
  {
    key: 'BTC',
    symbol: 'BTCB',
    type: 'erc20',
    address: '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c'
  },
  {
    key: 'USDC',
    symbol: 'USDC',
    type: 'erc20',
    address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d'
  },
  {
    key: 'USDT',
    symbol: 'USDT',
    type: 'erc20',
    address: '0x55d398326f99059fF775485246999027B3197955'
  },
  {
    key: 'CAKE',
    symbol: 'CAKE',
    type: 'erc20',
    address: '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82'
  },
  {
    key: 'ETH',
    symbol: 'ETH',
    label: 'ETH BEP20',
    type: 'erc20',
    address: '0x2170Ed0880ac9A755fd29B2688956BD959F933F8'
  }
];

function normalizeAddress(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const prefixed = text.startsWith('0x') ? text : '0x' + text;
  if (!ethers.isAddress(prefixed)) return '';
  return ethers.getAddress(prefixed);
}

function normalizePrivateKey(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const prefixed = text.startsWith('0x') ? text : '0x' + text;
  return /^(0x)?[a-fA-F0-9]{64}$/.test(text) ? prefixed : '';
}

function resolveWallet(label, addressKey, privateKeyKeys) {
  let address = normalizeAddress(process.env[addressKey]);
  let derivedFrom = address ? addressKey : null;

  for (const key of privateKeyKeys) {
    const privateKey = normalizePrivateKey(process.env[key]);
    if (!privateKey) continue;
    const derivedAddress = new ethers.Wallet(privateKey).address;
    if (!address) {
      address = derivedAddress;
      derivedFrom = key;
    }
    return {
      label,
      address,
      derivedAddress,
      privateKeyPresent: true,
      source: derivedFrom,
      privateKeySource: key,
      addressMatchesPrivateKey: address.toLowerCase() === derivedAddress.toLowerCase()
    };
  }

  return {
    label,
    address,
    derivedAddress: null,
    privateKeyPresent: false,
    source: derivedFrom,
    privateKeySource: null,
    addressMatchesPrivateKey: null
  };
}

function getRpcUrls() {
  const urls = [];
  function add(value) {
    const text = String(value || '').trim();
    if (text && urls.indexOf(text) === -1) urls.push(text);
  }
  add(process.env.BSC_RPC_URL);
  String(process.env.BSC_RPC_URLS || '').split(',').forEach(add);
  [
    'https://bsc-dataseed.binance.org/',
    'https://bsc-dataseed1.binance.org/',
    'https://bsc-dataseed2.binance.org/',
    'https://bsc-dataseed3.binance.org/',
    'https://bsc-dataseed4.binance.org/'
  ].forEach(add);
  return urls;
}

async function connectProvider() {
  const urls = getRpcUrls();
  let lastError = null;
  for (const url of urls) {
    try {
      const provider = new ethers.JsonRpcProvider(url);
      const blockNumber = await provider.getBlockNumber();
      return { provider, url, blockNumber };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('No BSC RPC endpoint available');
}

async function readTokenBalance(provider, wallet, token) {
  if (token.type === 'native') {
    const raw = await provider.getBalance(wallet.address);
    return {
      key: token.key,
      symbol: token.symbol,
      label: token.label || token.symbol,
      type: token.type,
      address: null,
      raw: raw.toString(),
      decimals: token.decimals,
      formatted: ethers.formatUnits(raw, token.decimals)
    };
  }

  const contract = new ethers.Contract(token.address, ERC20_ABI, provider);
  let decimals = 18;
  let symbol = token.symbol;
  try {
    decimals = Number(await contract.decimals());
  } catch (_err) { }
  try {
    symbol = await contract.symbol();
  } catch (_err) { }

  const raw = await contract.balanceOf(wallet.address);
  return {
    key: token.key,
    symbol,
    label: token.label || token.key,
    type: token.type,
    address: token.address,
    raw: raw.toString(),
    decimals,
    formatted: ethers.formatUnits(raw, decimals)
  };
}

function printWalletHeader(wallet) {
  console.log('\n' + wallet.label);
  console.log('  address: ' + (wallet.address || '<missing>'));
  console.log('  address source: ' + (wallet.source || '<none>'));
  console.log('  private key present: ' + (wallet.privateKeyPresent ? 'yes (' + wallet.privateKeySource + ')' : 'no'));
  if (wallet.addressMatchesPrivateKey !== null) {
    console.log('  address matches private key: ' + (wallet.addressMatchesPrivateKey ? 'yes' : 'NO'));
  }
}

async function main() {
  const gasWarningBnb = Number(process.env.MIN_BNB_GAS_BALANCE || '0.0003');
  const wallets = [
    resolveWallet('MAIN_WALLET', 'MAIN_WALLET', ['MAIN_PK', 'MAIN_WALLET_PK']),
    resolveWallet('CAKE_WALLET', 'CAKE_WALLET', ['CAKE_PK']),
    resolveWallet('BSC_WALLET', 'BSC_WALLET', ['BSC_PK', 'BSC_WALLET_PK'])
  ];

  const { provider, url, blockNumber } = await connectProvider();
  console.log('BSC RPC: ' + url);
  console.log('BSC block: ' + blockNumber);
  console.log('Token universe: BTC, BNB native gas, WBNB, USDC, USDT, CAKE, ETH BEP20');
  console.log('Gas warning threshold: ' + gasWarningBnb + ' BNB');
  console.log('Note: BSC native balance is BNB. ETH on BSC is an ERC20/BEP20 token at 0x2170Ed0880ac9A755fd29B2688956BD959F933F8.');

  for (const wallet of wallets) {
    printWalletHeader(wallet);
    if (!wallet.address) {
      console.log('  error: missing or invalid wallet address/private key');
      continue;
    }

    for (const token of TOKEN_UNIVERSE) {
      try {
        const balance = await readTokenBalance(provider, wallet, token);
        const warning = token.type === 'native' && Number(balance.formatted) < gasWarningBnb
          ? '  LOW_GAS'
          : '';
        const tokenLabel = balance.label || (balance.key === balance.symbol ? balance.symbol : balance.key + '/' + balance.symbol);
        console.log('  ' + tokenLabel.padEnd(16) + balance.formatted + warning);
      } catch (err) {
        console.log('  ' + token.key.padEnd(16) + 'ERROR: ' + err.message);
      }
    }
  }
}

main().catch(err => {
  console.error('Balance check failed: ' + err.message);
  process.exit(1);
});

//. node utilities/check_wallet_balances.js
