var CLI = require('clui'),
  clc = require('cli-color');

var Line = CLI.Line,
  LineBuffer = CLI.LineBuffer;

var UI = {};
// constructor
UI.init = (options) => {
  UI.options = options;

  UI.outputBuffer = new LineBuffer({
    x: 0,
    y: 0,
    width: 'console',
    height: 'console'
  });

  UI.message = new Line(UI.outputBuffer)
    .column(UI.options.UI.title, UI.options.UI.title.length, [clc.green])
    .fill()
    .store();

  UI.blankLine = new Line(UI.outputBuffer)
    .fill()
    .store();

  UI.cols = [10, 10, 20];
  /*
  UI.header = new Line(UI.outputBuffer)
    .column('Time', UI.cols[0], [clc.cyan])
    .column('Symbol', UI.cols[1], [clc.cyan])
    
    .column('Bid Price', UI.cols[2], [clc.cyan])
    .column('Bid Volume', UI.cols[3], [clc.cyan])
    
    .column('Ask Price', UI.cols[2], [clc.cyan])
    .column('Ask Volume', UI.cols[3], [clc.cyan])

    .column('Trades', UI.cols[1], [clc.cyan])
    
    .fill()
    .store();//*/

  UI.header = new Line(UI.outputBuffer)
    .column('Step A', UI.cols[0], [clc.cyan])
    .column('Step B', UI.cols[0], [clc.cyan])
    .column('Step C', UI.cols[0], [clc.cyan])
    .column('Venue', 8, [clc.cyan])

    .column('Raw %', UI.cols[1], [clc.cyan])
    .column('Net BNB %', 12, [clc.green])
    .column('Profit BNB', 14, [clc.green])
    .column('Net Std %', 12, [clc.green])
    .column('Profit Std', 14, [clc.green])

    .fill()
    .store();

  UI.line;
  UI.maxRows = process.env.maxRows;
  UI.outputBuffer.output();

  return UI;
};

UI.updateArbitageOpportunities = (tickers) => {
  if (!UI.outputBuffer || !tickers) {
    return;
  }

  UI.outputBuffer.lines.splice(3, UI.outputBuffer.lines.length - 3);
  //UI.maxRows = keys.length + 2;
  var startAmount = parseFloat(process.env.tradeStartAmount || 1);
  var feeBnbRate = parseFloat(process.env.feeBnbRate || 0.00075);
  var feeNormalRate = parseFloat(process.env.feeNormalRate || 0.001);
  var minNetProfitPct = parseFloat(process.env.minNetProfitPct || 0);
  var displayOnlyProfitable = process.env.displayOnlyProfitable === 'true';
  var visibleRows = 0;

  for (let i = 0; i < tickers.length && visibleRows < parseInt(UI.maxRows || 40); i++) {
    var ticker = tickers[i];
    if (!ticker) break;
    if (ticker.a) {
      var rawRate = getRouteExecutableRate(ticker, 0);
      var netBnbMultiplier = getRouteExecutableRate(ticker, feeBnbRate);
      var netNormalMultiplier = getRouteExecutableRate(ticker, feeNormalRate);
      var rate = ((rawRate - 1) * 100);
      var netBnbRate = ((netBnbMultiplier) - 1) * 100;
      var netNormalRate = ((netNormalMultiplier) - 1) * 100;
      if (displayOnlyProfitable && netBnbRate < minNetProfitPct) continue;

      var profitBnb = startAmount * (netBnbRate / 100);
      var profitNormal = startAmount * (netNormalRate / 100);
      var netBnbColor = netBnbRate >= 0 ? clc.green : clc.red;
      var netNormalColor = netNormalRate >= 0 ? clc.green : clc.red;
      var venuePath = ticker.venuePath || (ticker.venueConfig ? [ticker.venueConfig.a, ticker.venueConfig.b, ticker.venueConfig.c].map(venue => venue === 'pancakeswap' ? 'P' : 'B').join('/') : 'B/B/B');

      UI.line = new Line(UI.outputBuffer)
        .column((ticker.a_step_from || ticker.a.key).toString(), UI.cols[0], [clc.cyan])
        .column((ticker.b_step_from || ticker.b.stepFrom).toString(), UI.cols[0], [clc.cyan])
        .column((ticker.c_step_from || ticker.c.stepFrom).toString(), UI.cols[0], [clc.cyan])
        .column(venuePath, 8, [venuePath.indexOf('P') !== -1 ? clc.yellow : clc.cyan])

        .column(rate.toFixed(3).toString() + '%', UI.cols[1], [clc.cyan])
        .column(netBnbRate.toFixed(3).toString() + '%', 12, [netBnbColor])
        .column(profitBnb.toFixed(8).toString(), 14, [netBnbColor])
        .column(netNormalRate.toFixed(3).toString() + '%', 12, [netNormalColor])
        .column(profitNormal.toFixed(8).toString(), 14, [netNormalColor])

        .fill()
        .store();
      visibleRows++;
    } else {
      UI.line = new Line(UI.outputBuffer)
        .fill()
        .store();
      visibleRows++;
    }
  }

  if (visibleRows === 0) {
    var message = displayOnlyProfitable
      ? 'No executable net-positive routes above minNetProfitPct=' + minNetProfitPct + '%'
      : 'No routes available';
    UI.line = new Line(UI.outputBuffer)
      .column(message, message.length, [clc.yellow])
      .fill()
      .store();
  }

  UI.outputBuffer.output();
};

