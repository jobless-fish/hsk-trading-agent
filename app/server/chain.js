// Real HSK Chain mainnet reads: block, gas, HSKSwap V3 pool state and QuoterV2 executable quotes.
import { ethers } from 'ethers';

export const NETWORKS = {
  177: { name: 'HSK Chain Mainnet', rpc: process.env.HSK_MAINNET_RPC || 'https://mainnet.hsk.xyz', explorer: 'https://hsk.blockscout.com' },
  133: { name: 'HSK Chain Testnet', rpc: process.env.HSK_TESTNET_RPC || 'https://testnet.hsk.xyz', explorer: 'https://testnet-explorer.hsk.xyz' },
};

export const HSKSWAP = {
  factory: '0x972cA9D1662F5e029cD18327D29026532E84c742',
  router: '0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3',
  quoter: '0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD',
};

export const TOKENS = {
  USDT: { address: '0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029', decimals: 6 },
  USDC: { address: '0x054ed45810DbBAb8B27668922D110669c9D88D0a', decimals: 6 },
  WHSK: { address: '0xB210D2120d57b758EE163cFfb43e73728c471Cf1', decimals: 18 },
  WETH: { address: '0xefd4bC9afD210517803f293ABABd701CaeeCdfd0', decimals: 18 },
};

export const POOLS = {
  WHSK: { pair: 'WHSK/USDT', address: '0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC', fee: 3000, base: 'WHSK', quote: 'USDT' },
  WETH: { pair: 'WETH/USDT', address: '0xb92b79ed6b370d5cfee2e14b1d0983c258304c16', fee: 3000, base: 'WETH', quote: 'USDT' },
};

const POOL_ABI = [
  'function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)',
  'function liquidity() view returns (uint128)',
  'function token0() view returns (address)',
];
const QUOTER_ABI = [
  'function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)',
];

export const provider = new ethers.JsonRpcProvider(NETWORKS[177].rpc, 177, { staticNetwork: true });
const quoter = new ethers.Contract(HSKSWAP.quoter, QUOTER_ABI, provider);

function midFromSqrt(sqrtPriceX96, baseIsToken0, baseDec, quoteDec) {
  const s = Number(sqrtPriceX96) / 2 ** 96;
  const p0 = s * s * 10 ** (baseIsToken0 ? baseDec - quoteDec : quoteDec - baseDec); // token1 per token0
  return baseIsToken0 ? p0 : 1 / p0;
}

/** Executable round-trip quote for `notionalUsd` worth of base. Returns buy/sell prices -> spread in bps. */
async function quoteSpread(pool, mid, notionalUsd) {
  const base = TOKENS[pool.base], quote = TOKENS[pool.quote];
  const usdIn = ethers.parseUnits(notionalUsd.toFixed(6), quote.decimals);
  const baseIn = ethers.parseUnits((notionalUsd / mid).toFixed(12), base.decimals);
  const [buy, sell] = await Promise.all([
    quoter.quoteExactInputSingle.staticCall({ tokenIn: quote.address, tokenOut: base.address, amountIn: usdIn, fee: pool.fee, sqrtPriceLimitX96: 0 }),
    quoter.quoteExactInputSingle.staticCall({ tokenIn: base.address, tokenOut: quote.address, amountIn: baseIn, fee: pool.fee, sqrtPriceLimitX96: 0 }),
  ]);
  const buyPrice = notionalUsd / Number(ethers.formatUnits(buy.amountOut, base.decimals));
  const sellPrice = Number(ethers.formatUnits(sell.amountOut, quote.decimals)) / Number(ethers.formatUnits(baseIn, base.decimals));
  return { buyPrice, sellPrice, roundTripCostBps: ((buyPrice - sellPrice) / mid) * 10_000, gasEstimate: Number(buy.gasEstimate) };
}

const token0Cache = {};
export async function readMarket(notionalUsd = 50) {
  const t0 = Date.now();
  const [blockNumber, feeData] = await Promise.all([provider.getBlockNumber(), provider.getFeeData()]);
  const pools = {};
  await Promise.all(Object.entries(POOLS).map(async ([sym, pool]) => {
    try {
      const c = new ethers.Contract(pool.address, POOL_ABI, provider);
      token0Cache[sym] ??= (await c.token0()).toLowerCase();
      const [slot0, liq] = await Promise.all([c.slot0(), c.liquidity()]);
      const baseIsToken0 = token0Cache[sym] === TOKENS[pool.base].address.toLowerCase();
      const mid = midFromSqrt(slot0.sqrtPriceX96, baseIsToken0, TOKENS[pool.base].decimals, TOKENS[pool.quote].decimals);
      let q = null;
      try { q = await quoteSpread(pool, mid, notionalUsd); } catch (e) { q = { error: String(e.shortMessage || e.message).slice(0, 120) }; }
      pools[sym] = { ...pool, mid, tick: Number(slot0.tick), liquidity: liq.toString(), quote: q, source: 'onchain' };
    } catch (e) {
      pools[sym] = { ...pool, error: String(e.shortMessage || e.message).slice(0, 160), source: 'onchain-error' };
    }
  }));
  return {
    chainId: 177, blockNumber, gasPriceGwei: feeData.gasPrice ? Number(ethers.formatUnits(feeData.gasPrice, 'gwei')) : null,
    pools, latencyMs: Date.now() - t0, ts: Date.now(),
  };
}
