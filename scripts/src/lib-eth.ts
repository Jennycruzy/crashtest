import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import { loadEnv } from './lib-sdk.js';

export const TESTNET_RPC = 'https://testnet.hashio.io/api';
export const TESTNET_MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';

export function testnetProvider(): ethers.JsonRpcProvider {
  return new ethers.JsonRpcProvider(TESTNET_RPC, 296, { staticNetwork: true });
}

/** Wallet for a key stored in an env file (key as hex without 0x). */
export function walletFromEnv(path: string, provider = testnetProvider()): ethers.Wallet {
  const env = loadEnv(path);
  const key = env.PRIVATE_KEY!;
  return new ethers.Wallet(key.startsWith('0x') ? key : `0x${key}`, provider);
}

/** Reads a Foundry artifact (abi + creation bytecode). */
export function readArtifact(path: string): { abi: ethers.InterfaceAbi; bytecode: string } {
  const j = JSON.parse(readFileSync(path, 'utf8'));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

export async function mirrorJson(path: string): Promise<any> {
  const r = await fetch(`${TESTNET_MIRROR}${path}`);
  if (!r.ok) throw new Error(`${path} -> HTTP ${r.status}`);
  return r.json();
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Hedera account balance in HBAR from the mirror node (works for contracts too). */
export async function hbarBalance(idOrEvm: string): Promise<number> {
  const a = await mirrorJson(`/accounts/${idOrEvm}`);
  return Number(a.balance.balance) / 1e8;
}
