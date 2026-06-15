'use strict';

const { ethers } = require('ethers');

function getConfiguredBscRpcUrls() {
    const urls = [];
    const add = (v) => {
        const text = typeof v === 'string' ? v.trim() : '';
        if (text) urls.push(text);
    };
    add(process.env.BSC_RPC_URL);
    add(process.env.BSC_RPC_URLS);
    const list = process.env.BSC_RPC_URLS;
    if (typeof list === 'string' && list.trim()) {
        list.split(',').map(s => s.trim()).filter(Boolean).forEach(add);
    }
    [
        'https://bsc-dataseed.binance.org/',
        'https://bsc-dataseed1.binance.org/',
        'https://bsc-dataseed2.binance.org/',
        'https://bsc-dataseed3.binance.org/',
        'https://bsc-dataseed4.binance.org/',
        'https://rpc.ankr.com/bsc',
        'https://bsc-mainnet.public.blastapi.io'
    ].forEach(add);
    return Array.from(new Set(urls));
}

function isRetryableRpcError(err) {
    if (!err) return false;
    const status = Number(err.status || err.code || err?.cause?.status || 0);
    const msg = String(err?.message || err || '').toLowerCase();
    return status === 0 || status === 408 || status === 425 || status === 429 ||
        status >= 500 || msg.includes('429') || msg.includes('rate limit') ||
        msg.includes('too many requests') || msg.includes('timeout') ||
        msg.includes('timed out') || msg.includes('econnreset') ||
        msg.includes('socket') || msg.includes('fetch failed') ||
        msg.includes('gateway') || msg.includes('service unavailable') ||
        msg.includes('nonce too low') || msg.includes('replacement transaction underpriced');
}

function maskEndpoint(url) {
    if (!url) return null;
    try {
        const parsed = new URL(url);
        const key = parsed.searchParams.get('api-key') || parsed.searchParams.get('api_key');
        if (key) {
            const suffix = key.length > 4 ? key.slice(-4) : '****';
            parsed.searchParams.delete('api_key');
            parsed.searchParams.set('api-key', '***' + suffix);
        }
        return parsed.toString();
    } catch (_e) {
        return String(url).replace(/api[-_]?key=([^&]+)/i, 'api-key=***');
    }
}

function createBscConnection(opts = {}) {
    const resolvedUrls = Array.isArray(opts.urls) ? opts.urls.filter(Boolean) : getConfiguredBscRpcUrls();
    const endpoints = Array.from(new Set(resolvedUrls)).map((url, index) => ({
        index, url, maskedUrl: maskEndpoint(url),
        provider: new ethers.JsonRpcProvider(url),
        failures: 0, successes: 0, lastError: null, cooldownUntil: 0
    }));

    const retryBudget = Math.max(1, Number(opts.maxRetries || endpoints.length || 1));
    const endpointCooldownMs = Math.max(0, Number(opts.cooldownMs || process.env.RPC_COOLDOWN_MS || 2000));
    let cursor = 0;

    const pickEndpoint = () => {
        if (!endpoints.length) return null;
        const now = Date.now();
        for (let offset = 0; offset < endpoints.length; offset++) {
            const idx = (cursor + offset) % endpoints.length;
            const ep = endpoints[idx];
            if (ep.cooldownUntil <= now) {
                cursor = (idx + 1) % endpoints.length;
                return ep;
            }
        }
        const ep = endpoints.slice().sort((a, b) => a.cooldownUntil - b.cooldownUntil)[0];
        cursor = (ep.index + 1) % endpoints.length;
        return ep;
    };

    const recordSuccess = (ep) => {
        if (!ep) return;
        ep.successes++; ep.failures = 0; ep.lastError = null; ep.cooldownUntil = 0;
    };

    const recordFailure = (ep, err) => {
        if (!ep) return;
        ep.failures++;
        ep.lastError = String(err?.message || err || 'RPC error');
        if (isRetryableRpcError(err) && endpointCooldownMs > 0) {
            ep.cooldownUntil = Date.now() + Math.min(endpointCooldownMs * Math.max(1, ep.failures), 30000);
        }
    };

    const callWithRotation = async (methodName, args = []) => {
        if (!endpoints.length) throw new Error('No BSC endpoints configured');
        let lastErr = null;
        for (let attempt = 0; attempt < retryBudget; attempt++) {
            const ep = pickEndpoint();
            if (!ep) break;
            try {
                const fn = ep.provider[methodName];
                if (typeof fn !== 'function') throw new Error(`Method ${methodName} not found on provider`);
                const result = await fn.apply(ep.provider, args);
                recordSuccess(ep);
                return result;
            } catch (err) {
                lastErr = err;
                recordFailure(ep, err);
                if (!isRetryableRpcError(err)) break;
            }
        }
        throw lastErr || new Error(`BSC RPC call failed: ${methodName}`);
    };

    return {
        getBlockNumber: () => callWithRotation('getBlockNumber'),
        getFeeData: () => callWithRotation('getFeeData'),
        getBalance: (address) => callWithRotation('getBalance', [address]),
        getTransactionCount: (address) => callWithRotation('getTransactionCount', [address]),
        sendTransaction: (signedTx) => callWithRotation('broadcastTransaction', [signedTx]),
        getTransactionReceipt: (hash) => callWithRotation('getTransactionReceipt', [hash]),
        estimateGas: (tx) => callWithRotation('estimateGas', [tx]),
        call: (tx) => callWithRotation('call', [tx]),
        getSigner: (privateKey) => {
            const ep = pickEndpoint();
            if (!ep) throw new Error('No BSC endpoint available');
            const normalizedPrivateKey = String(privateKey || '').startsWith('0x') ? privateKey : '0x' + privateKey;
            return new ethers.Wallet(normalizedPrivateKey, ep.provider);
        },
        getProvider: () => {
            const ep = pickEndpoint();
            return ep ? ep.provider : null;
        },
        getRpcPoolStatus: () => endpoints.map(ep => ({
            index: ep.index, url: ep.maskedUrl, failures: ep.failures,
            successes: ep.successes, lastError: ep.lastError,
            coolingDown: ep.cooldownUntil > Date.now(),
            cooldownMsRemaining: Math.max(0, ep.cooldownUntil - Date.now())
        })),
        listEndpoints: () => endpoints.map(ep => ep.url),
        listMaskedEndpoints: () => endpoints.map(ep => ep.maskedUrl)
    };
}

module.exports = { createBscConnection, getConfiguredBscRpcUrls, isRetryableRpcError, maskEndpoint };
