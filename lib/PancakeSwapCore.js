const { ethers } = require('ethers');
const { processInBatches } = require('../utilities/batchProcess');
const { createRateLimiter } = require('../utilities/rpcRateLimiter');
// PancakeSwap V3 addresses
const PANCAKE_V3_FACTORY = '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865';
const PANCAKE_V3_QUOTER = '0x78D78E420Da98ad378D7799bE8f4AF69033EB077';
const PANCAKE_V3_POOL_INIT_CODE_HASH = '0x6ce8eb472fa82df5469c6ab6d485f17c3ad13c8cd7af59b3d4a8026c5ce0f7e2';
const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';

// Standard BSC token addresses (extendable)
const TOKEN_MAP = {
  'WBNB': '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
  'BNB': '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
  'BUSD': '0xe9e7CEA3DedcA5984780Bafc599bD69ADd087D56',
  'USDT': '0x55d398326f99059fF775485246999027B3197955',
  'USDC': '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d',
  'ETH': '0x2170Ed0880ac9A755fd29B2688956BD959F933F8',
  'BTCB': '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c',
  'BTC': '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c',
  'CAKE': '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82',
  'XRP': '0x1D2F0da169ceB9fC7B3144628dB156f3F6c60dBE',
  'ADA': '0x3EE2200Efb3400fAbB9AacF31297cBdD1d435D47',
  'DOGE': '0xbA2aE424d960c26247Dd6c32edC70B295c744C43',
  'DOT': '0x7083609fCE4d1d8Dc0C979AAb8c869Ea2C873402',
  'MATIC': '0xCC42724C6683B7E57334c4E856f4c9965ED682bD',
  'LINK': '0xF8A0BF9cF54Bb92F17374d9e9A321E6a111a51bD',
  'LTC': '0x4338665CBB7B2485A8855A139b75D5e34AB0DB94',
  'SOL': '0x570A5D26f7765Ecb712C0924E4De545B89fD43dF',
  'AVAX': '0x1CE0c2827e2eF14D5C4f29a091d735A204794041',
  'UNI': '0xBf5140A22578168Fd562DcCea23525ffe3d6f747',
  'ATOM': '0x0Eb3a705fc547250A451a0e4AbEeDc7Ad956E03d',
  'ETC': '0x3d6545b08693daE087E957cb1180ee38B9e3c25E',
  'FIL': '0x0D8Ce2A99Bb6e3B7Db580eD848240e4a0F9aE153',
  'XTZ': '0x16939ef78684453bfDFb47825F8a5F714f12623a',
  'SUSHI': '0x947950BcC74888a40Ffa2593C5798F11Fc5124D4',
  'AAVE': '0xfb6115445Bff7b52FeB98650C87f44907E58f819',
  'MKR': '0x5f0Da599BB2ccC5086F8d29571C5F4eb1a76E73d',
  'COMP': '0x52CE071Bd9b1C4B00A0b92D298c512478CaD67e8',
  'YFI': '0x88f1A5ae2A3BF98AEAF342f26A30dbe794F6Dc5d',
  '1INCH': '0x111111111117dC0aa78b770fA6A738034120C302',
  'CRV': '0x8Ee32416a5e9b2C8d13BC99F3Cf3E239590aD852',
  'SNX': '0x9Ac983826058b8a9C7AA1C9171441191232E4434',
  'BONK': '0xA697e272a73744b343528C3Bc4702F2565b2F422',
}
/*
'BAL': '0xd4ed4E51D431da323e232c61E1cF90e60A62A703',
'SXP': '0x47BEAd2563dCBf3bF2c65C0A5B3c8f8B8e0E8e8E',
'BAND': '0xAD6cAEb32CD2c308980a548bD0Bc5AA4306c6c18',
'KAVA': '0x5F88D8112462221C3B9bD5B6B8B8b8b8b8b8b8b8',
'NEAR': '0x1Fa4a73a3F166D8BC4C1D3e3c0E0E0E0E0E0E0E0',
'FTM': '0xAD29AbB318620d6BF3D3DbD3C5D5E0E0E0E0E0E0',
'GRT': '0x8F18E6d8a23b8dF1b8b8b8b8b8b8b8b8b8b8b8b8',
'MANA': '0x26433c8127d9B0E0E0E0E0E0E0E0E0E0E0E0E0E0',
'SAND': '0x4A0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'AXS': '0x715D400F88C167884bbCc41C5FeA407ed4D2f8A0',
'CHZ': '0x3501D4a68F4B1E6A1E0E0E0E0E0E0E0E0E0E0E0E',
'ENJ': '0x6C0A0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'BAT': '0x101d824cA0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'ZRX': '0x1E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'REN': '0x2E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'LRC': '0x3E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'KNC': '0x4E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'BNT': '0x5E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'OCEAN': '0x6E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'RLC': '0x7E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'STORJ': '0x8E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'ANT': '0x9E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'NMR': '0xAE0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'MLN': '0xBE0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'DNT': '0xCE0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'CVC': '0xDE0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',
'REQ': '0xEE0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E0E',

*/

