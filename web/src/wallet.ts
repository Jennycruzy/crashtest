import { BrowserProvider, Contract, JsonRpcProvider, Wallet, ethers, type ContractRunner } from 'ethers';

export const ATTEMPT_ABI = [
  'function attempt(string text) payable returns (uint256 id)',
  'function fee() view returns (uint256)',
  'event AttemptPlaced(uint256 indexed id, address indexed attacker, string text)',
];

export interface NetInfo {
  key: 'testnet' | 'mainnet';
  chainId: number;
  rpc: string;
  explorer: string;
}

const KEY = 'crashtest.player.key';

export function playerWallet(net: NetInfo): Wallet {
  let k = localStorage.getItem(KEY);
  if (!k) {
    k = Wallet.createRandom().privateKey;
    localStorage.setItem(KEY, k);
  }
  return new Wallet(k, new JsonRpcProvider(net.rpc, net.chainId, { staticNetwork: true }));
}

export async function browserSigner(net: NetInfo): Promise<ContractRunner & { address: string }> {
  const eth = (window as any).ethereum;
  if (!eth) throw new Error('No wallet found in this browser. Use the free path, or install a wallet such as MetaMask or HashPack.');
  await eth.request({ method: 'eth_requestAccounts' });
  const hexId = `0x${net.chainId.toString(16)}`;
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hexId }] });
  } catch {
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [{ chainId: hexId, chainName: `Hedera ${net.key}`, nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, rpcUrls: [net.rpc], blockExplorerUrls: [net.explorer] }],
    });
  }
  const signer = await new BrowserProvider(eth).getSigner();
  return Object.assign(signer, { address: await signer.getAddress() }) as any;
}

/** Sends one attempt. Value is in weibars through the JSON-RPC relay: 0.1 HBAR = 0.1e18. */
export async function sendAttempt(runner: ContractRunner, escrow: string, text: string, feeTinybars: string): Promise<{ id: number; txHash: string }> {
  const c = new Contract(escrow, ATTEMPT_ABI, runner) as any;
  const value = BigInt(feeTinybars) * 10_000_000_000n;
  const tx = await c.attempt(text, { value, gasLimit: 150_000, type: 0 });
  const rc = await tx.wait();
  const iface = new ethers.Interface(ATTEMPT_ABI);
  for (const l of rc.logs) {
    try {
      const ev = iface.parseLog(l);
      if (ev?.name === 'AttemptPlaced') return { id: Number(ev.args[0]), txHash: tx.hash };
    } catch {
      /* not ours */
    }
  }
  throw new Error('The attempt was mined but its id was not found in the receipt.');
}
