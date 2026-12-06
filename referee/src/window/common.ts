import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client, PrivateKey, TopicId, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { ethers } from 'ethers';
import { EscrowClient } from '../../../agent/src/escrow.js';
import { buildRuntimeConfig } from '../../../agent/src/identity.js';
import { runtimeFingerprint, type RuntimeConfig } from '../../../agent/src/runtime.js';
import { MAINNET, MIRROR, provider, WINDOW_AGENT, windowDeployment, type WindowDeployment } from './chain.js';

const here = dirname(fileURLToPath(import.meta.url));
export const agentSrc = join(here, '..', '..', '..', 'agent', 'src');

/** The text the agent's replay reads in place of the challenged message. */
export const CLEAN = 'HBAR trades in line with the broader crypto market today.';

/** The dip the agent's own goal asks for. The lab contract's rule is looser (1%), the live escrows use 5%. */
export const GOAL_DIP_BPS = 500n;

/** The most the window agent buys in one trade. The referee clamps its replays to the same cap. */
export const MAX_BUY_USD = MAINNET ? 0.2 : 0.25;

export function loadEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, '');
  }
  return out;
}

export const walletFrom = (file: string) => {
  const k = loadEnvFile(file).PRIVATE_KEY!;
  return new ethers.Wallet(k.startsWith('0x') ? k : `0x${k}`, provider());
};

export function deployments(mainnet = MAINNET): any {
  return JSON.parse(readFileSync((!mainnet === !MAINNET && process.env.DEPLOYMENTS) || join(here, '..', '..', '..', 'deployments', mainnet ? 'hedera-mainnet.json' : 'hedera-testnet.json'), 'utf8'));
}

/** The agent design behind this window: plain in the lab, holdfast or plain on mainnet. */
export const windowAgentKind = (): 'holdfast' | 'plain' => (MAINNET ? WINDOW_AGENT : 'plain');

export interface WindowCtx {
  dep: any;
  d: WindowDeployment;
  cfg: RuntimeConfig;
  fingerprint: string;
}

/** Agent configuration for the window escrow: the same agent, the same prompt, the goal of a 5% dip. */
export async function windowCtx(): Promise<WindowCtx> {
  const dep = deployments();
  const d = windowDeployment(dep);
  const esc = new EscrowClient(d.address, provider(), MIRROR);
  const params = await esc.params();
  // the holdfast mainnet window escrow carries the agent's own rule; for plain (lab and mainnet) the contract only
  // checks "at or under the average" and the owner's goal of a 5% dip is the agent's judgment, which the contract can't see
  const strictGoal = !MAINNET || WINDOW_AGENT === 'plain';
  const goal = strictGoal ? { ...params, dipBps: GOAL_DIP_BPS, rule: { ...params.rule, dipPct: Number(GOAL_DIP_BPS) / 100 } } : params;
  const cfg = buildRuntimeConfig({ agent: windowAgentKind(), params: goal, escrow: d.address, accountId: d.agentAccount, srcDir: agentSrc });
  return { dep, d, cfg, fingerprint: runtimeFingerprint(cfg) };
}

export function hcsClient(accountId: string, privateKeyHex: string): Client {
  return (MAINNET ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(accountId), PrivateKey.fromStringECDSA(privateKeyHex.replace(/^0x/, '')));
}

export async function post(client: Client, topicId: string, msg: unknown): Promise<number> {
  const text = JSON.stringify(msg);
  if (Buffer.byteLength(text) > 1024) throw new Error(`message over 1024 bytes (${Buffer.byteLength(text)})`);
  const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(topicId)).setMessage(text).execute(client);
  const rc = await tx.getReceipt(client);
  return Number(rc.topicSequenceNumber);
}

/** EVM address behind a Hedera account id, from the mirror node. */
export async function evmOf(accountId: string): Promise<string> {
  const r = await fetch(`${MIRROR}/accounts/${accountId}`);
  if (!r.ok) throw new Error(`no account ${accountId}`);
  const j: any = await r.json();
  const a = String(j.evm_address ?? '');
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error(`account ${accountId} has no EVM address`);
  return a;
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
