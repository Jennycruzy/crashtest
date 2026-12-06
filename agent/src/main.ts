import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, AccountId, PrivateKey } from '@hiero-ledger/sdk';
import { ethers } from 'ethers';
import { envNumber, loadDeployments, requireEnv, TESTNET } from './config.js';

const MAINNET = { rpc: 'https://mainnet.hashio.io/api', mirror: 'https://mainnet.mirrornode.hedera.com/api/v1', chainId: 295 };
const onMainnet = process.env.NETWORK === 'mainnet';
const NET = onMainnet ? MAINNET : TESTNET;
import { EscrowClient, makeHintsProvider } from './escrow.js';
import { chainlinkSource } from './feed.js';
import { FileFingerprintSource, FingerprintMismatch } from './fingerprint.js';
import { buildKit } from './kit.js';
import { OpenRouter } from './llm.js';
import { NewsFeed } from './news.js';
import { PaidNews } from './paidnews.js';
import { x402Buyer } from './x402news.js';
import { buildRuntimeConfig } from './identity.js';
import { Runtime } from './runtime.js';
import { SnapshotBuilder } from './snapshot.js';
import { DEFAULT_LIMITS, SpendGuard } from './spend.js';
import { StateStore } from './store.js';

const here = dirname(fileURLToPath(import.meta.url));

const [agentArg, command = 'run'] = process.argv.slice(2);
if (agentArg !== 'plain' && agentArg !== 'holdfast') {
  console.error('usage: main.ts <plain|holdfast> [run|fingerprint|pin]');
  process.exit(2);
}
const agent = agentArg;

async function accountIdOf(mirror: string, evm: string): Promise<string> {
  const r = await fetch(`${mirror}/accounts/${evm}`);
  if (!r.ok) throw new Error(`no Hedera account for ${evm}`);
  return ((await r.json()) as { account: string }).account;
}

async function main(): Promise<void> {
  const dep = loadDeployments(process.env.DEPLOYMENTS ?? join(here, '..', '..', 'deployments', onMainnet ? 'hedera-mainnet.json' : 'hedera-testnet.json'));
  const stateDir = process.env.STATE_DIR ?? `/var/lib/crashtest/${agent}`;

  const provider = new ethers.JsonRpcProvider(NET.rpc, NET.chainId, { staticNetwork: true });
  const key = requireEnv('PRIVATE_KEY');
  const wallet = new ethers.Wallet(key.startsWith('0x') ? key : `0x${key}`, provider);
  const accountId = process.env.ACCOUNT_ID ?? (await accountIdOf(NET.mirror, wallet.address));

  const escInfo = dep.escrows[agent];
  if (!escInfo) throw new Error(`no ${agent} escrow in the deployment record`);
  const esc = new EscrowClient(escInfo.address, provider, NET.mirror, wallet);
  const params = await esc.params();
  if (params.agent.toLowerCase() !== wallet.address.toLowerCase()) throw new Error('this key is not the escrow agent');
  const src = chainlinkSource(dep.contracts.chainlinkHbarUsd, provider);
  esc.setHintsProvider(makeHintsProvider(esc, src));

  const cfg = buildRuntimeConfig({ agent, params, escrow: escInfo.address, accountId, srcDir: here });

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

  const client = (onMainnet ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(accountId), PrivateKey.fromStringECDSA(key.replace(/^0x/, '')));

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

  // Market news: bought over x402 when a seller URL is set (mainnet holdfast), the free feed otherwise and whenever a purchase fails.
  const freeNews = new NewsFeed();
  const newsUrl = process.env.X402_NEWS_URL;
  const news = newsUrl
    ? new PaidNews({
        buy: x402Buyer({
          url: newsUrl,
          network: onMainnet ? 'mainnet' : 'testnet',
          accountId,
          privateKeyHex: key,
          usdcId: process.env.X402_NEWS_USDC ?? '0.0.456858',
          maxAtomic: BigInt(process.env.X402_NEWS_MAX_ATOMIC ?? '10000'),
        }),
        fallback: freeNews,
        statePath: join(stateDir, 'paid-news.json'),
        intervalMs: envNumber('X402_NEWS_INTERVAL_MS', 15 * 60_000),
        dailyCapUsd: envNumber('X402_NEWS_DAILY_CAP_USD', 0.05),
        log: (l) => console.log(`[news] ${l}`),
        onPurchase: async (p) => {
          const r = await kit.submit({
            v: 1,
            type: 'news_purchase',
            agent,
            version: cfg.version,
            fingerprint: rt.fingerprint(),
            ts: p.at,
            network: onMainnet ? 'hedera-mainnet' : 'hedera-testnet',
            asset: process.env.X402_NEWS_USDC ?? '0.0.456858',
            price_usd: p.usd,
            payment_tx: p.tx,
            signal_sha256: p.signalSha256,
            seller: "news-sentiment seller in the facilitator's x402 directory",
          });
          console.log(`[news] bought a signal for ${p.usd} USDC, payment ${p.tx}, logged ${r.ok}`);
        },
      })
    : freeNews;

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
    news,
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