// PancakeSwap V3 Pool ABI (minimal)
const POOL_ABI = [
  'function token0() external view returns (address)',
  'function token1() external view returns (address)',
  'function fee() external view returns (uint24)',
  'function liquidity() external view returns (uint128)',
  'function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
  'function ticks(int24 tick) external view returns (uint128 liquidityGross, int128 liquidityNet, uint256 feeGrowthOutside0X128, uint256 feeGrowthOutside1X128, int56 tickCumulativeOutside, uint160 secondsPerLiquidityOutsideX128, uint32 secondsOutside, bool initialized)'
];

// ERC20 minimal ABI
const ERC20_ABI = [
  'function decimals() external view returns (uint8)',
  'function symbol() external view returns (string)',
  'function balanceOf(address account) external view returns (uint256)'
];

// PancakeSwap V3 Factory ABI
const FACTORY_ABI = [
  'function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool)'
];

// PancakeSwap V3 Quoter ABI
const QUOTER_ABI = [
  'function quoteExactInputSingle(tuple(address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)'
];

// Standard fee tiers on PancakeSwap V3: 0.01%, 0.05%, 0.25%, 1%.
const DEFAULT_FEE_TIERS = [100, 500, 2500, 10000];

function parseFeeTiers(value) {
  if (Array.isArray(value)) {
    return value.map(Number).filter(Number.isFinite);
  }

  if (typeof value === 'string' && value.trim()) {
    return value.split(',').map(v => Number(v.trim())).filter(Number.isFinite);
  }

  return DEFAULT_FEE_TIERS.slice();
}

function parseRpcUrls(primary, list) {
  var urls = [];
  function add(value) {
    var text = typeof value === 'string' ? value.trim() : '';
    if (text && urls.indexOf(text) === -1) urls.push(text);
  }

  add(primary);
  if (typeof list === 'string') {
    list.split(',').forEach(add);
  } else if (Array.isArray(list)) {
    list.forEach(add);
  }

  [
    'https://bsc-dataseed.binance.org/',
    'https://bsc-dataseed1.binance.org/',
    'https://bsc-dataseed2.binance.org/',
    'https://bsc-dataseed3.binance.org/',
    'https://bsc-dataseed4.binance.org/'
  ].forEach(add);

  return urls;
}

function PancakeSwapCore(opts) {
  if (!(this instanceof PancakeSwapCore)) return new PancakeSwapCore(opts);

  this._rpcUrl = opts.rpcUrl || process.env.BSC_RPC_URL || 'https://bsc-dataseed.binance.org/';
  this._rpcUrls = parseRpcUrls(this._rpcUrl, opts.rpcUrls || process.env.BSC_RPC_URLS);
  this._providerCursor = 0;
  this._providers = this._rpcUrls.map(url => new ethers.JsonRpcProvider(url));
  this._provider = this._providers[0];
  this._quoterAddress = opts.quoterAddress || PANCAKE_V3_QUOTER;
  this._factoryAddress = opts.factoryAddress || PANCAKE_V3_FACTORY;
  this._tokenMap = {};
  var tokenMap = Object.assign({}, TOKEN_MAP, opts.extraTokens || {});
  Object.keys(tokenMap).forEach(symbol => {
    this._tokenMap[symbol.toUpperCase()] = String(tokenMap[symbol]).toLowerCase();
  });
  this._poolCache = {};
  this._poolInflight = {};
  this._tickerCache = {};
  this._tickerInflight = {};
  this._tokenDecimals = {};
  this._cacheTtlMs = parseInt(opts.cacheTtlMs || 15000);
  this._feeTiers = parseFeeTiers(opts.feeTiers || opts.feeBps || process.env.pancakeFeeTiers);
  if (!this._feeTiers.length) this._feeTiers = DEFAULT_FEE_TIERS.slice();
  this._batchSize = Math.max(1, parseInt(opts.batchSize || 12));
  this._batchConcurrency = Math.max(1, parseInt(opts.batchConcurrency || 4));
  this._batchDelayMs = Math.max(0, parseInt(opts.batchDelayMs || 50));
  this._rpcLimiter = createRateLimiter({
    tokensPerSecond: opts.rpcTokensPerSecond || process.env.pancakeRpcTokensPerSecond || 20,
    burstCapacity: opts.rpcBurstCapacity || process.env.pancakeRpcBurstCapacity || 20,
    maxConcurrent: opts.rpcMaxConcurrent || process.env.pancakeRpcMaxConcurrent || 4
  });
  this._slippageBps = opts.slippageBps || 50;
  this._minLiquidityUSD = opts.minLiquidityUSD || 1000;
  this._logger = opts.logger || console;
  this._dryRun = opts.dryRun !== false;

  this._quoter = new ethers.Contract(this._quoterAddress, QUOTER_ABI, this._provider);
  this._factory = new ethers.Contract(this._factoryAddress, FACTORY_ABI, this._provider);
}

