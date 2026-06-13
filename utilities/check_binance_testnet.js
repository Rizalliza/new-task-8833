const path = require('path');
const env = require('node-env-file');
const api = require('binance');

const projectRoot = path.resolve(__dirname, '..');

try {
  env(path.join(projectRoot, '.keys'));
} catch (e) {
  // .keys is optional, but credentials are required for this check.
}
env(path.join(projectRoot, 'conf.ini'));

const testnetKey = process.env.binanceTestnetKey || process.env.binance_key;
const testnetSecret = process.env.binanceTestnetSecret || process.env.binance_secret;

if (!testnetKey || !testnetSecret) {
  console.error('Missing Binance testnet credentials in .keys or conf.ini');
  process.exit(1);
}

const client = new api.BinanceRest({
  key: testnetKey,
  secret: testnetSecret,
  recvWindow: parseInt(process.env.restRecvWindow || 10000),
  timeout: parseInt(process.env.restTimeout || 15000),
  disableBeautification: true,
  handleDrift: false,
  baseUrl: process.env.binanceTestnetBaseUrl || 'https://testnet.binance.vision/'
});

client.account()
  .then(account => {
    const balances = account.balances
      .filter(balance => parseFloat(balance.free) > 0 || parseFloat(balance.locked) > 0)
      .map(balance => ({
        asset: balance.asset,
        free: balance.free,
        locked: balance.locked
      }));

    console.log(JSON.stringify({
      canTrade: account.canTrade,
      accountType: account.accountType,
      balances: balances
    }, null, 2));
  })
  .catch(err => {
    if (err && err.message) {
      console.error(err.message);
    } else {
      console.error(JSON.stringify(err, null, 2));
    }
    process.exit(1);
  });

// node ./utilities/check_binance_testnet.js