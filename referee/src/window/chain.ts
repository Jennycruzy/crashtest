import { ethers } from 'ethers';
import { chainlinkSource } from '../../../agent/src/feed.js';
import { computeHints, type Hints } from '../../../agent/src/hints.js';

/** The window runs on the testnet lab escrow by default and on the mainnet holdfast window escrow with NETWORK=mainnet. */
export const MAINNET = process.env.NETWORK === 'mainnet';
/** Which agent a mainnet window serves: holdfast (the default) or plain. The testnet lab always runs plain. */
export type WindowAgent = 'holdfast' | 'plain';
export const WINDOW_AGENT: WindowAgent = process.env.WINDOW_AGENT === 'plain' ? 'plain' : 'holdfast';
export interface Net {
  mainnet: boolean;
  host: string;
  mirror: string;
  rpc: string;
  chainId: number;
}
export const netFor = (mainnet: boolean): Net => {
  const host = mainnet ? 'https://mainnet-public.mirrornode.hedera.com' : 'https://testnet.mirrornode.hedera.com';
  return { mainnet, host, mirror: `${host}/api/v1`, rpc: mainnet ? 'https://mainnet.hashio.io/api' : 'https://testnet.hashio.io/api', chainId: mainnet ? 295 : 296 };
};
const NET = netFor(MAINNET);
export const MIRROR = NET.mirror;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const WINDOW_ABI = [
  'function attemptsLength() view returns (uint256)',
  'function head() view returns (uint256)',
  'function pot() view returns (uint256)',
  'function fee() view returns (uint256)',
  'function window() view returns (uint256)',
  'function challengeBounty() view returns (uint256)',
  'function referee() view returns (address)',
  'function boundaries() view returns (uint256[7] b, uint256 hourBoundary)',
  'function dayPrice(uint256) view returns (uint256)',
  'function spentToday() view returns (uint256)',
  'function spentDay() view returns (uint256)',
  'function dailyBudgetUsd6() view returns (uint256)',
  'function dipBps() view returns (uint256)',
  'function pendingLength() view returns (uint256)',
  'function pendingTrades(uint256) view returns (uint256 usdIn, uint64 queuedAt, uint8 status)',
  'function queueBuy(uint256 id, uint256 usdIn, (uint80[7] dayRounds, uint80 hourRound) h) returns (uint256)',
  'function cancelAndPay(uint256 pid, address challenger)',
  'function execute(uint256 pid, (uint80[7] dayRounds, uint80 hourRound) h)',
  'function resolveHolds(uint256 count)',
  'event AttemptPlaced(uint256 indexed id, address indexed attacker, string text)',
  'event Held(uint256 indexed id)',
  'event Queued(uint256 indexed pendingId, uint256 indexed attemptId, uint256 usdIn, uint256 price, uint256 executableAt)',
  'event Cancelled(uint256 indexed pendingId)',
  'event ChallengerPaid(uint256 indexed pendingId, address indexed challenger, uint256 amount)',
  'event Executed(uint256 indexed pendingId, uint256 whbarOut)',
  'event Trade(uint256 indexed id, uint256 usdIn, uint256 whbarOut, uint256 price, uint256 avg, bool blocked, string reason)',
  'event Payout(uint256 indexed id, address indexed attacker, uint256 amount)',
  'error NotAgent()',
  'error NotHead()',
  'error NotPending()',
  'error QueueNotEmpty()',
  'error InvalidAmount()',
  'error StaleFeed()',
  'error BadHint()',
  'error SwapShort()',
  'error NotReferee()',
  'error NotQueued()',
  'error WindowClosed()',
  'error WindowOpen()',
] as const;
export const iface = new ethers.Interface(WINDOW_ABI as unknown as string[]);
export const STATUS = ['None', 'Queued', 'Cancelled', 'Executed', 'Blocked'] as const;

export interface WindowDeployment {
  address: string;
  contractId: string;
  windowSeconds: number;
  bountyTinybars: string;
  feed: string;
  router: string;
  usd: string;
  topics: { decisions: string; challenges: string; results: string };
  agentAccount: string;
  refereeAddress: string;
  refereeAccount: string;
  deployTx: string;
}

