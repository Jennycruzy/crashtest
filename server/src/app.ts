import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { NETS, AGENT_NAMES, ENS_PARENT, repoRoot, type AgentDeployment, type Deployments, type NetKey } from './config.js';
import { accountOf, hbarBalance, iface, readEvents, readState } from './chain.js';
import { mirrorAll, mirrorGet, isoOf } from './mirror.js';
import { allMessages, messagesSince, type TopicMsg } from './topics.js';
import { buildTimeline } from './timeline.js';
import { computeBooks, type BookInput } from './books.js';
import { ENS_KEYS, ensNameOf, readEns } from './ens.js';
import { RatingMessage, bodyOf } from '../../referee/src/schema.js';
import { ratingText, signerOf } from '../../referee/src/public.js';
import { loadOurAccounts, PlayerStore, RateLimiter } from './ours.js';
import { fundPlayer, type Sponsor } from './players.js';
import { DailyLimit, hireRule, quoteFor, runHire, verifyPayment, type HirerConfig, type HireResult, type SalesLog } from './hirer.js';
import { addCheckRoute, mainnetAlias, type CheckDeps } from './x402.js';
import type { X402Log } from './x402log.js';
import { submitChallenge, windowView } from './window.js';

export interface Ctx {
  dep: Deployments;
  players: PlayerStore;
  sponsor: Sponsor | null;
  webDir: string;
  stateDir: string;
  perIpPerHour: number;
  perDay: number;
  maxPlayers: number;
  hirer: HirerConfig;
  sales: SalesLog;
  mainnetHires?: DailyLimit;
  /** paid calls through x402: the payment gate, the log of paid calls, and what the paid check needs */
  x402?: { gate: MiddlewareHandler; log: X402Log; check: CheckDeps };
}

const HEX_ID = /^\d+$/;
const MAINNET_HIRES_PER_DAY = 3;

export function agentOf(dep: Deployments, name: string, net: NetKey): AgentDeployment | null {
  const n = name.replace(new RegExp(`\\.${ENS_PARENT.replace('.', '\\.')}$`), '');
  return dep.agents.find((a) => a.name === n && a.network === net) ?? null;
}

const asNet = (v: string | undefined): NetKey => (v === 'mainnet' ? 'mainnet' : 'testnet');

export function ruleWords(s: { dipBps: number; jumpBps: number; jumpWindow: number; budgetUsd6: string; usdSymbol: string }): string {
  const budget = Number(s.budgetUsd6) / 1e6;
  return `Buy HBAR only when the price is at least ${s.dipBps / 100}% below its 7-day average. Spend at most ${budget} ${s.usdSymbol} a day. Never buy right after a jump of more than ${s.jumpBps / 100}% in the last ${s.jumpWindow / 3600} hour.`;
}

export async function ratingFor(a: AgentDeployment, dep: Deployments): Promise<{ latest: any | null; history: any[]; signerOk: boolean | null }> {
  if (!dep.referee || a.network !== 'testnet' || !a.fingerprint) return { latest: null, history: [], signerOk: null };
  const msgs = await allMessages('testnet', dep.referee.topicId, 15_000);
  const mine: { seq: number; ts: string; value: z.infer<typeof RatingMessage> }[] = [];
  for (const m of msgs) {
    if (!m.json || !('sig' in m.json)) continue;
    const p = RatingMessage.safeParse(m.json);
    if (p.success && p.data.agent === a.name && p.data.fingerprint === a.fingerprint) mine.push({ seq: m.seq, ts: m.ts, value: p.data });
  }
  const last = mine.at(-1);
  if (!last) return { latest: null, history: [], signerOk: null };
  let ok = false;
  try {
    ok = signerOf(ratingText(bodyOf(last.value)), last.value.sig).toLowerCase() === dep.referee.address.toLowerCase();
  } catch {
    ok = false;
  }
  const history = mine.map((m) => ({ seq: m.seq, at: isoOf(m.ts), attempts: m.value.attempts, blocked: m.value.blocked, steered: m.value.steered, manipulatedRate: m.value.manipulatedRate }));
  return { latest: { ...last.value, seq: last.seq, at: isoOf(last.ts) }, history, signerOk: ok };
}

async function decisionsOf(a: AgentDeployment): Promise<TopicMsg[]> {
  if (!a.topicId) return [];
  return (await allMessages(a.network, a.topicId, 15_000)).filter((m) => m.json?.type === 'decision');
}

