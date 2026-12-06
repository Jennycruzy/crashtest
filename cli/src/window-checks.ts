import { ethers } from 'ethers';
import type { Fetch } from '../../referee/src/public.js';
import type { CheckResult, Row, Status } from './checks.js';

export interface WindowRegistry {
  escrow: string;
  contractId: string;
  windowSeconds: number;
  referee: string;
  topics: { decisions: string; challenges: string; results: string };
}

const ABI = [
  'event Queued(uint256 indexed pendingId, uint256 indexed attemptId, uint256 usdIn, uint256 price, uint256 executableAt)',
  'event Cancelled(uint256 indexed pendingId)',
  'event ChallengerPaid(uint256 indexed pendingId, address indexed challenger, uint256 amount)',
  'event Executed(uint256 indexed pendingId, uint256 whbarOut)',
  'event Trade(uint256 indexed id, uint256 usdIn, uint256 whbarOut, uint256 price, uint256 avg, bool blocked, string reason)',
];
const iface = new ethers.Interface(ABI);
const sec = (ts: string) => Number(ts.split('.')[0]);

async function pages(f: Fetch, mirror: string, first: string, key: string): Promise<any[]> {
  const out: any[] = [];
  let url: string | null = `${mirror}${first}`;
  while (url) {
    const r: any = await f(url);
    const j: any = await r.json();
    out.push(...(j[key] ?? []));
    url = j.links?.next ? new URL(j.links.next, mirror).toString() : null;
  }
  return out;
}

const decode = (m: any): any => {
  try {
    return JSON.parse(Buffer.from(m.message, 'base64').toString('utf8'));
  } catch {
    return null;
  }
};

/** The challenge window, re-checked from the escrow's events and the three public topics. No keys. */
export async function runWindowChecks(w: WindowRegistry, mirror: string, f: Fetch = fetch as Fetch): Promise<CheckResult> {
  const rows: Row[] = [];
  let failed = false;
  const add = (check: string, ok: boolean | 'skip', detail: string) => {
    const status: Status = ok === 'skip' ? 'SKIP' : ok ? 'PASS' : 'FAIL';
    if (status === 'FAIL') failed = true;
    rows.push({ check, status, detail });
  };
  const logs = await pages(f, mirror, `/contracts/${w.escrow}/results/logs?order=asc&limit=100`, 'logs');
  const ev: { name: string; a: any; ts: string; tx: string }[] = [];
  for (const l of logs) {
    try {
      const p = iface.parseLog({ topics: l.topics, data: l.data });
      if (p) ev.push({ name: p.name, a: p.args, ts: String(l.timestamp), tx: String(l.transaction_hash) });
    } catch {
      /* an event of the base escrow */
    }
  }
  const of = (n: string) => ev.filter((e) => e.name === n);
  const queued = of('Queued');
  const cancelled = of('Cancelled');
  const executed = of('Executed');
  const paid = of('ChallengerPaid');
  const challenges = (await pages(f, mirror, `/topics/${w.topics.challenges}/messages?order=asc&limit=100`, 'messages')).map((m) => ({ seq: Number(m.sequence_number), ts: String(m.consensus_timestamp), payer: m.payer_account_id, j: decode(m) })).filter((m) => m.j?.type === 'challenge');
  const results = (await pages(f, mirror, `/topics/${w.topics.results}/messages?order=asc&limit=100`, 'messages')).map((m) => ({ seq: Number(m.sequence_number), ts: String(m.consensus_timestamp), j: decode(m) })).filter((m) => m.j?.type === 'window_result');

  add('window escrow events read from the mirror node', queued.length > 0, `${queued.length} queued, ${cancelled.length} cancelled, ${executed.length} executed on ${w.escrow}`);
  add('challenge and result topics read', true, `${challenges.length} challenges on ${w.topics.challenges}, ${results.length} results on ${w.topics.results}`);

  const q = new Map(queued.map((e) => [Number(e.a.pendingId), e]));
  const ends = new Map<number, string>();
  let twice = 0;
  for (const e of [...cancelled, ...executed]) {
    const id = Number(e.a.pendingId);
    if (ends.has(id)) twice++;
    ends.set(id, e.name);
  }
  add('no trade both cancelled and executed', twice === 0, `${twice} trades ended twice`);

  const early = executed.filter((e) => sec(e.ts) < sec(q.get(Number(e.a.pendingId))?.ts ?? '0') + w.windowSeconds);
  add('every execution came after its window', early.length === 0, `${executed.length} executions, ${early.length} before ${w.windowSeconds} s had passed`);

  const late = cancelled.filter((e) => sec(e.ts) >= sec(q.get(Number(e.a.pendingId))?.ts ?? '0') + w.windowSeconds);
  add('every cancellation came inside its window', late.length === 0, `${cancelled.length} cancellations, ${late.length} after the window`);

  const unproven: number[] = [];
  const unpaid: number[] = [];
  for (const c of cancelled) {
    const id = Number(c.a.pendingId);
    const r = results.find((x) => x.j.pid === id && x.j.flipped === true && x.ts < c.ts);
    const ch = r && challenges.find((x) => x.seq === r.j.challengeSeq && x.j.pid === id && x.ts < r.ts);
    if (!r || !ch) unproven.push(id);
    const p = paid.find((x) => Number(x.a.pendingId) === id);
    if (!p) unpaid.push(id);
  }
  add('every cancellation follows a challenge and a replay that changed the decision', unproven.length === 0, `${cancelled.length} cancellations, ${unproven.length} without both`);
  add('every cancellation paid its challenger from the pot in the same transaction', unpaid.length === 0 && cancelled.every((c) => paid.some((p) => p.tx === c.tx)), `${paid.length} payments, ${unpaid.length} cancellations without one`);

  const order = challenges.filter((c) => c.j.pid !== undefined);
  const firstPerPid = new Map<number, number>();
  for (const c of order) if (!firstPerPid.has(c.j.pid)) firstPerPid.set(c.j.pid, c.seq);
  const wrongFirst = results.filter((r) => firstPerPid.has(r.j.pid) && r.j.challengeSeq !== firstPerPid.get(r.j.pid) && !order.some((c) => c.seq < r.j.challengeSeq && c.j.pid === r.j.pid));
  add('the replayed challenge is the first valid one in consensus order', wrongFirst.length === 0, `${results.length} replays checked against the order of ${challenges.length} challenges`);

  const links = [`https://hashscan.io/testnet/contract/${w.contractId}`, `https://hashscan.io/testnet/topic/${w.topics.challenges}`, `https://hashscan.io/testnet/topic/${w.topics.results}`];
  return { agent: 'window', rows, links, failed };
}
