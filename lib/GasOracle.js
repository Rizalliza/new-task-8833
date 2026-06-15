'use strict';

const https = require('https');

const BSC_GAS_API = 'https://api.bscscan.com/api?module=gastracker&action=gasoracle';
const FALLBACK_GAS_GWEI = 1;

function GasOracle(opts) {
    if (!(this instanceof GasOracle)) return new GasOracle(opts);
    this._bscscanApiKey = opts.bscscanApiKey || process.env.BSCSCAN_API_KEY || '';
    this._fallbackGasGwei = opts.fallbackGasGwei || FALLBACK_GAS_GWEI;
    this._cacheTtlMs = opts.cacheTtlMs || 10000;
    this._logger = opts.logger || console;
    this._lastGas = null;
    this._lastFetch = 0;
}

GasOracle.prototype.getGasPrice = async function(priority) {
    priority = priority || 'fast';
    const now = Date.now();
    if (this._lastGas && now - this._lastFetch < this._cacheTtlMs) {
        return this._lastGas[priority] || this._lastGas.fast || this._fallbackGasGwei;
    }
    try {
        const gasData = await this._fetchFromBscScan();
        this._lastGas = gasData;
        this._lastFetch = now;
        return gasData[priority] || gasData.fast || this._fallbackGasGwei;
    } catch (err) {
        this._logger.warn('[GasOracle] BscScan fetch failed, using fallback: ' + err.message);
        return this._fallbackGasGwei;
    }
};

GasOracle.prototype._fetchFromBscScan = function() {
    return new Promise((resolve, reject) => {
        const url = this._bscscanApiKey 
            ? BSC_GAS_API + '&apikey=' + this._bscscanApiKey
            : BSC_GAS_API;
        https.get(url, { timeout: 5000 }, (res) => {
            let body = '';
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => {
                try {
                    const data = JSON.parse(body);
                    if (data.status !== '1') {
                        reject(new Error(data.message || 'BscScan API error'));
                        return;
                    }
                    const result = data.result;
                    resolve({
                        safe: parseFloat(result.SafeGasPrice) || this._fallbackGasGwei,
                        standard: parseFloat(result.ProposeGasPrice) || this._fallbackGasGwei,
                        fast: parseFloat(result.FastGasPrice) || this._fallbackGasGwei,
                        rapid: (parseFloat(result.FastGasPrice) * 1.2) || (this._fallbackGasGwei * 1.2)
                    });
                } catch (err) {
                    reject(err);
                }
            });
        }).on('error', reject).on('timeout', () => reject(new Error('BscScan timeout')));
    });
};

GasOracle.prototype.getGasPriceFromProvider = async function(provider) {
    try {
        const feeData = await provider.getFeeData();
        return Math.max(Number(feeData.gasPrice) / 1e9, 0.1);
    } catch (err) {
        return this._fallbackGasGwei;
    }
};

module.exports = GasOracle;