PancakeSwapCore.prototype.rpcCall = function (fn) {
  return this._rpcLimiter.schedule(fn);
};

PancakeSwapCore.prototype.nextProvider = function () {
  if (!this._providers.length) return this._provider;
  var provider = this._providers[this._providerCursor % this._providers.length];
  this._providerCursor += 1;
  return provider;
};

PancakeSwapCore.prototype.getFactory = function () {
  return new ethers.Contract(this._factoryAddress, FACTORY_ABI, this.nextProvider());
};

PancakeSwapCore.prototype.getPoolContract = function (poolAddr) {
  return new ethers.Contract(poolAddr, POOL_ABI, this.nextProvider());
};

PancakeSwapCore.prototype.getTokenContract = function (addr) {
  return new ethers.Contract(addr, ERC20_ABI, this.nextProvider());
};

// Resolve symbol to BSC address
PancakeSwapCore.prototype.getTokenAddress = function (symbol) {
  var addr = this._tokenMap[symbol.toUpperCase()];
  return addr || null;
};

PancakeSwapCore.prototype.hasToken = function (symbol) {
  return !!this._tokenMap[String(symbol).toUpperCase()];
};

PancakeSwapCore.prototype.getTokenSymbols = function () {
  var preferredByAddress = {};
  var symbols = Object.keys(this._tokenMap).sort();
  symbols.forEach(symbol => {
    var addr = this._tokenMap[symbol];
    if (!preferredByAddress[addr]) preferredByAddress[addr] = symbol;
    if (symbol === 'BNB' || symbol === 'BTC') preferredByAddress[addr] = symbol;
  });
  return Object.keys(preferredByAddress).map(addr => preferredByAddress[addr]).sort();
};

PancakeSwapCore.prototype.getPoolUniverseSymbols = function (baseSymbols, opts) {
  opts = opts || {};
  var includeTokenMap = opts.includeTokenMap !== false;
  var maxSymbols = parseInt(opts.maxSymbols || 0);
  var seen = {};
  var symbols = [];

  function add(symbol) {
    var normalized = String(symbol || '').trim().toUpperCase();
    if (!normalized || seen[normalized]) return;
    seen[normalized] = true;
    symbols.push(normalized);
  }

  (baseSymbols || []).forEach(add);
  if (includeTokenMap) this.getTokenSymbols().forEach(add);

  if (maxSymbols > 0) return symbols.slice(0, maxSymbols);
  return symbols;
};

PancakeSwapCore.prototype.getTickerCacheKey = function (fromSymbol, toSymbol) {
  return String(fromSymbol).toUpperCase() + '>' + String(toSymbol).toUpperCase();
};

// Get token decimals (cached)
PancakeSwapCore.prototype.getTokenDecimals = async function (symbolOrAddress) {
  var addr = ethers.isAddress(symbolOrAddress) ? symbolOrAddress : this.getTokenAddress(symbolOrAddress);
  if (!addr) return 18;
  if (this._tokenDecimals[addr]) return this._tokenDecimals[addr];

  try {
    var contract = this.getTokenContract(addr);
    var dec = await this.rpcCall(() => contract.decimals());
    this._tokenDecimals[addr] = Number(dec);
    return this._tokenDecimals[addr];
  } catch (err) {
    this._logger.warn('[PancakeSwap] Failed to get decimals for ' + addr + ': ' + err.message);
    return 18;
  }
};

// Compute pool address (CREATE2)
PancakeSwapCore.prototype.getPoolAddress = function (tokenA, tokenB, fee) {
  var [t0, t1] = tokenA.toLowerCase() < tokenB.toLowerCase() ? [tokenA, tokenB] : [tokenB, tokenA];
  var salt = ethers.keccak256(
    ethers.solidityPacked(['address', 'address', 'uint24'], [t0, t1, fee])
  );
  var initCodeHash = PANCAKE_V3_POOL_INIT_CODE_HASH;
  var poolAddr = ethers.getCreate2Address(this._factoryAddress, salt, initCodeHash);
  return poolAddr;
};

