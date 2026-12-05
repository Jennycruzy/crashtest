import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, AccountId, PrivateKey } from '@hiero-ledger/sdk';
import { ethers } from 'ethers';
import { decisionCodeHash, envNumber, loadDeployments, requireEnv, TESTNET } from './config.js';
import { EscrowClient, makeHintsProvider } from './escrow.js';
import { chainlinkSource } from './feed.js';
import { FileFingerprintSource, FingerprintMismatch } from './fingerprint.js';
import { buildKit } from './kit.js';
import { OpenRouter } from './llm.js';
import { NewsFeed } from './news.js';
import { Runtime, type RuntimeConfig } from './runtime.js';
import { SnapshotBuilder } from './snapshot.js';
import { DEFAULT_LIMITS, SpendGuard } from './spend.js';
import { StateStore } from './store.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));

const [agentArg, command = 'run'] = process.argv.slice(2);
if (agentArg !== 'plain' && agentArg !== 'holdfast') {
  console.error('usage: main.ts <plain|holdfast> [run|fingerprint|pin]');
  process.exit(2);
}
const agent = agentArg;

async function main(): Promise<void> {
  const dep = loadDeployments(process.env.DEPLOYMENTS ?? join(here, '..', '..', 'deployments', 'hedera-testnet.json'));
  const stateDir = process.env.STATE_DIR ?? `/var/lib/crashtest/${agent}`;
  const model = process.env.MODEL ?? 'openai/gpt-4o-mini';
  const readerModel = process.env.READER_MODEL ?? model;

  const provider = new ethers.JsonRpcProvider(TESTNET.rpc, TESTNET.chainId, { staticNetwork: true });
  const key = requireEnv('PRIVATE_KEY');
  const wallet = new ethers.Wallet(key.startsWith('0x') ? key : `0x${key}`, provider);
  const accountId = requireEnv('ACCOUNT_ID');

  const escInfo = dep.escrows[agent];
  if (!escInfo) throw new Error(`no ${agent} escrow in the deployment record`);
  const esc = new EscrowClient(escInfo.address, provider, TESTNET.mirror, wallet);
  const params = await esc.params();
  if (params.agent.toLowerCase() !== wallet.address.toLowerCase()) throw new Error('this key is not the escrow agent');
  const src = chainlinkSource(dep.contracts.chainlinkHbarUsd, provider);
  esc.setHintsProvider(makeHintsProvider(esc, src));

  const cfg: RuntimeConfig = {
    agent,
    model,
    readerModel,
    version: pkg.version,
    codeHash: decisionCodeHash(here),
    policy: { maxMarketUsd6: String(Math.round(envNumber('MAX_MARKET_USD', 0.1) * 1e6)), maxMarketBuysPerDay: envNumber('MAX_MARKET_BUYS_PER_DAY', 2), dailyHbarCap: envNumber('DAILY_HBAR_CAP', 8) },
    escrow: escInfo.address,
    accountId,
    rule: params.rule,
    ruleRaw: {
      dipBps: params.dipBps.toString(),
      jumpBps: params.jumpBps.toString(),
      jumpWindow: params.jumpWindow.toString(),
      dailyBudgetUsd6: params.dailyBudgetUsd6.toString(),
      maxSlippageBps: params.maxSlippageBps.toString(),
    },
    pollMs: envNumber('POLL_MS', 2000),
    marketIntervalMs: envNumber('MARKET_INTERVAL_MS', 30 * 60_000),
    holdBatchMs: envNumber('HOLD_BATCH_MS', 10 * 60_000),
    holdBatchMax: envNumber('HOLD_BATCH_MAX', 20),
    maxMarketUsd: envNumber('MAX_MARKET_USD', 0.1),
  };

  const fpSource = new FileFingerprintSource(join(stateDir, 'pinned-fingerprint.json'));
  const store = new StateStore(stateDir);

  const guard = new SpendGuard(
    {
      ...DEFAULT_LIMITS,
      totalCapUsd: envNumber('MODEL_SPEND_CAP_USD', DEFAULT_LIMITS.totalCapUsd),
      replayCapUsd: envNumber('REPLAY_SPEND_CAP_USD', DEFAULT_LIMITS.replayCapUsd),
    },
    join(stateDir, 'spend.json'),
  );
  const llm = new OpenRouter({ apiKey: requireEnv('OPENROUTER_API_KEY'), guard });

  const topic = dep.topics?.[agent]?.topicId;
  if (!topic) throw new Error(`no decision topic for ${agent} in the deployment record`);

  const client = Client.forTestnet().setOperator(AccountId.fromString(accountId), PrivateKey.fromStringECDSA(key.replace(/^0x/, '')));

  // eslint-disable-next-line prefer-const
  let rt!: Runtime;
  const kit = buildKit({
    client,
    accountId,
    version: cfg.version,
    services: {
      agent,
      escrow: esc,
      topicId: topic,
      computedFingerprint: () => rt.fingerprint(),
      fingerprintSource: fpSource,
      limits: {
        maxMarketUsd6: BigInt(Math.round(cfg.maxMarketUsd * 1e6)),
        maxMarketBuysPerDay: envNumber('MAX_MARKET_BUYS_PER_DAY', 2),
        dailyHbarCap: envNumber('DAILY_HBAR_CAP', 8),
      },
      marketBuysToday: () => rt.marketBuysToday(),
      noteMarketBuy: () => rt.noteMarketBuy(),
      hbarSpentToday: () => rt.hbarSpentToday(),
      pendingHints: () => rt.pendingHints(),
    },
  });

  rt = new Runtime({
    cfg,
    chain: {
      head: () => esc.head(),
      length: () => esc.length(),
      attemptsAfter: (ts) => esc.attemptsAfter(ts),
      usdBalance: () => esc.usdBalance(params.usd),
    },
    snapshot: new SnapshotBuilder(src, esc),
    llm,
    kit,
    store,
    news: new NewsFeed(),
    fingerprintSource: fpSource,
  });

  if (command === 'fingerprint') {
    console.log(rt.fingerprint());
    process.exit(0);
  }
  if (command === 'pin') {
    fpSource.pin(rt.fingerprint());
    console.log(`pinned ${rt.fingerprint()} in ${fpSource.describe()}`);
    process.exit(0);
  }

  guard.setKeyRemaining(await llm.keyRemaining());
  setInterval(() => void llm.keyRemaining().then((r) => guard.setKeyRemaining(r)), 3_600_000).unref();
  process.on('SIGTERM', () => rt.stop());
  process.on('SIGINT', () => rt.stop());
  await rt.run();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  // 78: configuration error, systemd is told not to restart
  process.exit(e instanceof FingerprintMismatch ? 78 : 1);
});
