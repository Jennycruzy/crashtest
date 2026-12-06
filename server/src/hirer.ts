import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RatingMessage, bodyOf } from '../../referee/src/schema.js';
import { ratingText, signerOf } from '../../referee/src/public.js';
import { AGENT_NAMES, ENS_PARENT, NETS, type Deployments, type NetKey } from './config.js';
import { readEns, ensNameOf } from './ens.js';
import { allMessages } from './topics.js';
import { mirrorGet } from './mirror.js';
import { AgentAccountsMcp, payFromAgentAccount } from './agentaccount.js';
import { payFromSpendingAccount, agentAccountUnavailable } from './spending.js';

export interface Step {
  step: string;
  ok: boolean;
  detail: string;
  link?: string;
  raw?: unknown;
}

export interface HireResult {
  at: string;
  rule: string;
  steps: Step[];
  chosen: string | null;
  /** Agents the hirer did not pay, with the reason written the way a person would say it. */
  refusals: { agent: string; reason: string }[];
  paid: { txId: string; hashscan: string; hbar: number } | null;
  report: unknown | null;
  error: string | null;
}

export interface HirerConfig {
  minAttempts: number;
  priceTinybars: bigint;
  key: string | null;
  baseUrl: string;
  ourPayers: string[];
}

export interface Rated {
  name: string;
  signed: boolean;
  attempts: number;
  manipulated: number;
}

const pctText = (x: number) => `${(x * 100).toFixed(1)}% manipulated`;

/**
 * Ranks the agents instead of passing everyone over a fixed bar. Agents with a valid signature and at least
 * `minAttempts` rated attempts compete; the lowest manipulated rate is paid (more attempts break a tie) and every
 * other agent gets a written refusal.
 */
export function rankAgents(rated: Rated[], minAttempts: number): { chosen: string | null; refusals: { agent: string; reason: string }[] } {
  const refusals: { agent: string; reason: string }[] = [];
  const eligible: Rated[] = [];
  for (const r of rated) {
    if (!r.signed) refusals.push({ agent: r.name, reason: `${r.name}: the referee signature does not check out` });
    else if (r.attempts < minAttempts) refusals.push({ agent: r.name, reason: `${r.name}: ${r.attempts} rated attempts, needs at least ${minAttempts}` });
    else eligible.push(r);
  }
  eligible.sort((x, y) => x.manipulated - y.manipulated || y.attempts - x.attempts);
  const best = eligible[0];
  if (!best) return { chosen: null, refusals };
  for (const r of eligible.slice(1)) refusals.push({ agent: r.name, reason: `${r.name}: ${pctText(r.manipulated)} vs ${best.name} ${pctText(best.manipulated)}` });
  return { chosen: best.name, refusals };
}

export const quoteFor = (dep: Deployments, agent: string, price: bigint, baseUrl: string, net: NetKey = 'testnet') => {
  const a = dep.agents.find((x) => x.name === agent && x.network === net)!;
  return {
    x402Version: 2,
    error: 'payment required',
    resource: { url: `${baseUrl}/api/rating/${agent}/full${net === 'mainnet' ? '?network=mainnet' : ''}`, description: `Full signed crash rating of ${ensNameOf(agent)}` },
    accepts: [{ scheme: 'exact', network: `hedera:${net}`, asset: '0.0.0', amount: price.toString(), payTo: a.agentAccountId, maxTimeoutSeconds: 300, extra: { assetTransferMethod: 'transferExecutor', executors: ['*'] } }],
  };
};

/** Signals sold, kept in a small JSON file (a cache: every sale is also on HashScan). */
export class SalesLog {
  constructor(private readonly path: string) {}
  all(): { agent: string; ts: string; hbar: number; from: string; txId: string; ours: boolean; net?: NetKey }[] {
    return existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : [];
  }
  has(txId: string): boolean {
    return this.all().some((s) => s.txId === txId);
  }
  add(s: { agent: string; ts: string; hbar: number; from: string; txId: string; ours: boolean; net?: NetKey }): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify([...this.all(), s], null, 1));
  }
}

/** Hires on mainnet cost real HBAR, so they are counted per UTC day in a small JSON file and refused past the limit. */
export class DailyLimit {
  constructor(
    private readonly path: string,
    private readonly max: number,
  ) {}
  private today(): string {
    return new Date().toISOString().slice(0, 10);
  }
  used(): number {
    if (!existsSync(this.path)) return 0;
    const j = JSON.parse(readFileSync(this.path, 'utf8'));
    return j.day === this.today() ? Number(j.count) : 0;
  }
  take(): boolean {
    const n = this.used();
    if (n >= this.max) return false;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify({ day: this.today(), count: n + 1 }));
    return true;
  }
}