function getLegExecutableRate(leg) {
  if (!leg) return 0;
  var side = leg.tradeInfo && leg.tradeInfo.side;
  var bid = parseFloat(leg.b);
  var ask = parseFloat(leg.a);
  if (side === 'BUY') return ask > 0 ? 1 / ask : 0;
  if (side === 'SELL') return bid > 0 ? bid : 0;
  return parseFloat(leg.rate || 0);
}

function getRouteExecutableRate(ticker, binanceFeeRate) {
  var legs = [ticker.a, ticker.b, ticker.c];
  var rate = 1;
  for (let i = 0; i < legs.length; i++) {
    var leg = legs[i];
    var legRate = getLegExecutableRate(leg);
    if (!(legRate > 0)) return ticker.rate || 0;
    var venue = leg._venue || 'binance';
    var feeRate = venue === 'pancakeswap' ? 0 : binanceFeeRate;
    rate *= legRate * (1 - feeRate);
  }
  return rate;
}

UI.updateTickers = (tickers) => {
  if (!UI.outputBuffer || !tickers) {
    return;
  }


  var keys = Object.keys(tickers).sort();
  if (UI.outputBuffer.lines.length >= keys.length) UI.outputBuffer.lines.splice(3, keys.length);

  //UI.maxRows = keys.length + 2;

  for (let i = 0; i < keys.length; i++) {
    var ticker = tickers[keys[i]];
    if (!ticker) return;


    //*
    UI.line = new Line(UI.outputBuffer)
      .column(ticker.E.toString(), UI.cols[0])
      .column(ticker.s.toString(), UI.cols[1])
      // bid
      .column(ticker.b.toString(), UI.cols[2])
      .column(ticker.B.toString(), UI.cols[3])

      // ask
      .column(ticker.a.toString(), UI.cols[2])
      .column(ticker.A.toString(), UI.cols[3])

      .column(ticker.n.toString(), UI.cols[1])
      .fill()
      .store();//*/

  }
  UI.outputBuffer.output();
};


/*
    { eventType: 'aggTrade',
      eventTime: 1514559250559,
      symbol: 'XRPETH',
      tradeId: 916488,
      price: '0.00224999',
      quantity: '100.00000000',
      firstTradeId: 1090457,
      lastTradeId: 1090457,
      time: 1514559250554,
      maker: false,
      ignored: true }

*/
UI.updateUI = function (trimOld) {
  if (trimOld && UI.outputBuffer.lines.length > UI.maxRows) UI.outputBuffer.lines.splice(3, 1);
  UI.outputBuffer.output();
};

UI.addTrade = function (time, symbol, tradeId, price, quantity) {
  UI.line = new Line(UI.outputBuffer)
    .column(time.toString(), UI.cols[0])
    .column(symbol.toString(), UI.cols[1])
    .column(price.toString(), UI.cols[2])
    .column(quantity.toString(), UI.cols[3])
    .fill()
    .store();

  UI.updateUI(true);
};



module.exports = UI.init;