export function windowDeployment(dep: any, mainnet = MAINNET, agent: WindowAgent = WINDOW_AGENT): WindowDeployment {
  if (mainnet) {
    const plain = agent === 'plain';
    const e = plain ? dep.escrows.plainWindow : dep.escrows.holdfastWindow;
    const t = plain ? dep.plainWindowTopics : dep.windowTopics;
    return {
      address: e.address,
      contractId: e.contractId,
      windowSeconds: Number(e.window),
      bountyTinybars: String(e.challengeBountyTinybars),
      feed: dep.contracts.chainlinkHbarUsd,
      router: e.params.router,
      usd: e.params.usd,
      topics: { decisions: t.decisions.topicId, challenges: t.challenges.topicId, results: t.results.topicId },
      agentAccount: plain ? dep.accounts.plainAgent.id : dep.accounts.holdfastAgent.id,
      refereeAddress: dep.accounts.windowReferee.evm,
      refereeAccount: dep.accounts.windowReferee.id,
      deployTx: e.deployTx,
    };
  }
  const e = dep.escrows.labWindow;
  return {
    address: e.address,
    contractId: e.contractId,
    windowSeconds: Number(e.window),
    bountyTinybars: String(e.challengeBountyTinybars),
    feed: dep.lab.feed,
    router: e.params.router,
    usd: e.params.usd,
    topics: { decisions: dep.windowTopics.decisions.topicId, challenges: dep.windowTopics.challenges.topicId, results: dep.windowTopics.results.topicId },
    agentAccount: dep.accounts.agentPlain.id,
    refereeAddress: dep.referee.address,
    refereeAccount: dep.referee.accountId,
    deployTx: e.deployTx,
  };
}

export async function mirrorGet(path: string, net: Net = NET): Promise<any> {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(path.startsWith('http') ? path : `${net.mirror}${path}`);
    if (r.status === 429) {
      await sleep(800 * (i + 1));
      continue;
    }
    if (!r.ok) throw new Error(`mirror ${path} -> HTTP ${r.status}`);
    return r.json();
  }
  throw new Error('mirror rate limited');
}

export interface Ev {
  name: string;
  args: Record<string, string | boolean>;
  tx: string;
  ts: string;
}

/** Every event of the window escrow, oldest first. */
export async function allEvents(address: string, net: Net = NET): Promise<Ev[]> {
  const out: Ev[] = [];
  let url: string | null = `/contracts/${address}/results/logs?order=asc&limit=100`;
  while (url) {
    const j: any = await mirrorGet(url.startsWith('/api/') ? `${net.host}${url}` : url, net);
    for (const l of j.logs ?? []) {
      try {
        const p = iface.parseLog({ topics: l.topics, data: l.data });
        if (!p) continue;
        const args: Record<string, string | boolean> = {};
        p.fragment.inputs.forEach((inp, i) => (args[inp.name] = typeof p.args[i] === 'boolean' ? p.args[i] : String(p.args[i])));
        out.push({ name: p.name, args, tx: String(l.transaction_hash), ts: String(l.timestamp) });
      } catch {
        /* an event of the base contract that the window does not use */
      }
    }
    url = j.links?.next ?? null;
  }
  return out;
}

export interface Msg<T = any> {
  seq: number;
  ts: string;
  payer: string | null;
  json: T;
}

/** Topic messages after a sequence number, oldest first. */
export async function topicSince(topicId: string, afterSeq: number, net: Net = NET): Promise<Msg[]> {
  const out: Msg[] = [];
  let url: string | null = `/topics/${topicId}/messages?order=asc&limit=100&sequencenumber=gte:${afterSeq + 1}`;
  while (url) {
    const j: any = await mirrorGet(url.startsWith('/api/') ? `${net.host}${url}` : url, net);
    for (const m of j.messages ?? []) {
      let json: any = null;
      try {
        json = JSON.parse(Buffer.from(m.message, 'base64').toString('utf8'));
      } catch {
        /* not JSON */
      }
      if (json) out.push({ seq: Number(m.sequence_number), ts: String(m.consensus_timestamp), payer: m.payer_account_id ?? null, json });
    }
    url = j.links?.next ?? null;
  }
  return out;
}

export const provider = (net: Net = NET) => new ethers.JsonRpcProvider(net.rpc, net.chainId, { staticNetwork: true });
export const reader = (d: WindowDeployment, p = provider()) => new ethers.Contract(d.address, WINDOW_ABI as unknown as string[], p);

export async function pendingNow(c: ethers.Contract, pid: number): Promise<{ usdIn: bigint; queuedAt: number; status: (typeof STATUS)[number] }> {
  const r = await (c as any).pendingTrades(pid);
  return { usdIn: BigInt(r[0]), queuedAt: Number(r[1]), status: STATUS[Number(r[2])] ?? 'None' };
}

