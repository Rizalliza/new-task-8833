'use strict';

const { ethers } = require('ethers');

// PancakeSwap V3 SwapRouter
const SWAP_ROUTER_ADDRESS = '0x13f4EA83D0bd40E75C8222255bc855a974568Dd4';

const SWAP_ROUTER_ABI = [
    'function exactInputSingle(tuple(address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96)) external payable returns (uint256 amountOut)',
    'function multicall(uint256 deadline, bytes[] data) external payable returns (bytes[] results)',
    'function unwrapWETH9(uint256 amountMinimum, address recipient) external payable'
];

const ERC20_ABI = [
    'function approve(address spender, uint256 amount) external returns (bool)',
    'function allowance(address owner, address spender) external view returns (uint256)',
    'function balanceOf(address account) external view returns (uint256)',
    'function decimals() external view returns (uint8)'
];

const QUOTER_ABI = [
    'function quoteExactInputSingle(tuple(address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)'
];

const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const PANCAKE_V3_QUOTER = '0x78D78E420Da98ad378D7799bE8f4AF69033EB077';

function PancakeSwapExecutor(opts) {
    if (!(this instanceof PancakeSwapExecutor)) return new PancakeSwapExecutor(opts);
    this._bscConnection = opts.bscConnection;
    this._gasOracle = opts.gasOracle;
    this._logger = opts.logger || console;
    this._wallet = null;
    this._router = null;
    this._dryRun = opts.dryRun !== false;
    this._minConfirmations = opts.minConfirmations || 1;
    this._maxWaitMs = opts.maxWaitMs || 60000;
    this._slippageBps = opts.slippageBps || 50;
    this._pendingTxs = new Map();
}

PancakeSwapExecutor.prototype.initialize = async function(privateKey) {
    this._wallet = this._bscConnection.getSigner(privateKey);
    const provider = this._bscConnection.getProvider();
    this._router = new ethers.Contract(SWAP_ROUTER_ADDRESS, SWAP_ROUTER_ABI, this._wallet);
    const address = await this._wallet.getAddress();
    const balance = await this._bscConnection.getBalance(address);
    this._logger.info('[PancakeSwapExecutor] Wallet=' + address + ' BNB=' + ethers.formatEther(balance));
    return { address, balance: ethers.formatEther(balance) };
};

PancakeSwapExecutor.prototype.executeSwap = async function(order) {
    const startTime = Date.now();
    const txHash = null;

    try {
        if (this._dryRun) {
            this._logger.info('[PancakeSwapExecutor] DRY RUN: Would swap ' + order.amountIn + ' ' + order.tokenIn + ' -> ' + order.tokenOut);
            return {
                status: 'dry_run',
                order: order,
                txHash: null,
                amountOut: '0',
                gasUsed: 0,
                gasCostBNB: 0,
                durationMs: Date.now() - startTime
            };
        }

        const tokenIn = order.tokenIn;
        const tokenOut = order.tokenOut;
        const fee = order.fee || 2500;
        const amountIn = ethers.parseUnits(order.amountIn, order.decimalsIn || 18);

        // Get quote for minimum output
        const quoter = new ethers.Contract(
            PANCAKE_V3_QUOTER,
            QUOTER_ABI,
            this._bscConnection.getProvider()
        );

        let amountOutMin;
        try {
            const result = await quoter.quoteExactInputSingle.staticCall({
                tokenIn,
                tokenOut,
                amountIn,
                fee,
                sqrtPriceLimitX96: 0
            });
            const quoted = Array.isArray(result) ? result[0] : result.amountOut;
            const slippageFactor = BigInt(10000 - this._slippageBps);
            amountOutMin = (quoted * slippageFactor) / 10000n;
        } catch (err) {
            this._logger.warn('[PancakeSwapExecutor] Quoter failed, using 0 min output: ' + err.message);
            amountOutMin = 0n;
        }

        // Check/set approval
        if (tokenIn.toLowerCase() !== WBNB.toLowerCase()) {
            await this._ensureApproval(tokenIn, SWAP_ROUTER_ADDRESS, amountIn);
        }

        // Build swap params
        const deadline = Math.floor(Date.now() / 1000) + 300; // 5 min
        const params = {
            tokenIn: tokenIn,
            tokenOut: tokenOut,
            fee: fee,
            recipient: await this._wallet.getAddress(),
            deadline: deadline,
            amountIn: amountIn,
            amountOutMinimum: amountOutMin,
            sqrtPriceLimitX96: 0
        };

        // Estimate gas
        let gasLimit;
        try {
            gasLimit = await this._router.exactInputSingle.estimateGas(params, {
                value: tokenIn.toLowerCase() === WBNB.toLowerCase() ? amountIn : 0n
            });
            gasLimit = (gasLimit * 120n) / 100n; // 20% buffer
        } catch (err) {
            this._logger.warn('[PancakeSwapExecutor] Gas estimate failed, using default: ' + err.message);
            gasLimit = 300000n;
        }

        // Get gas price
        const gasPriceGwei = await this._gasOracle.getGasPrice('fast');
        const gasPrice = ethers.parseUnits(gasPriceGwei.toFixed(2), 'gwei');

        // Send transaction
        const tx = await this._router.exactInputSingle(params, {
            gasLimit: gasLimit,
            gasPrice: gasPrice,
            value: tokenIn.toLowerCase() === WBNB.toLowerCase() ? amountIn : 0n
        });

        this._logger.info('[PancakeSwapExecutor] Tx sent: ' + tx.hash);
        this._pendingTxs.set(tx.hash, { order, startTime });

        // Wait for confirmation
        const receipt = await this._waitForReceipt(tx.hash);
        this._pendingTxs.delete(tx.hash);

        if (!receipt || receipt.status !== 1) {
            throw new Error('Transaction failed or reverted: ' + (receipt ? receipt.transactionHash : 'unknown'));
        }

        // Parse amountOut from logs (simplified - in production parse Swap event)
        const gasCostBNB = Number(receipt.gasUsed * receipt.gasPrice) / 1e18;

        return {
            status: 'success',
            order: order,
            txHash: receipt.transactionHash,
            blockNumber: receipt.blockNumber,
            gasUsed: Number(receipt.gasUsed),
            gasCostBNB: gasCostBNB,
            amountOut: '0', // TODO: parse from event logs
            durationMs: Date.now() - startTime
        };

    } catch (err) {
        this._logger.error('[PancakeSwapExecutor] Swap failed: ' + err.message);
        return {
            status: 'failed',
            order: order,
            txHash: txHash,
            error: err.message,
            gasUsed: 0,
            gasCostBNB: 0,
            durationMs: Date.now() - startTime
        };
    }
};