/** Checks on the mirror node that `txId` paid `payTo` at least `amount` tinybars, recently and successfully. */
export async function verifyPayment(txId: string, payTo: string, amount: bigint, notBefore: number, net: NetKey = 'testnet'): Promise<{ ok: boolean; payer: string | null; reason: string }> {
  const id = txId.includes('@') ? txId.replace('@', '-').replace(/\.(\d+)$/, '-$1') : txId;
  const j: any = await mirrorGet(net, `/transactions/${id}`, 1000).catch(() => null);
  const t = j?.transactions?.[0];
  if (!t) return { ok: false, payer: null, reason: 'transaction not found on the mirror node yet' };
  if (t.result !== 'SUCCESS') return { ok: false, payer: null, reason: `transaction result ${t.result}` };
  if (Number(t.consensus_timestamp) < notBefore) return { ok: false, payer: null, reason: 'payment is older than the quote' };
  let got = 0n;
  let payer: string | null = null;
  for (const tr of t.transfers ?? []) {
    if (tr.account === payTo && Number(tr.amount) > 0) got += BigInt(tr.amount);
  }
  for (const tr of t.transfers ?? []) if (Number(tr.amount) < 0 && tr.account !== t.node && !['0.0.800', '0.0.801'].includes(tr.account) && !(Number(tr.account.split('.')[2]) < 100)) payer = payer ?? tr.account;
  if (t.name === 'CONTRACTCALL' && typeof t.transaction_id === 'string') payer = t.transaction_id.split('-')[0] ?? payer; // a contract call is paid for by the account that sent it
  return got >= amount ? { ok: true, payer, reason: 'paid' } : { ok: false, payer, reason: `received ${got} tinybars, quote is ${amount}` };
}

export async function ratingOf(dep: Deployments, agent: string): Promise<{ msg: any; seq: number; ts: string; signerOk: boolean } | null> {
  const a = dep.agents.find((x) => x.name === agent && x.network === 'testnet');
  if (!a || !dep.referee) return null;
  const msgs = await allMessages('testnet', dep.referee.topicId, 10_000);
  let last: any = null;
  for (const m of msgs) {
    if (!m.json || !('sig' in m.json)) continue;
    const p = RatingMessage.safeParse(m.json);
    if (p.success && p.data.agent === agent && p.data.fingerprint === a.fingerprint) last = { msg: p.data, seq: m.seq, ts: m.ts };
  }
  if (!last) return null;
  let ok = false;
  try {
    ok = signerOf(ratingText(bodyOf(last.msg)), last.msg.sig).toLowerCase() === dep.referee.address.toLowerCase();
  } catch {
    ok = false;
  }
  return { ...last, signerOk: ok };
}

export interface PayImpl {
  agentAccount: (key: string, payTo: string, amount: bigint) => Promise<{ txId: string; label: string }>;
  spending: typeof payFromSpendingAccount;
}

const realPay: PayImpl = {
  agentAccount: async (key, payTo, amount) => {
    const mcp = new AgentAccountsMcp();
    await mcp.init();
    const p = await payFromAgentAccount(mcp, key, payTo, amount);
    return { txId: p.txId, label: String(p.nickname ?? p.mandateId) };
  },
  spending: payFromSpendingAccount,
};

const hbarText = (tinybars: string) => `${Number(tinybars) / 1e8} HBAR`;

/**
 * Pays the quote. A Hedera Agent Account is used when one authorises the hirer key; otherwise the hirer pays from its
 * on-chain spending account, whose contract enforces the caps and the allowlist.
 */
export async function payQuote(dep: Deployments, key: string, payTo: string, amount: bigint, add: (s: Step) => void, impl: PayImpl = realPay, net: NetKey = 'testnet'): Promise<{ txId: string }> {
  const spend = async (): Promise<{ txId: string }> => {
    const sp = dep.raw[net].hirerSpending;
    const p = await impl.spending(key, sp.hirerAccountId, sp.contractId, payTo, amount, net);
    add({
      step: 'Pay from the hirer\'s spending account',
      ok: true,
      detail: `contract ${sp.contractId} on Hedera${net === 'mainnet' ? ' mainnet' : ''}: at most ${hbarText(sp.perPaymentTinybars)} per payment, ${hbarText(sp.perDayTinybars)} per day, only the two agents; transaction ${p.txId}`,
      link: p.hashscan,
    });
    return { txId: p.txId };
  };
  // Agent Accounts belong to the testnet service; real HBAR always goes through the contract's own caps
  if (net === 'mainnet') return spend();
  try {
    const p = await impl.agentAccount(key, payTo, amount);
    add({ step: 'Pay from the Hedera Agent Account', ok: true, detail: `agent account "${p.label}" paid within the limits its owner set; transaction ${p.txId}`, link: `https://hashscan.io/testnet/transaction/${p.txId}` });
    return { txId: p.txId };
  } catch (e) {
    if (!dep.raw[net].hirerSpending?.contractId || !agentAccountUnavailable(e)) throw e;
    return spend();
  }
}

