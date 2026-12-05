import { ethers } from 'ethers';
import { NETS } from './config.js';
import { mirrorGet } from './mirror.js';
import { providerFor } from './chain.js';

export interface Sponsor {
  wallet: ethers.Wallet;
  address: string;
  grantHbar: string;
}

export function sponsorFromKey(key: string, grantHbar = '1'): Sponsor {
  const wallet = new ethers.Wallet(key.startsWith('0x') ? key : `0x${key}`, providerFor('testnet'));
  return { wallet, address: wallet.address, grantHbar };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Creates a real testnet account for a browser-held key by sending its alias a small HBAR grant.
 * A transfer to a new alias needs about 1M gas for the account creation.
 */
export async function fundPlayer(s: Sponsor, address: string): Promise<{ txHash: string; accountId: string | null }> {
  const tx = await s.wallet.sendTransaction({ to: address, value: ethers.parseEther(s.grantHbar), gasLimit: 1_000_000 });
  await tx.wait();
  let accountId: string | null = null;
  for (let i = 0; i < 8 && !accountId; i++) {
    try {
      const a: any = await mirrorGet('testnet', `/accounts/${address}`, 500);
      accountId = a.account ?? null;
    } catch {
      await sleep(1500);
    }
  }
  void NETS;
  return { txHash: tx.hash, accountId };
}
