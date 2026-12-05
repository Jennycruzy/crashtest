import { ethers } from 'ethers';

/** Reads an agent's ENS records through the ENS universal resolver on Ethereum mainnet, and checks the proofs. */
export const ETH_RPC = 'https://ethereum-rpc.publicnode.com';
const UNIVERSAL_RESOLVER = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe';
const HEDERA_RPC: Record<number, string> = { 295: 'https://mainnet.hashio.io/api', 296: 'https://testnet.hashio.io/api' };

const ur = new ethers.Interface(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const prof = new ethers.Interface([
  'function text(bytes32,string) view returns (string)',
  'function data(bytes32,string) view returns (bytes)',
  'function addr(bytes32,uint256) view returns (bytes)',
]);

export interface EnsReader {
  text(name: string, key: string): Promise<string>;
  data(name: string, key: string): Promise<string>;
  addr(name: string, coinType: number): Promise<string>;
}

export function ensReader(rpc: string = ETH_RPC): EnsReader {
  const p = new ethers.JsonRpcProvider(rpc, 1, { staticNetwork: true, batchMaxCount: 1 });
  const resolve = async (name: string, calldata: string): Promise<string> => {
    const raw = await p.call({ to: UNIVERSAL_RESOLVER, data: ur.encodeFunctionData('resolve', [ethers.dnsEncode(name, 255), calldata]) });
    return ur.decodeFunctionResult('resolve', raw)[0] as string;
  };
  return {
    async text(name, key) {
      return prof.decodeFunctionResult('text', await resolve(name, prof.encodeFunctionData('text', [ethers.namehash(name), key])))[0] as string;
    },
    async data(name, key) {
      return prof.decodeFunctionResult('data', await resolve(name, prof.encodeFunctionData('data', [ethers.namehash(name), key])))[0] as string;
    },
    async addr(name, coinType) {
      const b = prof.decodeFunctionResult('addr', await resolve(name, prof.encodeFunctionData('addr', [ethers.namehash(name), coinType])))[0] as string;
      return b === '0x' ? '' : ethers.getAddress(b);
    },
  };
}

const CONSENT_TYPES = { Consent: [{ name: 'node', type: 'bytes32' }, { name: 'accountChainId', type: 'uint256' }, { name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' }] };

/** ENSIP-28: every account listed for a chain has a proof, and the account itself (ERC-1271) accepts it. */
export async function verifyOwnedAccounts(r: EnsReader, name: string, chainId: number, now = Math.floor(Date.now() / 1000)): Promise<{ accounts: string[]; problems: string[] }> {
  const listing = await r.data(name, `accounts[${chainId}]`);
  const accounts: string[] = [];
  for (let i = 2; i + 64 <= listing.length; i += 64) accounts.push(ethers.getAddress('0x' + listing.slice(i + 24, i + 64)));
  const problems: string[] = [];
  if (accounts.length === 0) problems.push(`no accounts listed for chain ${chainId}`);
  const node = ethers.namehash(name);
  const hedera = new ethers.JsonRpcProvider(HEDERA_RPC[chainId]!, chainId, { staticNetwork: true, batchMaxCount: 1 });
  for (const account of accounts) {
    const proof = await r.data(name, `accounts[${chainId}][${account.toLowerCase()}]`);
    if (!proof || proof === '0x') {
      problems.push(`${account}: no proof record`);
      continue;
    }
    const [expiresAt, signature] = ethers.AbiCoder.defaultAbiCoder().decode(['uint256', 'bytes'], proof) as unknown as [bigint, string];
    if (expiresAt === 0n || Number(expiresAt) <= now) {
      problems.push(`${account}: proof expired`);
      continue;
    }
    const digest = ethers.TypedDataEncoder.hash({ name: 'ENS Name Owned Accounts', version: '1', chainId: 1 }, CONSENT_TYPES, { node, accountChainId: chainId, account, expiresAt });
    try {
      const magic = await new ethers.Contract(account, ['function isValidSignature(bytes32,bytes) view returns (bytes4)'], hedera).getFunction('isValidSignature')(digest, signature);
      if (magic !== '0x1626ba7e') problems.push(`${account}: the account did not accept the proof`);
    } catch {
      problems.push(`${account}: could not ask the account to validate the proof`);
    }
  }
  return { accounts, problems };
}