PancakeSwapExecutor.prototype.simulateOrder = async function(order, legData) {
    if (!order || !order.tokenIn || !order.tokenOut) return { ok: false, error: 'missing_swap_order' };

    if (this._dryRun) {
        var rate = legData && parseFloat(legData.rate);
        return { ok: true, quote: legData, simulatedOutput: parseFloat(order.amountIn || 0) * (rate || 0) };
    }

    try {
        const amountIn = ethers.parseUnits(order.amountIn, order.decimalsIn || 18);
        const quoter = new ethers.Contract(
            PANCAKE_V3_QUOTER,
            QUOTER_ABI,
            this._bscConnection.getProvider()
        );
        const result = await quoter.quoteExactInputSingle.staticCall({
            tokenIn: order.tokenIn,
            tokenOut: order.tokenOut,
            amountIn,
            fee: order.fee || 2500,
            sqrtPriceLimitX96: 0
        });
        const quoted = Array.isArray(result) ? result[0] : result.amountOut;
        return {
            ok: quoted > 0n,
            quote: legData,
            simulatedOutput: ethers.formatUnits(quoted, order.decimalsOut || 18),
            simulatedOutputRaw: quoted.toString()
        };
    } catch (err) {
        return { ok: false, error: err.message, quote: legData };
    }
};

PancakeSwapExecutor.prototype._ensureApproval = async function(tokenAddr, spender, amount) {
    const token = new ethers.Contract(tokenAddr, ERC20_ABI, this._wallet);
    const owner = await this._wallet.getAddress();
    const current = await token.allowance(owner, spender);
    if (current >= amount) return;

    this._logger.info('[PancakeSwapExecutor] Approving ' + tokenAddr + ' for ' + ethers.formatEther(amount));
    const tx = await token.approve(spender, ethers.MaxUint256);
    await tx.wait(this._minConfirmations);
};

PancakeSwapExecutor.prototype._waitForReceipt = async function(txHash) {
    const start = Date.now();
    while (Date.now() - start < this._maxWaitMs) {
        const receipt = await this._bscConnection.getTransactionReceipt(txHash);
        if (receipt && receipt.blockNumber) {
            if (this._minConfirmations <= 1) return receipt;
            const currentBlock = await this._bscConnection.getBlockNumber();
            if (currentBlock - receipt.blockNumber >= this._minConfirmations - 1) {
                return receipt;
            }
        }
        await new Promise(r => setTimeout(r, 2000));
    }
    return null;
};

PancakeSwapExecutor.prototype.getPendingTxs = function() {
    return Array.from(this._pendingTxs.entries());
};

PancakeSwapExecutor.SWAP_ROUTER_ADDRESS = SWAP_ROUTER_ADDRESS;
PancakeSwapExecutor.PANCAKE_V3_QUOTER = PANCAKE_V3_QUOTER;
PancakeSwapExecutor.WBNB = WBNB;

module.exports = PancakeSwapExecutor;
