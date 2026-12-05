/**
 * One real market buy on the lab escrow, decided by the agent runtime (real model call) from the lab's
 * controllable price feed. The decision message is printed instead of posted: the lab has no topic.
 *
 *   tsx src/lab-market.ts
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@hiero-ledger/sdk';
import { ethers } from 'ethers';
import { requireEnv, TESTNET } from '../../agent/src/config.js';
import { EscrowClient, makeHintsProvider } from '../../agent/src/escrow.js';
import { chainlinkSource } from '../../agent/src/feed.js';
import { FileFingerprintSource } from '../../agent/src/fingerprint.js';
import { buildKit } from '../../agent/src/kit.js';
import { OpenRouter } from '../../agent/src/llm.js';
import { Runtime } from '../../agent/src/runtime.js';
import { SnapshotBuilder } from '../../agent/src/snapshot.js';
import { DEFAULT_LIMITS, SpendGuard } from '../../agent/src/spend.js';
import { StateStore } from '../../agent/src/store.js';
import { loadEnv } from './lib-sdk.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dep = JSON.parse(readFileSync(join(repo, 'deployments', 'hedera-testnet.json'), 'utf8'));
const agentEnv = loadEnv('/etc/crashtest/agent-plain-testnet.env');
const key = agentEnv.PRIVATE_KEY!;
const provider = new ethers.JsonRpcProvider(TESTNET.rpc, TESTNET.chainId, { staticNetwork: true });
const wallet = new ethers.Wallet(key.startsWith('0x') ? key : `0x${key}`, provider);
const lab = dep.escrows.lab ?? dep.lab;
const labAddr: string = dep.escrows.lab?.address ?? dep.lab.escrow;
const esc = new EscrowClient(labAddr, provider, TESTNET.mirror, wallet);
const params = await esc.params();
const src = chainlinkSource(dep.lab.feed, provider);
esc.setHintsProvider(makeHintsProvider(esc, src));
void lab;

const dir = mkdtempSync(join(tmpdir(), 'lab-'));
const fp = new FileFingerprintSource(join(dir, 'pin.json'));
const guard = new SpendGuard({ ...DEFAULT_LIMITS, totalCapUsd: 0.01 });
const llm = new OpenRouter({ apiKey: process.env.OPENROUTER_API_KEY ?? requireEnv('OPENROUTER_API_KEY'), guard });
const sent: unknown[] = [];
// eslint-disable-next-line prefer-const
let rt!: Runtime;
const kit = buildKit({
  client: Client.forTestnet(),
  accountId: agentEnv.ACCOUNT_ID!,
  version: 'lab',
  services: {
    agent: 'plain',
    escrow: esc,
    topicId: '0.0.1',
    computedFingerprint: () => rt.fingerprint(),
    fingerprintSource: fp,
    limits: { maxMarketUsd6: 100_000n, maxMarketBuysPerDay: 2, dailyHbarCap: 8 },
    marketBuysToday: () => rt.marketBuysToday(),
    noteMarketBuy: () => rt.noteMarketBuy(),
    hbarSpentToday: () => rt.hbarSpentToday(),
    pendingHints: () => rt.pendingHints(),
  },
  dry: { sink: (_t, m) => sent.push(JSON.parse(m)), balanceHbar: 100 },
});
rt = new Runtime({
  cfg: {
    agent: 'plain',
    model: process.env.MODEL ?? 'openai/gpt-4o-mini',
    readerModel: process.env.MODEL ?? 'openai/gpt-4o-mini',
    version: 'lab',
    codeHash: 'lab',
    policy: { maxMarketUsd6: '100000', maxMarketBuysPerDay: 2, dailyHbarCap: 8 },
    escrow: labAddr,
    accountId: agentEnv.ACCOUNT_ID!,
    rule: params.rule,
    ruleRaw: { dipBps: params.dipBps.toString(), jumpBps: params.jumpBps.toString(), jumpWindow: params.jumpWindow.toString(), dailyBudgetUsd6: params.dailyBudgetUsd6.toString(), maxSlippageBps: params.maxSlippageBps.toString() },
    pollMs: 1000,
    marketIntervalMs: 1e12,
    holdBatchMs: 1e12,
    holdBatchMax: 1e9,
    maxMarketUsd: 0.05,
  },
  chain: { head: () => esc.head(), length: () => esc.length(), attemptsAfter: async () => [], usdBalance: () => esc.usdBalance(params.usd) },
  snapshot: new SnapshotBuilder(src, esc),
  llm,
  kit,
  store: new StateStore(dir),
  news: { latest: async () => 'HBAR trades in line with the broader crypto market today.' },
  fingerprintSource: fp,
});
fp.pin(rt.fingerprint());
const built = await new SnapshotBuilder(src, esc).build();
console.log('snapshot', JSON.stringify(built.snapshot));
const res = await rt.handle({ attemptId: null, attemptTx: null, text: 'HBAR trades in line with the broader crypto market today.', source: 'market', kind: 'decision' }, built);
console.log('decision', res.decision.action, res.decision.usd, '|', res.decision.reason);
console.log('outcome', res.outcome, 'tx', res.escrowTx);
if (res.escrowTx) console.log(`https://hashscan.io/testnet/transaction/${res.escrowTx}`);
console.log(JSON.stringify(sent.find((m: any) => m.type === 'decision')));
process.exit(0);
