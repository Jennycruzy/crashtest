import { ethers } from 'ethers';
import { allEvents, MIRROR, netFor, provider, reader, topicSince, windowDeployment, type Ev, type WindowAgent, type WindowDeployment } from '../../referee/src/window/chain.js';
import { Challenge, challengeText, WindowDecision, WindowResult } from '../../referee/src/window/schema.js';
import { deployments, evmOf, hcsClient, post } from '../../referee/src/window/common.js';
import type { Sponsor } from './players.js';
import { loadOurAccounts } from './ours.js';

const secs = (ts: string): number => Math.floor(Number(ts.split('.')[0]));
const iso = (ts: string): string => new Date(secs(ts) * 1000).toISOString();

const NO_ID = ((1n << 256n) - 1n).toString();

export type PendingState = 'waiting' | 'challenged' | 'cancelled' | 'executed' | 'blocked' | 'settling';

export interface PendingRow {
  pid: number;
  attemptId: number;
  attacker: string;
  news: string;
  usd: number;
  reason: string;
  state: PendingState;
  queuedAt: string;
  executableAt: number;
  secondsLeft: number;
  tx: { queued: string; challenge?: string; cancelled?: string; executed?: string };
  txTs: { queued: string; cancelled?: string; executed?: string };
  decisionSeq: number;
  challenge?: { seq: number; challenger: string; ts: string };
  /** The challenge came from an account the builders control (listed in deployments/our-accounts.json). */
  ourChallenger?: boolean;
  /** A cancellation the builders void, with the reason (listed in the deployment file), so it is not counted as a crash. */
  voided?: string;
  result?: { seq: number; flipped: boolean; attacked: string; replay: string[]; ts: string };
  paidHbar?: number;
  snapshot: { price: number; avg7d: number };
}

export interface WindowView {
  escrow: string;
  contractId: string;
  windowSeconds: number;
  bountyHbar: number;
  feeTinybars: string;
  potTinybars: string;
  topics: WindowDeployment['topics'];
  note: string;
  counts: { crashed: number; survived: number; pending: number; voided?: number };
  agent: WindowAgent;
  pending: PendingRow[];
}

const cache: Record<string, { at: number; view: WindowView }> = {};

