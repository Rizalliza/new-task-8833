var TradingCore = require('./TradingCore');
var DBHelpers = require('./DBHelpers').DBHelpers;
var PairRanker = require('./PairRanker').PairRanker;
var CrossVenueCore = require('./CrossVenueCore');
var PancakeSwapCore = require('./PancakeSwapCore');
var { createBscConnection } = require('./BscConnectionManager');
var GasOracle = require('./GasOracle');
var PositionTracker = require('./PositionTracker');
var PnLEngine = require('./PnLEngine');
var ExecutionOrchestrator = require('./ExecutionOrchestrator');
var PancakeSwapExecutor = require('./PancakeSwapExecutor');
var BinanceExecutor = require('./BinanceExecutor');

function pickPrivateKeyByConfig(configKey, fallbackKeys) {
  var requestedKey = String(process.env[configKey] || '').trim();
  var keys = [];
  if (requestedKey) keys.push(requestedKey);
  fallbackKeys.forEach(function(key) {
    if (keys.indexOf(key) === -1) keys.push(key);
  });

  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (process.env[key]) return { key: key, value: process.env[key] };
  }
  return null;
}

module.exports = (ctrl) => {
  this.dbHelpers = new DBHelpers();
  this.pairRanker = new PairRanker();
  var executionMode = ctrl.options.trading.executionMode || 'paper';
  var liveExecutionEnabled = ctrl.options.trading.paperOnly === false && executionMode === 'live';

  // Initialize BSC connection manager
  var bscConn = createBscConnection({
    urls: process.env.BSC_RPC_URLS ? process.env.BSC_RPC_URLS.split(',') : [process.env.BSC_RPC_URL],
    cooldownMs: parseInt(process.env.RPC_COOLDOWN_MS || 2000),
    logFailures: true
  });
  ctrl.bscConnection = bscConn;

  // Initialize Gas Oracle
  var gasOracle = new GasOracle({
    bscscanApiKey: process.env.BSCSCAN_API_KEY,
    fallbackGasGwei: parseFloat(process.env.fallbackGasGwei || 1),
    cacheTtlMs: 10000,
    logger: ctrl.logger
  });
  ctrl.gasOracle = gasOracle;

  // Initialize PancakeSwap core
  var pancakeOpts = {
    rpcUrl: process.env.BSC_RPC_URL,
    dryRun: !liveExecutionEnabled,
    logger: ctrl.logger,
    feeTiers: process.env.pancakeFeeTiers,
    slippageBps: parseInt(process.env.pancakeSlippageBps || 50),
    cacheTtlMs: parseInt(process.env.pancakeCacheTtlMs || 15000),
    batchSize: parseInt(process.env.pancakeBatchSize || 12),
    batchConcurrency: parseInt(process.env.pancakeBatchConcurrency || 4),
    batchDelayMs: parseInt(process.env.pancakeBatchDelayMs || 50),
    rpcTokensPerSecond: parseInt(process.env.pancakeRpcTokensPerSecond || 20),
    rpcBurstCapacity: parseInt(process.env.pancakeRpcBurstCapacity || 20),
    rpcMaxConcurrent: parseInt(process.env.pancakeRpcMaxConcurrent || 4),
    extraTokens: ctrl.options.pancakeSwap && ctrl.options.pancakeSwap.extraTokens ? ctrl.options.pancakeSwap.extraTokens : {}
  };

  ctrl.pancakeCore = new PancakeSwapCore(pancakeOpts);
  var enabledVenues = process.env.enabledVenues ? process.env.enabledVenues.split(',') : ['binance', 'pancakeswap'];
  var includeTokenMapPoolUniverse = process.env.includeTokenMapPoolUniverse === 'true';
  if (includeTokenMapPoolUniverse && ctrl.pancakeCore.getPoolUniverseSymbols) {
    var maxUniverseSymbols = parseInt(process.env.maxPancakeUniverseSymbols || 0);
    var universeSymbols = ctrl.pancakeCore.getPoolUniverseSymbols(
      [ctrl.options.arbitrage.start].concat(ctrl.options.arbitrage.paths || []),
      { includeTokenMap: true, maxSymbols: maxUniverseSymbols }
    );
    ctrl.options.arbitrage.paths = universeSymbols.filter(symbol => symbol !== ctrl.options.arbitrage.start);
    ctrl.logger.info('[PancakeSwap] TOKEN_MAP pool universe enabled: ' + universeSymbols.length + ' symbols');
  }

  // Health check PancakeSwap connection
  if (enabledVenues.indexOf('pancakeswap') !== -1) {
    ctrl.pancakeCore.healthCheck().then(health => {
      if (health.ok) {
        ctrl.logger.info('[PancakeSwap] Connected to BSC at block ' + health.block + ' via ' + health.rpc);
      } else {
        ctrl.logger.error('[PancakeSwap] Connection failed: ' + health.error);
      }
    }).catch(err => {
      ctrl.logger.error('[PancakeSwap] Health check error: ' + err.message);
    });
  }

  // Initialize real executors only in explicit live mode.
  var pancakeExecutor = null;
  var binanceExecutor = null;

  if (liveExecutionEnabled) {
    // PancakeSwap executor needs wallet
    var pancakeWallet = pickPrivateKeyByConfig('pancakeExecutionWalletKey', ['MAIN_PK', 'MAIN_WALLET_PK', 'CAKE_PK', 'BSC_WALLET_PK', 'BSC_PK']);
    if (pancakeWallet) {
      pancakeExecutor = new PancakeSwapExecutor({
        bscConnection: bscConn,
        gasOracle: gasOracle,
        logger: ctrl.logger,
        dryRun: false,
        slippageBps: parseInt(process.env.pancakeSlippageBps || 50),
        minConfirmations: parseInt(process.env.bscMinConfirmations || 1),
        maxWaitMs: parseInt(process.env.bscMaxWaitMs || 60000)
      });
      ctrl.logger.info('[PancakeSwapExecutor] Wallet key source: ' + pancakeWallet.key);
      pancakeExecutor.initialize(pancakeWallet.value).then(info => {
        ctrl.logger.info('[PancakeSwapExecutor] Wallet ready: ' + info.address);
      }).catch(err => {
        ctrl.logger.error('[PancakeSwapExecutor] Wallet init failed: ' + err.message);
      });
    } else {
      ctrl.logger.warn('[PancakeSwapExecutor] No CAKE_PK, BSC_WALLET_PK, or BSC_PK set, PancakeSwap execution disabled');
    }

    // Binance executor needs live REST client
    if (ctrl.exchange && process.env.binanceLiveKey && process.env.binanceLiveSecret) {
      const liveApi = require('binance');
      var liveRest = new liveApi.BinanceRest({
        key: process.env.binanceLiveKey,
        secret: process.env.binanceLiveSecret,
        timeout: parseInt(process.env.restTimeout || 15000),
        recvWindow: parseInt(process.env.restRecvWindow || 10000),
        disableBeautification: false,
        handleDrift: true
      });
      binanceExecutor = new BinanceExecutor({
        restClient: liveRest,
        logger: ctrl.logger,
        dryRun: false,
        maxWaitMs: parseInt(process.env.binanceMaxWaitMs || 30000)
      });
      ctrl.logger.info('[BinanceExecutor] Live execution ready');
    } else {
      ctrl.logger.warn('[BinanceExecutor] No live credentials set, Binance execution disabled');
    }
  }

  // Initialize position tracker and P&L engine
  var positionTracker = new PositionTracker({
    logger: ctrl.logger,
    maxExposureUSD: parseFloat(process.env.maxExposureUSD || 100),
    autoHedge: process.env.autoHedge !== 'false',
    hedgeSlippageBps: parseInt(process.env.hedgeSlippageBps || 100)
  });
  ctrl.positionTracker = positionTracker;

  var pnlEngine = new PnLEngine({
    logger: ctrl.logger,
    logFile: process.env.pnlLogFile || 'log/pnl.jsonl'
  });
  ctrl.pnlEngine = pnlEngine;

  // Initialize execution orchestrator
  var orchestrator = null;
  if (pancakeExecutor || binanceExecutor) {
    orchestrator = new ExecutionOrchestrator({
      binanceExecutor: binanceExecutor,
      pancakeExecutor: pancakeExecutor,
      positionTracker: positionTracker,
      pnlEngine: pnlEngine,
      logger: ctrl.logger,
      abortOnFailure: process.env.abortOnFailure !== 'false',
      autoHedge: process.env.autoHedge !== 'false',
      maxLegDurationMs: parseInt(process.env.maxLegDurationMs || 30000),
      minProfitThresholdUSD: parseFloat(process.env.minProfitThresholdUSD || 0.5),
      concurrentLegExecution: process.env.concurrentLegExecution === 'true',
      requireAllLegSimulations: process.env.requireAllLegSimulations !== 'false',
      verificationLog: process.env.verificationLog || 'log/verification_signals.jsonl',
      feeBnbRate: parseFloat(process.env.feeBnbRate || 0.00075)
    });
    ctrl.orchestrator = orchestrator;
  }

  // Initialize cross-venue core
  var crossVenueOpts = {
    binanceCore: ctrl.currencyCore,
    pancakeCore: ctrl.pancakeCore,
    logger: ctrl.logger,
    enabledVenues: enabledVenues,
    pancakeTokenAllowlist: process.env.pancakeTokenAllowlist ? process.env.pancakeTokenAllowlist.split(',').map(s => s.trim().toUpperCase()).filter(Boolean) : [],
    routeTokenAllowlist: process.env.routeTokenAllowlist ? process.env.routeTokenAllowlist.split(',').map(s => s.trim().toUpperCase()).filter(Boolean) : [],
    includeBinanceOnlyRoutes: process.env.includeBinanceOnlyRoutes === 'true',
    minPancakeLiquidity: process.env.minPancakeLiquidity || '1000000000000000000',
    paperOnly: !liveExecutionEnabled
  };
  if (includeTokenMapPoolUniverse && process.env.expandAllowlistWithTokenMap !== 'false') {
    var allowlistUniverse = ctrl.pancakeCore.getPoolUniverseSymbols(
      [ctrl.options.arbitrage.start].concat(ctrl.options.arbitrage.paths || []),
      { includeTokenMap: true, maxSymbols: parseInt(process.env.maxPancakeUniverseSymbols || 0) }
    );
    var allowlistSet = {};
    allowlistUniverse.forEach(symbol => { allowlistSet[symbol] = true; });
    crossVenueOpts.pancakeTokenAllowlist.forEach(symbol => { allowlistSet[symbol] = true; });
    crossVenueOpts.routeTokenAllowlist.forEach(symbol => { allowlistSet[symbol] = true; });
    crossVenueOpts.pancakeTokenAllowlist = Object.keys(allowlistSet).sort();
    crossVenueOpts.routeTokenAllowlist = Object.keys(allowlistSet).sort();
  }

  ctrl.crossVenueCore = new CrossVenueCore(crossVenueOpts);
  if (orchestrator && typeof orchestrator.setQuoteProvider === 'function') {
    orchestrator.setQuoteProvider(ctrl.crossVenueCore);
  }

  // Override the stream tick handler for cross-venue candidates
  ctrl.storage.streamTick = async (stream, streamID) => {
    ctrl.storage.streams[streamID] = stream;
    if (streamID == 'allMarketTickers') {
      try {
        ctrl.storage.candidates = await ctrl.crossVenueCore.getCrossVenueCandidates(stream, ctrl.options.arbitrage);
        var pairToTrade = this.pairRanker.getPairRanking(ctrl.storage.candidates, ctrl.storage.pairRanks, ctrl, ctrl.logger);
        if (pairToTrade != 'none') {
          // console.log("<----GO TRADE---->");
        }
        if (this.tradingCore)
          this.tradingCore.updateCandidateQueue(stream, ctrl.storage.candidates, ctrl.storage.trading.queue);
        ctrl.UI.updateArbitageOpportunities(ctrl.storage.candidates);
        if (ctrl.options.storage.logHistory) {
          this.dbHelpers.saveArbRows(ctrl.storage.candidates, ctrl.storage.db, ctrl.logger);
          this.dbHelpers.saveRawTick(stream.arr, ctrl.storage.db, ctrl.logger);
        }
      } catch (err) {
        ctrl.logger.error('[CrossVenue] Error in streamTick: ' + err.message);
      }
    }
  };

  // loading the CurrencyCore starts the streams
  ctrl.logger.info('--- Starting Currency Streams');
  ctrl.currencyCore = require('./CurrencyCore')(ctrl);
  ctrl.crossVenueCore._binanceCore = ctrl.currencyCore;

  // Initialize TradingCore with production support
  this.tradingCore = new TradingCore(
    ctrl.options.trading,
    ctrl.currencyCore,
    ctrl.pancakeCore,
    ctrl.testnetExchange,
    ctrl.crossVenueCore
  );

  // Attach production components
  this.tradingCore._orchestrator = orchestrator;
  this.tradingCore._positionTracker = positionTracker;
  this.tradingCore._pnlEngine = pnlEngine;
  this.tradingCore._logger = ctrl.logger;

  this.tradingCore.on('paperTrade', trade => {
    var venueStr = trade.venueConfig ? '[A:' + trade.venueConfig.a + ' B:' + trade.venueConfig.b + ' C:' + trade.venueConfig.c + ']' : '';
    ctrl.logger.info('[paper-trade] ' + venueStr + ' ' + trade.route + ' netPct=' + trade.netPct.toFixed(3) + '% profit=' + trade.estimatedProfit.toFixed(8) + ' ' + trade.startAsset);
  });

  this.tradingCore.on('testnetValidation', result => {
    ctrl.logger.info('[testnet-validate] ' + result.route + ' status=' + result.status + ' accepted=' + result.acceptedLegs + '/' + result.legs.length);
  });

  this.tradingCore.on('liveTradeComplete', result => {
    ctrl.logger.info('[live-trade] Route=' + result.route + ' status=' + result.status + ' profit=' + (result.netProfit || 0).toFixed(4));
    pnlEngine.printSummary();
  });

  // Periodic P&L summary
  setInterval(() => {
    if (pnlEngine) pnlEngine.printSummary();
  }, 60000);

  ctrl.logger.info('----- Bot Startup Finished -----');
  ctrl.logger.info('[Production] PaperOnly=' + ctrl.options.trading.paperOnly + ' ExecutionMode=' + ctrl.options.trading.executionMode);
  if (orchestrator) {
    ctrl.logger.info('[Production] Live execution ENABLED: PancakeSwap=' + (pancakeExecutor ? 'YES' : 'NO') + ' Binance=' + (binanceExecutor ? 'YES' : 'NO'));
  } else {
    ctrl.logger.info('[Production] Live execution DISABLED - running in paper/simulation mode');
  }
};