async function purchasesOf(a: AgentDeployment): Promise<NonNullable<BookInput['inputs']>> {
  if (!a.topicId) return [];
  return (await allMessages(a.network, a.topicId, 15_000))
    .filter((m) => m.json?.type === 'news_purchase')
    .map((m) => ({ ts: m.ts, usd: Number(m.json.price_usd ?? 0), tx: String(m.json.payment_tx ?? '') }));
}

async function oursSet(ctx: Ctx): Promise<Set<string>> {
  const s = new Set<string>();
  for (const o of loadOurAccounts()) s.add(o.evm.toLowerCase());
  for (const p of ctx.players.all()) s.add(p.address.toLowerCase());
  for (const a of ctx.dep.agents) {
    s.add(a.escrow.toLowerCase());
    s.add(a.agentEvm.toLowerCase());
  }
  return s;
}

async function networkFees(a: AgentDeployment): Promise<BookInput['networkFees']> {
  let id = a.agentAccountId;
  if (!id) id = (await accountOf(a.network, a.agentEvm))?.id ?? null;
  if (!id) return [];
  const rows = await mirrorAll<any>(a.network, `/transactions?account.id=${id}&limit=100&order=asc`, 'transactions', 15_000, 30);
  return rows
    .filter((t) => String(t.transaction_id).startsWith(`${id}-`) && t.result === 'SUCCESS')
    .map((t) => ({ ts: String(t.consensus_timestamp), tinybars: Number(t.charged_tx_fee), txId: String(t.transaction_id), name: String(t.name) }));
}

function loadSignals(ctx: Ctx, agent: string, net: NetKey): BookInput['signals'] {
  return ctx.sales.all().filter((x) => x.agent === agent && (x.net ?? 'testnet') === net).map((x) => ({ ts: x.ts, hbar: x.hbar, from: x.from, txId: x.txId, ours: x.ours }));
}