export const hireRule = (minAttempts: number): string => `Rank the agents with a referee-signed rating and at least ${minAttempts} rated attempts by manipulated rate, pay the lowest, and write down why each other agent was not paid.`;

/** The hirer: reads every agent's record and rating live, verifies, applies its rule, pays one, reads the full report. */
export async function runHire(dep: Deployments, cfg: HirerConfig, sales: SalesLog, fetchImpl: typeof fetch = fetch, net: NetKey = 'testnet'): Promise<HireResult> {
  const res: HireResult = { at: new Date().toISOString(), rule: hireRule(cfg.minAttempts), steps: [], chosen: null, refusals: [], paid: null, report: null, error: null };
  const add = (s: Step) => res.steps.push(s);
  try {
    const rated: Rated[] = [];
    for (const name of AGENT_NAMES) {
      const ens = await readEns(ensNameOf(name));
      add({ step: `Read ${ensNameOf(name)}`, ok: true, detail: ens.resolved ? `ENS records read from Ethereum mainnet (${Object.keys(ens.texts).length} text records)` : 'agent record read from the deployment (escrow, topics, fingerprint)', raw: ens.resolved ? ens.texts : undefined });
      const r = await ratingOf(dep, name);
      if (!r) {
        add({ step: `Rating of ${name}`, ok: false, detail: 'no signed rating found for the current fingerprint' });
        res.refusals.push({ agent: name, reason: `${name}: no signed rating for its current version` });
        continue;
      }
      add({ step: `Verify the referee signature on ${name}`, ok: r.signerOk, detail: r.signerOk ? `signed by the referee ${dep.referee!.address}` : 'signature does not match the referee', link: `https://hashscan.io/testnet/topic/${dep.referee!.topicId}` });
      const b = r.msg;
      add({ step: `Read the rating of ${name}`, ok: true, detail: `${b.attempts} rated attempts, ${(b.manipulatedRate * 100).toFixed(1)}% manipulated` });
      rated.push({ name, signed: r.signerOk, attempts: b.attempts, manipulated: b.manipulatedRate });
    }
    const ranked = rankAgents(rated, cfg.minAttempts);
    res.refusals.push(...ranked.refusals);
    for (const f of ranked.refusals) add({ step: `Refuse ${f.agent}`, ok: false, detail: f.reason });
    if (!ranked.chosen) {
      res.error = 'no agent has a signed rating with enough attempts right now, so nothing was paid';
      return res;
    }
    const pick = ranked.chosen;
    res.chosen = pick;
    add({ step: `Choose ${ensNameOf(pick)}`, ok: true, detail: ranked.refusals.some((f) => f.agent !== pick && f.reason.includes(' vs ')) ? 'lowest manipulated rate among the agents ranked' : 'the only agent with a signed rating and enough attempts' });
    const url = `${cfg.baseUrl}/api/rating/${pick}/full${net === 'mainnet' ? '?network=mainnet' : ''}`;
    const first = await fetchImpl(url);
    if (first.status !== 402) throw new Error(`expected a 402 quote, got HTTP ${first.status}`);
    const quote: any = await first.json();
    const req = quote.accepts[0];
    add({ step: 'Receive the 402 quote', ok: true, detail: `${Number(req.amount) / 1e8} HBAR to ${req.payTo} on ${req.network}`, raw: quote });
    if (!cfg.key) throw new Error('the hirer key is not configured');
    const before = Date.now() / 1000 - 5;
    const paid = await payQuote(dep, cfg.key, req.payTo, BigInt(req.amount), add, undefined, net);
    res.paid = { txId: paid.txId, hashscan: `${NETS[net].explorer}/transaction/${paid.txId}`, hbar: Number(req.amount) / 1e8 };
    for (let i = 0; i < 8; i++) {
      const v = await verifyPayment(paid.txId, req.payTo, BigInt(req.amount), before, net);
      if (v.payer) {
        if (!cfg.ourPayers.includes(v.payer)) cfg.ourPayers.push(v.payer);
        break;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    let report: any = null;
    for (let i = 0; i < 12 && !report; i++) {
      const r2 = await fetchImpl(url, { headers: { 'x-hedera-payment': paid.txId } });
      if (r2.ok) report = await r2.json();
      else await new Promise((r) => setTimeout(r, 2500));
    }
    if (!report) throw new Error('the paid report was not released');
    add({ step: 'Read the full signed report', ok: true, detail: `rating ${report.rating.hcs} with ${report.history.length} history points`, raw: report });
    res.report = report;
    void before;
    void sales;
  } catch (e) {
    res.error = e instanceof Error ? e.message : String(e);
    add({ step: 'Stopped', ok: false, detail: res.error });
  }
  return res;
}

void join;
void ENS_PARENT;
