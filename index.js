// load logger library
const logger = require('./lib/LoggerCore');
require('dotenv').config();
var env = require('node-env-file');
try {
  env(__dirname + '/.keys');
} catch (e) {
  console.warn('No .keys was provided, running with defaults.');
}
env(__dirname + '/conf.ini');

logger.info('\n\n\n----- Bot Starting : -----\n\n\n');

var exchangeAPI = {};
var testnetAPI = false;
var binanceColumns = (process.env.binanceColumns || 'BNB,ETH,USDT')
  .split(',')
  .map(s => s.trim().toUpperCase())
  .filter(Boolean);
var binanceStartingPoint = (process.env.binanceStartingPoint || 'BTC').trim().toUpperCase();
var executionMode = process.env.executionMode || 'paper';
var paperOnly = process.env.paperOnly !== 'false';

if (!process.env.activeExchange) process.env.activeExchange = 'binance';
if (!process.env.restTimeout) process.env.restTimeout = '15000';
if (!process.env.restRecvWindow) process.env.restRecvWindow = '10000';

logger.info('--- Loading Exchange API');

if (process.env.activeExchange == 'binance') {
  logger.info('--- \tActive Exchange:' + process.env.activeExchange);

  const api = require('binance');
  const beautifyResponse = false;
  exchangeAPI = new api.BinanceRest({
    timeout: parseInt(process.env.restTimeout),
    recvWindow: parseInt(process.env.restRecvWindow),
    disableBeautification: beautifyResponse
  });
  exchangeAPI.WS = new api.BinanceWS(beautifyResponse);

  if (process.env.binanceTestnetKey && process.env.binanceTestnetSecret) {
    testnetAPI = new api.BinanceRest({
      key: process.env.binanceTestnetKey,
      secret: process.env.binanceTestnetSecret,
      timeout: parseInt(process.env.restTimeout),
      recvWindow: parseInt(process.env.restRecvWindow),
      disableBeautification: beautifyResponse,
      handleDrift: true,
      baseUrl: process.env.binanceTestnetBaseUrl || 'https://testnet.binance.vision/'
    });
    logger.info('--- \tBinance Spot Testnet client configured');
  } else {
    logger.info('--- \tBinance Spot Testnet client not configured');
  }
}

var botOptions = {
  UI: {
    title: 'Top Potential Arbitrage Triplets, via: ' + binanceColumns.join(',')
  },
  arbitrage: {
    paths: binanceColumns,
    start: binanceStartingPoint
  },
  storage: {
    logHistory: false
  },
  trading: {
    paperOnly: paperOnly,
    executionMode: executionMode,
    paperTradeLog: process.env.paperTradeLog || 'log/paper_trades.jsonl',
    testnetTradeLog: process.env.testnetTradeLog || 'log/testnet_trade_attempts.jsonl',
    liveTradeLog: process.env.liveTradeLog || 'log/live_trades.jsonl',
    verificationLog: process.env.verificationLog || 'log/verification_signals.jsonl',
    tradeStartAmount: parseFloat(process.env.tradeStartAmount || 1),
    tradeStartAmountUSDT: parseFloat(process.env.tradeStartAmountUSDT || 0),
    feeBnbRate: parseFloat(process.env.feeBnbRate || 0.00075),
    feeNormalRate: parseFloat(process.env.feeNormalRate || 0.001),
    pancakeFeeRate: parseFloat(process.env.pancakeFeeRate || 0.0025),
    paperTradeCooldownMs: parseInt(process.env.paperTradeCooldownMs || 60000),
    minNetProfitPct: parseFloat(process.env.minNetProfitPct || 0),
    minQueuePercentageThreshold: parseFloat(process.env.minQueuePercentageThreshold || 3),
    minHitsThreshold: parseInt(process.env.minHitsThreshold || 5),
    maxActiveLiveRoutes: parseInt(process.env.maxActiveLiveRoutes || 1),
    maxLiveSubmissions: parseInt(process.env.maxLiveSubmissions || 0),
    stopAfterLiveSubmissions: process.env.stopAfterLiveSubmissions === 'true'
  },
  pancakeSwap: {
    extraTokens: process.env.pancakeExtraTokens ? JSON.parse(process.env.pancakeExtraTokens) : {}
  }
},
  ctrl = {
    options: botOptions,
    storage: {
      trading: { queue: [], active: [] },
      candidates: [],
      streams: [],
      pairRanks: []
    },
    logger: logger,
    exchange: exchangeAPI,
    testnetExchange: testnetAPI
  };

ctrl.UI = require('./lib/UI')(ctrl.options);
ctrl.events = require('./lib/EventsCore')(ctrl);

require('./lib/BotCore')(ctrl);

ctrl.logger.info('----- Bot Startup Finished -----');

/*


node TriangularArbitrage/index.js

*/