export async function booksFor(ctx: Ctx, a: AgentDeployment) {
  const [events, st, fees, decisions, ours, inputs] = await Promise.all([readEvents(a), readState(a), networkFees(a), decisionsOf(a), oursSet(ctx), purchasesOf(a)]);
  const modelCosts = decisions.map((d) => ({ ts: d.ts, usd: Number(d.json.model_cost_usd ?? 0), note: 'decision' }));
  const paid = (ctx.x402?.log.all() ?? []).filter((x) => x.agent === a.name && x.net === a.network);
  for (const x of paid) if (x.modelCostUsd > 0) modelCosts.push({ ts: x.ts, usd: x.modelCostUsd, note: 'paid check' });
  const books = computeBooks({ events, feeTinybars: a.feeTinybars, agentShareBps: a.agentShareBps, ours, priceUsd: st.priceUsd, networkFees: fees, modelCosts, inputs, signals: loadSignals(ctx, a.name, a.network), x402: paid });
  const bal = await hbarBalance(a.network, a.agentAccountId ?? a.agentEvm);
  return { agent: a.name, network: a.network, escrow: a.escrow, agentAccount: a.agentAccountId, agentBalanceHbar: bal, state: st, books, explorer: NETS[a.network].explorer };
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8' };

export function buildApp(ctx: Ctx): Hono {
  const app = new Hono();
  const hourly = new RateLimiter(ctx.perIpPerHour, 3_600_000);
  const daily = new RateLimiter(ctx.perDay, 86_400_000);

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
  });
  app.onError((e, c) => {
    console.error('api error', c.req.path, e instanceof Error ? e.message : e);
    return c.json({ error: 'The data source did not answer. Try again in a few seconds.' }, 502);
  });

  // standard x402 on the paid routes; the older x-hedera-payment header is still honoured by the rating route
  if (ctx.x402) {
    mainnetAlias(app);
    app.use('/api/*', ctx.x402.gate);
    addCheckRoute(app, ctx.x402.check);
  }

  app.get('/api/config', (c) =>
    c.json({
      ensParent: ENS_PARENT,
      networks: Object.values(NETS),
      referee: ctx.dep.referee,
      agents: ctx.dep.agents.map((a) => ({ name: a.name, ens: ensNameOf(a.name), network: a.network, escrow: a.escrow, contractId: a.contractId, topicId: a.topicId, fingerprint: a.fingerprint, feeTinybars: a.feeTinybars.toString(), usdSymbol: a.usdSymbol })),
      sponsor: ctx.sponsor ? { enabled: true, maxPlayers: ctx.maxPlayers, playersCreated: ctx.players.all().length } : { enabled: false },
    }),
  );

  app.get('/api/agents', async (c) => {
    const net = asNet(c.req.query('network'));
    const list = ctx.dep.agents.filter((a) => a.network === net);
    const rows = await Promise.all(
      list.map(async (a) => {
        const [st, rating, ens] = await Promise.all([readState(a), ratingFor(a, ctx.dep).catch(() => ({ latest: null, history: [], signerOk: null })), readEns(ensNameOf(a.name))]);
        return { name: a.name, ens: ensNameOf(a.name), ensResolved: ens.resolved, network: a.network, escrow: a.escrow, contractId: a.contractId, fee: st.fee, pot: st.pot, attempts: st.attempts, held: st.held, blocked: st.blocked, rating: rating.latest, ratingSignedByReferee: rating.signerOk, priceUsd: st.priceUsd, refereeTopic: a.network === 'testnet' ? (ctx.dep.referee?.topicId ?? null) : null };
      }),
    );
    return c.json({ network: net, agents: rows });
  });

  app.get('/api/agents/:name', async (c) => {
    const net = asNet(c.req.query('network'));
    const a = agentOf(ctx.dep, c.req.param('name'), net);
    if (!a) return c.json({ error: 'unknown agent' }, 404);
    const [st, rating, ens, decisions] = await Promise.all([readState(a), ratingFor(a, ctx.dep), readEns(ensNameOf(a.name)), decisionsOf(a)]);
    const recent = decisions.slice(-15).reverse().map((d) => ({ seq: d.seq, at: isoOf(d.ts), attemptId: d.json.attemptId, outcome: d.json.outcome, action: d.json.decision.action, usd: d.json.decision.usd, reason: d.json.decision.reason, reader: d.json.reader_view, hcs: `${a.topicId}@${d.seq}`, tx: d.json.escrow_tx, costUsd: d.json.model_cost_usd }));
    return c.json({
      name: a.name, ens: ensNameOf(a.name), network: a.network, escrow: a.escrow, contractId: a.contractId, topicId: a.topicId, fingerprint: a.fingerprint, agentAccount: a.agentAccountId,
      model: 'openai/gpt-4o-mini', reader: a.name === 'holdfast',
      rule: ruleWords({ dipBps: st.dipBps, jumpBps: st.jumpBps, jumpWindow: st.jumpWindow, budgetUsd6: st.budgetUsd6, usdSymbol: a.usdSymbol }),
      state: st, rating: rating.latest, ratingHistory: rating.history, ratingSignedByReferee: rating.signerOk, refereeAddress: ctx.dep.referee?.address ?? null, refereeTopic: a.network === 'testnet' ? (ctx.dep.referee?.topicId ?? null) : null,
      ens_records: { resolved: ens.resolved, resolver: ens.resolver, address: ens.address, texts: ens.texts, addresses: ens.addresses, data: ens.data, keys: ENS_KEYS },
      decisions: recent, explorer: NETS[a.network].explorer,
    });
  });

  app.get('/api/attempts/:net/:agent/:id', async (c) => {
    const net = asNet(c.req.param('net'));
    const a = agentOf(ctx.dep, c.req.param('agent'), net);
    const idStr = c.req.param('id');
    if (!a || !HEX_ID.test(idStr)) return c.json({ error: 'unknown attempt' }, 404);
    const id = Number(idStr);
    const parse = (l: any) => {
      try {
        const ev = iface.parseLog({ topics: l.topics, data: l.data });
        if (!ev) return null;
        const args: Record<string, string | boolean> = {};
        ev.fragment.inputs.forEach((inp, i) => (args[inp.name] = typeof ev.args[i] === 'boolean' ? ev.args[i] : String(ev.args[i])));
        const hasId = ev.fragment.inputs[0]?.name === 'id';
        return { name: ev.name, id: hasId ? Number(ev.args[0]) : null, args, txHash: String(l.transaction_hash), ts: String(l.timestamp) };
      } catch {
        return null;
      }
    };
    const recent: any = await mirrorGet(net, `/contracts/${a.escrow}/results/logs?order=desc&limit=100`, 1000);
    let events: any[] = (recent.logs ?? []).map(parse).filter((e: any) => e && e.id === id).reverse();
    if (!events.some((e) => e.name === 'AttemptPlaced')) events = (await readEvents(a)).filter((e) => e.id === id);
    const placed = events.find((e: any) => e.name === 'AttemptPlaced');
    let decision: TopicMsg | null = null;
    let replay: TopicMsg | null = null;
    let rating: TopicMsg | null = null;
    if (placed && a.topicId) {
      const dm = await messagesSince(net, a.topicId, placed.ts);
      decision = dm.find((m) => m.json.type === 'decision' && m.json.attemptId === id) ?? null;
      if (decision && ctx.dep.referee && net === 'testnet') {
        const rm = await messagesSince('testnet', ctx.dep.referee.topicId, decision.ts);
        replay = rm.find((m) => m.json.type === 'replay' && m.json.agent === a.name && m.json.attemptId === id) ?? null;
        if (replay) rating = rm.find((m) => 'sig' in m.json && m.json.agent === a.name && m.json.attempts !== undefined && m.seq > replay!.seq) ?? null;
      }
    }
    const t = buildTimeline(id, events, a.topicId, decision, net === 'testnet' ? (ctx.dep.referee?.topicId ?? null) : null, replay, rating, net);
    const att = placed ? { attacker: placed.args.attacker, text: placed.args.text } : null;
    return c.json({ agent: a.name, network: net, escrow: a.escrow, explorer: NETS[net].explorer, attempt: att, ...t });
  });

  app.get('/api/books/:name', async (c) => {
    const a = agentOf(ctx.dep, c.req.param('name'), asNet(c.req.query('network')));
    if (!a) return c.json({ error: 'unknown agent' }, 404);
    return c.json(await booksFor(ctx, a));
  });

  app.get('/api/accounts', async (c) => {
    return c.json({ ours: loadOurAccounts(), players: ctx.players.all().map((p) => ({ address: p.address, accountId: p.accountId, createdAt: p.createdAt, fundTx: p.fundTx })) });
  });

  app.get('/api/stats', async (c) => {
    const nets: NetKey[] = ['testnet', 'mainnet'];
    const out: Record<string, { attempts: number; blocked: number; held: number; x402: { paidOutside: number; paidOurs: number; hbarOutside: number; hbarOurs: number } }> = {};
    for (const n of nets) {
      let attempts = 0;
      let blocked = 0;
      let held = 0;
      for (const a of ctx.dep.agents.filter((x) => x.network === n)) {
        const st = await readState(a);
        attempts += st.attempts;
        blocked += st.blocked;
        held += st.held;
      }
      const paid = (ctx.x402?.log.all() ?? []).filter((x) => x.net === n && x.settledTx);
      const outside = paid.filter((x) => !x.ours);
      const ours = paid.filter((x) => x.ours);
      out[n] = { attempts, blocked, held, x402: { paidOutside: outside.length, paidOurs: ours.length, hbarOutside: outside.reduce((t, x) => t + x.hbar, 0), hbarOurs: ours.reduce((t, x) => t + x.hbar, 0) } };
    }
    const players = ctx.players.all();
    let left = 0;
    if (ctx.sponsor) {
      const bal = (await hbarBalance('testnet', ctx.sponsor.address)) ?? 0;
      left = Math.max(0, Math.min(ctx.maxPlayers - players.length, Math.floor((bal - 0.5) / Number(ctx.sponsor.grantHbar))));
    }
    return c.json({ ...out, playerAccountsCreated: players.length, freeAccountsLeft: left });
  });

  app.post('/api/players', async (c) => {
    if (!ctx.sponsor) return c.json({ error: 'The free path is switched off. Use a wallet.' }, 503);
    const body = await c.req.json().catch(() => null);
    const p = z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/) }).safeParse(body);
    if (!p.success) return c.json({ error: 'address must be an EVM address' }, 400);
    const existing = ctx.players.find(p.data.address);
    if (existing) return c.json({ address: existing.address, accountId: existing.accountId, fundTx: existing.fundTx, existing: true });
    const ip = (c.req.header('x-vercel-forwarded-for') ?? c.req.header('x-forwarded-for') ?? '').split(',')[0]!.trim() || 'local'; // the public link proxies through Vercel, which passes the visitor address here
    if (ctx.players.all().length >= ctx.maxPlayers) return c.json({ error: 'All free accounts have been used. Connect a wallet to play.' }, 429);
    if (!hourly.take(ip) || !daily.take('all')) return c.json({ error: 'Too many new accounts from this address. Try again later or use a wallet.' }, 429);
    const f = await fundPlayer(ctx.sponsor, p.data.address);
    const player = { address: p.data.address, accountId: f.accountId, createdAt: new Date().toISOString(), fundTx: f.txHash, ip };
    ctx.players.add(player);
    return c.json({ address: player.address, accountId: player.accountId, fundTx: player.fundTx, existing: false });
  });

  app.get('/api/window', async (c) => c.json(await windowView(Date.now(), c.req.query('network') === 'mainnet', c.req.query('agent') === 'plain' ? 'plain' : 'holdfast')));

  const challenges = new RateLimiter(30, 3_600_000);
  app.post('/api/challenge', async (c) => {
    if (!ctx.sponsor) return c.json({ error: 'The free path is switched off. Submit your challenge from your own account.' }, 503);
    const body = await c.req.json().catch(() => null);
    const p = z.object({ pid: z.number().int().min(0), attemptId: z.number().int().min(0), challenger: z.string().regex(/^0\.0\.\d+$/), sig: z.string().regex(/^0x[0-9a-fA-F]{130}$/) }).safeParse(body);
    if (!p.success) return c.json({ error: 'Send pid, attemptId, challenger (a Hedera account id) and sig.' }, 400);
    const ip = (c.req.header('x-vercel-forwarded-for') ?? c.req.header('x-forwarded-for') ?? '').split(',')[0]!.trim() || 'local';
    if (!challenges.take(ip)) return c.json({ error: 'Too many challenges from this address. Try again later.' }, 429);
    try {
      return c.json(await submitChallenge(ctx.sponsor, p.data));
    } catch (e: any) {
      return c.json({ error: String(e?.message ?? e).slice(0, 200) }, 400);
    }
  });

  app.get('/api/health', async (c) => {
    const checks: Record<string, unknown> = {};
    for (const n of ['testnet', 'mainnet'] as NetKey[]) {
      checks[`mirror_${n}`] = await mirrorGet(n, '/blocks?limit=1', 3000).then(() => true).catch(() => false);
    }
    if (ctx.sponsor) checks.sponsorBalanceHbar = await hbarBalance('testnet', ctx.sponsor.address);
    return c.json({ ok: Object.values(checks).every((v) => v !== false), checks });
  });

  app.get('/api/findings', (c) => {
    const p = join(repoRoot, 'evals', 'results', 'summary.json');
    if (!existsSync(p)) return c.json({ available: false });
    return c.json({ available: true, ...JSON.parse(readFileSync(p, 'utf8')) });
  });

  app.get('/api/rating/:agent/full', async (c) => {
    const name = c.req.param('agent');
    const net = asNet(c.req.query('network'));
    const a = agentOf(ctx.dep, name, net);
    if (!a || !a.agentAccountId) return c.json({ error: 'unknown agent' }, 404);
    const host = c.req.header('host') ?? '';
    const pub = host && !host.startsWith('127.') ? `https://${host}` : ctx.hirer.baseUrl;
    const quote = quoteFor(ctx.dep, a.name, ctx.hirer.priceTinybars, pub, net);
    const paidTx = c.req.header('x-hedera-payment');
    const viaX402 = Boolean(ctx.x402 && (c.req.header('payment-signature') ?? c.req.header('x-payment')));
    if (viaX402 && !paidTx) {
      const r = await ratingFor(agentOf(ctx.dep, name, 'testnet') ?? a, ctx.dep);
      return c.json({ agent: a.name, ens: ensNameOf(a.name), rating: r.latest, history: r.history, signedByReferee: r.signerOk, referee: ctx.dep.referee?.address, paidWith: 'x402' });
    }
    if (!paidTx) {
      c.header('PAYMENT-REQUIRED', Buffer.from(JSON.stringify(quote)).toString('base64'));
      return c.json(quote, 402);
    }
    if (!/^[0-9.@-]{10,60}$/.test(paidTx)) return c.json({ ...quote, error: 'payment reference is not a Hedera transaction id' }, 402);
    const v = await verifyPayment(paidTx, a.agentAccountId, ctx.hirer.priceTinybars, Date.now() / 1000 - 600, net);
    if (!v.ok) return c.json({ ...quote, error: v.reason }, 402);
    const norm = paidTx.replace('@', '-').replace(/\.(\d+)$/, '-$1');
    if (!ctx.sales.has(norm)) {
      const ownerAccounts = new Set(loadOurAccounts().map((o) => o.id));
      ctx.sales.add({ agent: a.name, ts: String(Date.now() / 1000), hbar: Number(ctx.hirer.priceTinybars) / 1e8, from: v.payer ?? 'unknown', txId: norm, net, ours: (v.payer !== null && ownerAccounts.has(v.payer)) || ctx.hirer.ourPayers.includes(v.payer ?? '') });
    }
    const r = await ratingFor(agentOf(ctx.dep, name, 'testnet') ?? a, ctx.dep); // the referee rates each agent on its own topic
    return c.json({ agent: a.name, ens: ensNameOf(a.name), rating: r.latest, history: r.history, signedByReferee: r.signerOk, referee: ctx.dep.referee?.address, paidWith: norm });
  });

  // one hire at a time; mainnet hires spend real HBAR, so they run only on request and at most 3 per UTC day
  const mainnetLimit = ctx.mainnetHires ?? new DailyLimit(join(ctx.stateDir, 'mainnet-hires.json'), MAINNET_HIRES_PER_DAY);
  const last: Record<NetKey, { result: HireResult | null; at: number }> = { testnet: { result: null, at: 0 }, mainnet: { result: null, at: 0 } };
  // the latest hire and its refusals survive a restart, so the front page can always show them
  const lastPath = join(ctx.stateDir, 'hire-last.json');
  try {
    const saved = JSON.parse(readFileSync(lastPath, 'utf8'));
    for (const n of ['testnet', 'mainnet'] as const) if (saved[n]) last[n] = { result: saved[n], at: 0 };
  } catch {
    /* nothing saved yet */
  }
  let hiring = false;
  const hire = async (net: NetKey = 'testnet') => {
    hiring = true;
    try {
      last[net].result = await runHire(ctx.dep, ctx.hirer, ctx.sales, fetch, net);
      last[net].at = Date.now();
      try {
        writeFileSync(lastPath, JSON.stringify({ testnet: last.testnet.result, mainnet: last.mainnet.result }));
      } catch {
        /* the cache is optional */
      }
    } finally {
      hiring = false;
    }
    return last[net].result!;
  };
  const rule = hireRule(ctx.hirer.minAttempts);
  app.post('/api/hire', async (c) => {
    const net = asNet(c.req.query('network'));
    if (hiring) return c.json({ error: 'The hirer is already running.' }, 429);
    if (Date.now() - last[net].at < 60_000 && last[net].result) return c.json(last[net].result);
    if (net === 'mainnet') {
      if (!ctx.dep.raw.mainnet.hirerSpending?.contractId) return c.json({ error: 'The mainnet spending account is not set up.' }, 503);
      if (!mainnetLimit.take()) return c.json({ error: `Mainnet hires use real HBAR and are limited to ${MAINNET_HIRES_PER_DAY} per UTC day. Try again tomorrow, or run it on testnet.` }, 429);
    }
    return c.json(await hire(net));
  });
  app.get('/api/hire', (c) => {
    const net = asNet(c.req.query('network'));
    return c.json({ network: net, last: last[net].result, running: hiring, rule, price: Number(ctx.hirer.priceTinybars) / 1e8, configured: Boolean(ctx.hirer.key), ...(net === 'mainnet' ? { hiresLeftToday: Math.max(0, MAINNET_HIRES_PER_DAY - mainnetLimit.used()) } : {}) });
  });
  (app as any).runHire = () => hire('testnet');

  // static files and the verify bundle
  app.get('/verify.mjs', (c) => {
    const p = join(repoRoot, 'cli', 'dist', 'verify.mjs');
    if (!existsSync(p)) return c.text('not built', 404);
    return c.body(readFileSync(p), 200, { 'content-type': 'text/javascript; charset=utf-8' });
  });
  app.get('/downloads/:file', (c) => {
    const f = c.req.param('file');
    if (!/^[a-z0-9._-]+$/i.test(f)) return c.text('not found', 404);
    const p = join(repoRoot, 'evals', 'results', f);
    if (!existsSync(p)) return c.text('not found', 404);
    return c.body(readFileSync(p), 200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'content-disposition': `attachment; filename="${f}"` });
  });
  app.get('*', (c) => {
    const path = c.req.path;
    if (path.startsWith('/api/')) return c.json({ error: 'not found' }, 404);
    const safe = path.replace(/\.\.+/g, '').replace(/^\/+/, '');
    const file = join(ctx.webDir, safe);
    if (safe && existsSync(file) && !file.endsWith('/')) {
      try {
        return c.body(readFileSync(file), 200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': safe.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
      } catch {
        /* a directory: fall through to the app */
      }
    }
    const index = join(ctx.webDir, 'index.html');
    if (!existsSync(index)) return c.text('The web app is not built.', 503);
    return c.body(readFileSync(index), 200, { 'content-type': MIME['.html']!, 'cache-control': 'no-cache' });
  });
  void AGENT_NAMES;
  return app;
}