PancakeSwapCore.prototype.getPoolsForPair = async function (tokenIn, tokenOut) {
  var cacheKey = tokenIn.toLowerCase() + '>' + tokenOut.toLowerCase();
  if (this._poolCache[cacheKey]) return this._poolCache[cacheKey];
  if (this._poolInflight[cacheKey]) return this._poolInflight[cacheKey];

  this._poolInflight[cacheKey] = this._getPoolsForPairUncached(tokenIn, tokenOut)
    .then(pools => {
      this._poolCache[cacheKey] = pools;
      delete this._poolInflight[cacheKey];
      return pools;
    })
    .catch(err => {
      delete this._poolInflight[cacheKey];
      throw err;
    });

  return this._poolInflight[cacheKey];
};

PancakeSwapCore.prototype._getPoolsForPairUncached = async function (tokenIn, tokenOut) {
  var pools = await processInBatches(this._feeTiers, async fee => {
    try {
      var factory = this.getFactory();
      var poolAddr = await this.rpcCall(() => factory.getPool(tokenIn, tokenOut, fee));
      if (!poolAddr || poolAddr === ethers.ZeroAddress) return null;

      var pool = this.getPoolContract(poolAddr);
      var token0 = await this.rpcCall(() => pool.token0());
      var token1 = await this.rpcCall(() => pool.token1());
      var slot0 = await this.rpcCall(() => pool.slot0());
      var liquidity = await this.rpcCall(() => pool.liquidity());

      return {
        address: poolAddr,
        tokenIn: tokenIn,
        tokenOut: tokenOut,
        token0: token0.toLowerCase(),
        token1: token1.toLowerCase(),
        fee: fee,
        sqrtPriceX96: slot0.sqrtPriceX96,
        tick: slot0.tick,
        liquidity: liquidity.toString()
      };
    } catch (err) {
      return null;
    }
  }, {
    batchSize: this._feeTiers.length,
    concurrency: Math.min(this._batchConcurrency, this._feeTiers.length),
    delayMs: 0
  });

  return pools.filter(Boolean);
};

PancakeSwapCore.prototype.getDirectionalRate = function (pool, fromAddr, toAddr, fromDec, toDec) {
  var sqrtPrice = BigInt(pool.sqrtPriceX96);
  var Q96 = 2n ** 96n;
  var priceNum = Number(sqrtPrice) / Number(Q96);
  var rawToken1PerToken0 = priceNum * priceNum;
  var adjustedPrice;

  if (fromAddr === pool.token0 && toAddr === pool.token1) {
    adjustedPrice = rawToken1PerToken0 * Math.pow(10, fromDec - toDec);
  } else if (fromAddr === pool.token1 && toAddr === pool.token0) {
    adjustedPrice = (1 / rawToken1PerToken0) * Math.pow(10, fromDec - toDec);
  } else {
    return 0;
  }

  var feeMultiplier = 1 - (pool.fee / 1000000);
  return adjustedPrice * feeMultiplier;
};

PancakeSwapCore.prototype.pickBestPoolForDirection = function (pools, fromAddr, toAddr, fromDec, toDec) {
  var best = null;
  var bestRate = 0;

  for (let i = 0; i < pools.length; i++) {
    var pool = pools[i];
    var rate = this.getDirectionalRate(pool, fromAddr, toAddr, fromDec, toDec);
    if (rate > bestRate) {
      bestRate = rate;
      best = pool;
    }
  }

  return { pool: best, rate: bestRate };
};

PancakeSwapCore.prototype.pickBestQuotedPoolForDirection = async function (pools, fromAddr, toAddr, fromDec, toDec) {
  var best = null;
  var bestRate = 0;
  var amountIn = ethers.parseUnits('1', fromDec);

  for (let i = 0; i < pools.length; i++) {
    var pool = pools[i];
    try {
      var rawOut = await this.quoteExactInput(fromAddr, toAddr, pool.fee, amountIn, { quiet: true });
      var rate = parseFloat(ethers.formatUnits(rawOut, toDec));
      if (rate > bestRate) {
        bestRate = rate;
        best = pool;
      }
    } catch (_err) {
      // quoteExactInput already logs and returns 0 on quote failures.
    }
  }

  return { pool: best, rate: bestRate };
};