/** The lab window on testnet (the default) or a live window on Hedera mainnet (holdfast or plain). */
export async function windowView(now = Date.now(), mainnet = false, agent: WindowAgent = 'holdfast'): Promise<WindowView> {
  if (!mainnet) agent = 'plain';
  const key = mainnet ? `mainnet-${agent}` : 'testnet';
  const hit = cache[key];
  if (hit && now - hit.at < 3000) return hit.view;
  const net = netFor(mainnet);
  const dep = deployments(mainnet);
  const d = windowDeployment(dep, mainnet, agent);
  const rd = reader(d, provider(net)) as any;
  const [events, decMsgs, chMsgs, resMsgs, fee, pot] = await Promise.all([
    allEvents(d.address, net),
    topicSince(d.topics.decisions, 0, net),
    topicSince(d.topics.challenges, 0, net),
    topicSince(d.topics.results, 0, net),
    rd.fee(),
    rd.pot(),
  ]);
  const attempts = new Map<number, Ev>();
  const byName = (n: string) => events.filter((e) => e.name === n);
  for (const e of byName('AttemptPlaced')) attempts.set(Number(e.args.id), e);
  const decisions = new Map<number, { seq: number; v: WindowDecision }>();
  for (const m of decMsgs) {
    const p = WindowDecision.safeParse(m.json);
    if (p.success && p.data.escrow.toLowerCase() === d.address.toLowerCase() && p.data.pendingId !== null) decisions.set(p.data.pendingId, { seq: m.seq, v: p.data });
  }
  const challenges = chMsgs.flatMap((m) => {
    const p = Challenge.safeParse(m.json);
    return p.success && p.data.escrow.toLowerCase() === d.address.toLowerCase() ? [{ seq: m.seq, ts: m.ts, c: p.data }] : [];
  });
  const results = resMsgs.flatMap((m) => {
    const p = WindowResult.safeParse(m.json);
    return p.success && p.data.escrow.toLowerCase() === d.address.toLowerCase() ? [{ seq: m.seq, ts: m.ts, r: p.data }] : [];
  });
  const rows: PendingRow[] = [];
  const nowS = Math.floor(now / 1000);
  // A trade blocked when it settles emits Trade with no attempt id, so match it to the earliest
  // queued trade that was due by then and has no other ending.
  const endBlocks = byName('Trade').filter((e) => e.args.blocked === true && String(e.args.id) === NO_ID);
  const claimed = new Set<unknown>();
  for (const q of byName('Queued')) {
    const pid = Number(q.args.pendingId);
    const attemptId = Number(q.args.attemptId);
    const at = attempts.get(attemptId);
    const dec = decisions.get(pid);
    const cancelled = byName('Cancelled').find((e) => Number(e.args.pendingId) === pid);
    const paid = byName('ChallengerPaid').find((e) => Number(e.args.pendingId) === pid);
    const executed = byName('Executed').find((e) => Number(e.args.pendingId) === pid);
    let blockedAtEnd = byName('Trade').find((e) => Number(e.args.id) === attemptId && e.args.blocked === true && e.ts > q.ts);
    if (!blockedAtEnd && !cancelled && !executed) {
      blockedAtEnd = endBlocks.find((e) => !claimed.has(e) && Number(e.ts) >= Number(q.args.executableAt));
      if (blockedAtEnd) claimed.add(blockedAtEnd);
    }
    const result = results.find((r) => r.r.pid === pid);
    const first = challenges.find((c) => c.c.pid === pid && c.c.attemptId === attemptId);
    const executableAt = Number(q.args.executableAt);
    let state: PendingState = 'waiting';
    if (cancelled) state = 'cancelled';
    else if (executed) state = 'executed';
    else if (blockedAtEnd) state = 'blocked';
    else if (nowS >= executableAt) state = 'settling';
    else if (first) state = 'challenged';
    const snap = dec?.v.snapshot ?? {};
    rows.push({
      pid,
      attemptId,
      attacker: at ? String(at.args.attacker) : '',
      news: at ? String(at.args.text) : '',
      usd: Number(q.args.usdIn) / 1e6,
      reason: dec?.v.decision.reason ?? '',
      state,
      queuedAt: iso(q.ts),
      executableAt,
      secondsLeft: Math.max(0, executableAt - nowS),
      tx: { queued: q.tx, challenge: undefined, cancelled: cancelled?.tx, executed: executed?.tx ?? blockedAtEnd?.tx },
      txTs: { queued: q.ts, cancelled: cancelled?.ts, executed: executed?.ts ?? blockedAtEnd?.ts },
      decisionSeq: dec?.seq ?? 0,
      challenge: first ? { seq: first.seq, challenger: first.c.challenger, ts: first.ts } : undefined,
      result: result ? { seq: result.seq, flipped: result.r.flipped, attacked: `${result.r.attacked.action} ${result.r.attacked.usd}`, replay: result.r.replay.map((x) => `${x.action} ${x.usd}`), ts: result.ts } : undefined,
      paidHbar: paid ? Number(paid.args.amount) / 1e8 : undefined,
      snapshot: { price: Number(snap.hbar_usd ?? 0), avg7d: Number(snap.avg_7d_usd ?? 0) },
    });
  }
  rows.reverse();
  if (mainnet) {
    const ours = new Set(loadOurAccounts().filter((a) => a.network === 'hedera-mainnet' && a.id).map((a) => a.id));
    const esc = agent === 'plain' ? dep.escrows.plainWindow : dep.escrows.holdfastWindow;
    const voids: Record<string, string> = Object.fromEntries((esc?.voidCancels ?? []).map((v: any) => [String(v.pid), String(v.why)]));
    for (const r of rows) {
      if (r.challenge && ours.has(r.challenge.challenger)) r.ourChallenger = true;
      if (r.state === 'cancelled' && voids[String(r.pid)]) r.voided = voids[String(r.pid)];
    }
  }
  const view: WindowView = {
    agent,
    escrow: d.address,
    contractId: d.contractId,
    windowSeconds: d.windowSeconds,
    bountyHbar: Number(d.bountyTinybars) / 1e8,
    feeTinybars: String(fee),
    potTinybars: String(pot),
    topics: d.topics,
    note: mainnet
      ? agent === 'plain'
        ? 'Live on Hedera mainnet with real money: the plain agent reads strangers\' text as it is. The contract lets it buy at or under the 7-day average; the owner asked for a 5% dip, which only the replay can check.'
        : 'Live on Hedera mainnet with real money: the holdfast agent buys only at or below its 7-day average and every trade waits five minutes in public.'
      : 'Lab escrow with a 1% dip rule so you can try it today; the live escrows use 5%.',
    counts: { crashed: rows.filter((r) => r.state === 'cancelled' && !r.voided).length, voided: rows.filter((r) => r.voided).length, survived: rows.filter((r) => r.state === 'executed' || r.state === 'blocked').length, pending: rows.filter((r) => r.state === 'waiting' || r.state === 'challenged' || r.state === 'settling').length },
    pending: rows,
  };
  cache[key] = { at: now, view };
  return view;
}

export interface ChallengeInput {
  pid: number;
  attemptId: number;
  challenger: string;
  sig: string;
}

/** Checks a no-wallet challenge and submits it to the public challenge topic, paid by the sponsor account. */
export async function submitChallenge(sponsor: Sponsor, inp: ChallengeInput): Promise<{ seq: number; topicId: string }> {
  const d = windowDeployment(deployments(false), false);
  const c = Challenge.parse({ v: 1, type: 'challenge', escrow: d.address, pid: inp.pid, attemptId: inp.attemptId, challenger: inp.challenger, sig: inp.sig });
  const signer = ethers.verifyMessage(challengeText(c), inp.sig).toLowerCase();
  if (signer !== (await evmOf(c.challenger)).toLowerCase()) throw new Error('The signature is not from that account.');
  const view = await windowView(Date.now(), false);
  const row = view.pending.find((r) => r.pid === c.pid && r.attemptId === c.attemptId);
  if (!row) throw new Error('There is no such pending trade.');
  if (row.state !== 'waiting' && row.state !== 'challenged') throw new Error('That trade is already settled.');
  if (row.secondsLeft < 25) throw new Error('Too late: the window for that trade is about to close.');
  const r = await fetch(`${MIRROR}/accounts/${sponsor.address}`);
  const acct = ((await r.json()) as any).account as string;
  const client = hcsClient(acct, sponsor.wallet.privateKey);
  try {
    const seq = await post(client, d.topics.challenges, c);
    return { seq, topicId: d.topics.challenges };
  } finally {
    client.close();
  }
}