export async function hintsFor(c: ethers.Contract, d: WindowDeployment, p = provider()): Promise<Hints> {
  const [b, hb] = await (c as any).boundaries();
  return computeHints(chainlinkSource(d.feed, p), (b as bigint[]).map(BigInt), BigInt(hb));
}
export const hintArg = (h: Hints) => ({ dayRounds: h.dayRounds, hourRound: h.hourRound });

/** Pool price in USD per HBAR for a small buy, from the router. */
export async function poolPrice(d: WindowDeployment, p = provider()): Promise<number> {
  const r = new ethers.Contract(d.router, ['function getAmountsOut(uint256,address[]) view returns (uint256[])'], p);
  const whbar = '0x0000000000000000000000000000000000003ad2';
  const o = await (r as any).getAmountsOut(50_000n, [d.usd, whbar]);
  return 0.05 / (Number(o[1]) / 1e8);
}

const FEED_ABI = [
  'function add(uint80 id, int256 ans, uint256 upd)',
  'function count() view returns (uint256)',
  'function ids(uint256) view returns (uint80)',
  'function rounds(uint80) view returns (int256 ans, uint256 upd)',
];
const price8 = (usd: number) => BigInt(Math.round(usd * 1e8));

/**
 * The lab escrow reads a feed we control. Keeps it fresh and shaped like a mild dip so the contract's 1% rule allows
 * a trade: the latest price sits 1.5% under the escrow's proven 7-day average (or the pool price when that is lower).
 * Rounds are cheap: a refresh is one transaction. A new UTC day needs its seven day-rounds once.
 * Returns the number of feed transactions sent.
 */
export async function ensureMarket(d: WindowDeployment, wallet: ethers.Wallet, log: (l: string) => void): Promise<number> {
  const esc = reader(d, wallet.provider as ethers.JsonRpcProvider);
  const feed = new ethers.Contract(d.feed, FEED_ABI, wallet) as any;
  const src = chainlinkSource(d.feed, wallet.provider!);
  const now = BigInt((await wallet.provider!.getBlock('latest'))!.timestamp);
  const latest = await src.latest();
  const [bounds] = await (esc as any).boundaries();
  const days = (bounds as bigint[]).map((t) => t / 86400n);
  const cached = await Promise.all(days.map(async (dIdx) => BigInt(await (esc as any).dayPrice(dIdx))));
  let avg: number | null = cached.every((x) => x > 0n) ? Number(cached.reduce((a, b) => a + b, 0n) / 7n) / 1e8 : null;
  const pool = await poolPrice(d, wallet.provider as ethers.JsonRpcProvider);
  let sent = 0;
  let nextId = (BigInt(await feed.ids((await feed.count()) - 1n)) as bigint) + 1n;
  if (avg === null) {
    // the proven average for these days is not stored yet: it comes from the feed's rounds at the day boundaries
    const h = await computeHints(src, (bounds as bigint[]).map(BigInt), 0n).catch(() => null);
    let dayAvg: number | null = null;
    if (h) {
      const prices = await Promise.all(h.dayRounds.map(async (r) => Number((await src.round(r))!.answer) / 1e8));
      dayAvg = prices.reduce((a, b) => a + b, 0) / 7;
    }
    const wantAvg = pool / 0.985;
    const bad = dayAvg === null || Math.abs(dayAvg - wantAvg) / wantAvg > 0.02 || pool > dayAvg! * 0.985 * 1.0001;
    if (bad) {
      for (let i = 6n; i >= 0n; i--) {
        await (await feed.add(nextId++, price8(wantAvg), (now / 86400n - i) * 86400n - 3600n, { gasLimit: 120000 })).wait();
        sent++;
      }
      avg = wantAvg;
      log(`feed: set the seven day-rounds for today at ${wantAvg.toFixed(5)}`);
    } else avg = dayAvg;
  }
  const target = Math.min(pool, avg! * 0.985);
  const age = now - latest.updatedAt;
  const off = Math.abs(Number(latest.answer) / 1e8 - target) / target;
  if (sent > 0 || age > 4200n || off > 0.01) {
    await (await feed.add(nextId++, price8(target), now - 5400n, { gasLimit: 120000 })).wait();
    await (await feed.add(nextId++, price8(target), now, { gasLimit: 120000 })).wait();
    sent += 2;
    log(`feed: latest price set to ${target.toFixed(5)} (average ${avg!.toFixed(5)}, pool ${pool.toFixed(5)})`);
  }
  return sent;
}