// Quote exact input amount via on-chain quoter
PancakeSwapCore.prototype.quoteExactInput = async function (tokenIn, tokenOut, fee, amountIn, opts) {
  opts = opts || {};
  try {
    var quoted = await this._quoter.quoteExactInputSingle.staticCall({
      tokenIn,
      tokenOut,
      amountIn,
      fee,
      sqrtPriceLimitX96: 0
    });
    var amountOut = Array.isArray(quoted) ? quoted[0] : quoted.amountOut;
    return amountOut.toString();
  } catch (err) {
    if (!opts.quiet) this._logger.warn('[PancakeSwap] Quote failed: ' + err.message);
    return '0';
  }
};

// Get a "ticker-like" object for a pair, compatible with CurrencyCore format
PancakeSwapCore.prototype.getTicker = async function (fromSymbol, toSymbol) {
  var cacheKey = this.getTickerCacheKey(fromSymbol, toSymbol);
  var cached = this._tickerCache[cacheKey];
  if (cached && Date.now() - cached.ts < this._cacheTtlMs) {
    return Object.assign({}, cached.ticker, { E: Date.now() });
  }
  if (this._tickerInflight[cacheKey]) return this._tickerInflight[cacheKey];

  this._tickerInflight[cacheKey] = this._getTickerUncached(fromSymbol, toSymbol)
    .then(ticker => {
      if (ticker) this._tickerCache[cacheKey] = { ts: Date.now(), ticker: ticker };
      delete this._tickerInflight[cacheKey];
      return ticker;
    })
    .catch(err => {
      delete this._tickerInflight[cacheKey];
      throw err;
    });

  return this._tickerInflight[cacheKey];
};

PancakeSwapCore.prototype._getTickerUncached = async function (fromSymbol, toSymbol) {
  var fromAddr = this.getTokenAddress(fromSymbol);
  var toAddr = this.getTokenAddress(toSymbol);
  if (!fromAddr || !toAddr) return null;

  var pools = await this.getPoolsForPair(fromAddr, toAddr);
  if (!pools.length) return null;

  var fromDec = await this.getTokenDecimals(fromAddr);
  var toDec = await this.getTokenDecimals(toAddr);
  var selected = await this.pickBestQuotedPoolForDirection(pools, fromAddr, toAddr, fromDec, toDec);
  var pool = selected.pool;
  if (!pool || selected.rate <= 0) return null;

  // When buying (from -> to): you get less due to fee
  // When selling (from -> to): you get less due to fee
  // In AMM terms: "bid" = what you receive selling 1 unit, "ask" = what you pay to buy 1 unit
  var bid = selected.rate;
  var ask = selected.rate > 0 ? 1 / selected.rate : 0;

  return {
    s: fromSymbol + toSymbol + '_PCS', // symbol
    b: bid.toFixed(8),                // bid price
    a: ask.toFixed(8),                // ask price
    B: pool.liquidity,                // bid qty (liquidity proxy)
    A: pool.liquidity,                // ask qty
    v: '0',
    n: 0,
    E: Date.now(),
    // PancakeSwap specific
    _venue: 'pancakeswap',
    _pool: pool.address,
    _fee: pool.fee,
    _feeTiersChecked: this._feeTiers,
    _fromAddr: fromAddr,
    _toAddr: toAddr,
    _fromDec: fromDec,
    _toDec: toDec,
    _sqrtPriceX96: pool.sqrtPriceX96,
    _tick: pool.tick
  };
};

// Batch fetch tickers for multiple pairs (used during candidate generation)
PancakeSwapCore.prototype.getTickersBatch = async function (pairs) {
  var results = {};
  await processInBatches(pairs, async p => {
    var ticker = await this.getTicker(p.from, p.to);
    if (ticker) {
      results[p.from + p.to] = ticker;
    }
  }, {
    batchSize: this._batchSize,
    concurrency: this._batchConcurrency,
    delayMs: this._batchDelayMs
  });
  return results;
};

// Health check
PancakeSwapCore.prototype.healthCheck = async function () {
  try {
    var provider = this.nextProvider();
    var block = await this.rpcCall(() => provider.getBlockNumber());
    return { ok: true, block: block, rpc: provider._getConnection ? provider._getConnection().url : this._rpcUrl };
  } catch (err) {
    return { ok: false, error: err.message };
  }
};

PancakeSwapCore.TOKEN_MAP = TOKEN_MAP;
PancakeSwapCore.PANCAKE_V3_FACTORY = PANCAKE_V3_FACTORY;
PancakeSwapCore.PANCAKE_V3_QUOTER = PANCAKE_V3_QUOTER;
PancakeSwapCore.PANCAKE_V3_POOL_INIT_CODE_HASH = PANCAKE_V3_POOL_INIT_CODE_HASH;
PancakeSwapCore.WBNB = WBNB;

module.exports = PancakeSwapCore;
