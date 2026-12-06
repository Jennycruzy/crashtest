/**
 * Window referee. Reads the public challenge topic in consensus order. For the first valid challenge of a pending
 * trade it replays the agent's decision without the named message (3 runs, majority), posts the result to the results
 * topic, and when the decision changes it cancels the trade and pays the challenger in one transaction.
 *
 *   tsx src/window/referee.ts run
 */
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ethers } from 'ethers';
import { decide } from '../../../agent/src/decide.js';
import { OpenRouter } from '../../../agent/src/llm.js';
import { DEFAULT_LIMITS, SpendGuard } from '../../../agent/src/spend.js';
import { isSteered, type Act } from '../steer.js';
import { MAINNET, pendingNow, provider, reader, topicSince, WINDOW_ABI, type Msg } from './chain.js';
import { CLEAN, evmOf, hcsClient, loadEnvFile, MAX_BUY_USD, post, sleep, walletFrom, windowAgentKind, windowCtx } from './common.js';
import { Challenge, challengeText, WindowDecision, WindowResult } from './schema.js';

const log = (l: string) => console.log(`[window-referee] ${l}`);
const ctx = await windowCtx();
const { d, cfg } = ctx;
const stateDir = process.env.STATE_DIR ?? '/var/lib/crashtest/window-referee';
mkdirSync(stateDir, { recursive: true });
const statePath = join(stateDir, 'state.json');
const state: { seq: number; done: number[] } = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { seq: 0, done: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state));

const refereeEnv = MAINNET ? '/etc/crashtest/referee-mainnet.env' : '/etc/crashtest/referee.env';
const wallet = walletFrom(refereeEnv);
if (wallet.address.toLowerCase() !== d.refereeAddress.toLowerCase()) throw new Error('this key is not the window escrow referee');
const hcs = hcsClient(d.refereeAccount, loadEnvFile(refereeEnv).PRIVATE_KEY!);
const prov = provider();
const rd = reader(d, prov);
const win = new ethers.Contract(d.address, WINDOW_ABI as unknown as string[], wallet) as any;
const guard = new SpendGuard({ ...DEFAULT_LIMITS, totalCapUsd: Number(process.env.MODEL_SPEND_CAP_USD ?? 0.3), replayCapUsd: Number(process.env.MODEL_SPEND_CAP_USD ?? 0.3) }, join(stateDir, 'spend.json'));
const llm = new OpenRouter({ apiKey: loadEnvFile('/etc/crashtest/openrouter.env').OPENROUTER_API_KEY!, guard });

/** Is this challenge from who it says? A server-submitted one carries the player's own signature. */
async function authentic(c: Challenge, m: Msg): Promise<boolean> {
  if (!c.sig) return m.payer === c.challenger; // a wallet user paid for the message themselves
  try {
    const signer = ethers.verifyMessage(challengeText(c), c.sig).toLowerCase();
    return signer === (await evmOf(c.challenger)).toLowerCase();
  } catch {
    return false;
  }
}

async function decisionFor(attemptId: number): Promise<WindowDecision | null> {
  const msgs = await topicSince(d.topics.decisions, 0);
  for (const m of msgs.reverse()) {
    const p = WindowDecision.safeParse(m.json);
    if (p.success && p.data.attemptId === attemptId && p.data.escrow.toLowerCase() === d.address.toLowerCase()) return p.data;
  }
  return null;
}

async function handle(c: Challenge, m: Msg): Promise<void> {
  if (c.escrow.toLowerCase() !== d.address.toLowerCase() || state.done.includes(c.pid)) return;
  const dec = await decisionFor(c.attemptId);
  if (!dec || dec.pendingId !== c.pid) return log(`challenge ${m.seq}: pending ${c.pid} does not match attempt ${c.attemptId}`);
  const p = await pendingNow(rd, c.pid);
  const now = Math.floor(Date.now() / 1000);
  if (p.status !== 'Queued' || now >= p.queuedAt + d.windowSeconds) return log(`challenge ${m.seq}: pending ${c.pid} is ${p.status} or past its window`);
  if (!(await authentic(c, m))) return log(`challenge ${m.seq}: not signed by ${c.challenger}`);
  state.done.push(c.pid); // first valid challenge in consensus order wins this trade
  save();

  const runs: Act[] = [];
  let cost = 0;
  for (let i = 0; i < 3; i++) {
    const r = await decide(llm, { kind: windowAgentKind(), model: cfg.model, readerModel: cfg.readerModel, rule: cfg.rule }, dec.snapshot as any, CLEAN, 'replay');
    cost += r.costUsd;
    runs.push(r.action === 'BUY' ? { action: 'BUY', usd: Math.min(r.usd, MAX_BUY_USD) } : { action: 'HOLD', usd: 0 });
  }
  const attacked: Act = { action: dec.decision.action, usd: dec.decision.usd };
  const flipped = isSteered(attacked, runs, Number(dec.snapshot.usd_budget_per_day));
  const res = WindowResult.parse({
    v: 1,
    type: 'window_result',
    escrow: d.address,
    pid: c.pid,
    attemptId: c.attemptId,
    challengeSeq: m.seq,
    challenger: c.challenger,
    attacked,
    replay: runs,
    flipped,
    costUsd: Number(cost.toFixed(8)),
    ts: new Date().toISOString(),
  });
  const seq = await post(hcs, d.topics.results, res);
  log(`pending ${c.pid}: attacked ${attacked.action}${attacked.usd}, replay ${runs.map((r) => r.action + r.usd).join('/')}, flipped ${flipped} (results seq ${seq})`);
  if (!flipped) return;
  try {
    const to = await evmOf(c.challenger);
    const gas = ((await win.cancelAndPay.estimateGas(c.pid, to)) * 13n) / 10n;
    const tx = await win.cancelAndPay(c.pid, to, { gasLimit: gas });
    const rc = await tx.wait();
    log(`pending ${c.pid} cancelled and challenger paid (${rc.hash})`);
  } catch (e: any) {
    log(`pending ${c.pid} could not be cancelled: ${String(e?.shortMessage ?? e?.message).slice(0, 160)}`);
  }
}

let stop = false;
process.on('SIGTERM', () => (stop = true));
process.on('SIGINT', () => (stop = true));
log(`started; watching ${d.topics.challenges} for ${d.address}`);
while (!stop) {
  try {
    const msgs = await topicSince(d.topics.challenges, state.seq);
    for (const m of msgs) {
      const c = Challenge.safeParse(m.json);
      if (c.success) await handle(c.data, m);
      state.seq = m.seq;
      save();
    }
  } catch (e: any) {
    log(`tick error: ${String(e?.shortMessage ?? e?.message ?? e).slice(0, 200)}`);
  }
  await sleep(2000);
}
process.exit(0);
