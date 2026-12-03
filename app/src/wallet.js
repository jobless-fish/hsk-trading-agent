import { ethers } from 'ethers';

const CHAIN_PARAMS = {
  177: { chainId: '0xb1', chainName: 'HSK Chain', nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: ['https://mainnet.hsk.xyz'], blockExplorerUrls: ['https://hsk.blockscout.com'] },
  133: { chainId: '0x85', chainName: 'HSK Chain Testnet', nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: ['https://testnet.hsk.xyz'], blockExplorerUrls: ['https://testnet-explorer.hsk.xyz'] },
};

export async function connect(chainId) {
  if (!window.ethereum) throw new Error('No injected wallet (MetaMask / OKX) found');
  await window.ethereum.request({ method: 'eth_requestAccounts' });
  try { await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN_PARAMS[chainId].chainId }] }); }
  catch (e) { if (e.code === 4902) await window.ethereum.request({ method: 'wallet_addEthereumChain', params: [CHAIN_PARAMS[chainId]] }); else throw e; }
  const provider = new ethers.BrowserProvider(window.ethereum);
  const signer = await provider.getSigner();
  return { provider, signer, address: await signer.getAddress() };
}

export const toPolicyTuple = (p) => ({
  maxTradeSize: ethers.parseUnits(String(p.maxTradeSize), 6), maxTradeBps: Math.round(p.maxTradeBps),
  dailyVolumeLimit: ethers.parseUnits(String(p.dailyVolumeLimit), 6), dailyLossLimit: ethers.parseUnits(String(p.dailyLossLimit), 6),
  minEdgeBps: Math.round(p.minEdgeBps), maxSlippageBps: Math.round(p.maxSlippageBps), stopLossBps: Math.round(p.stopLossBps),
});

export function vault(address, abi, signerOrProvider) { return new ethers.Contract(address, abi, signerOrProvider); }
export { ethers };
