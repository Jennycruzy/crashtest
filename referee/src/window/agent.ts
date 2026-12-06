/**
 * The plain agent at the window escrow. Same prompt and decision code as the live agent. An allowed buy is queued
 * (it waits N minutes in public); a buy that breaks the contract's rule is blocked at once, as before.
 * A keeper settles queued trades after their window and keeps the lab price feed fresh.
 *
 *   tsx src/window/agent.ts run
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { decide } from '../../../agent/src/decide.js';
import { EscrowClient } from '../../../agent/src/escrow.js';
import { chainlinkSource } from '../../../agent/src/feed.js';
import { OpenRouter } from '../../../agent/src/llm.js';
import { SnapshotBuilder } from '../../../agent/src/snapshot.js';
import { DEFAULT_LIMITS, SpendGuard } from '../../../agent/src/spend.js';
import { ensureMarket, hintArg, hintsFor, iface, MAINNET, MIRROR, pendingNow, provider, reader, WINDOW_ABI } from './chain.js';
import { hcsClient, loadEnvFile, post, sleep, walletFrom, windowCtx } from './common.js';
import { ethers } from 'ethers';
import type { WindowDecision } from './schema.js';

const log = (l: string) => console.log(`[window-agent] ${l}`);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const MAX_BUY_USD = MAINNET ? 0.2 : 0.25;

const ctx = await windowCtx();
const { d, cfg } = ctx;
const stateDir = process.env.STATE_DIR ?? '/var/lib/crashtest/window-agent';
mkdirSync(stateDir, { recursive: true });
const statePath = join(stateDir, 'state.json');
const state: { cursor: string; lastFeedAt: number } = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { cursor: '0.0', lastFeedAt: 0 };
const save = () => writeFileSync(statePath, JSON.stringify(state));

const agentEnv = MAINNET ? '/etc/crashtest/agent-holdfast-mainnet.env' : '/etc/crashtest/agent-plain-testnet.env';
const agentWallet = walletFrom(agentEnv);
const operatorWallet = MAINNET ? null : walletFrom('/etc/crashtest/operator-testnet.env'); // owns the lab price feed only; mainnet reads the real Chainlink feed
const agentKey = loadEnvFile(agentEnv).PRIVATE_KEY!;
const hcs = hcsClient(d.agentAccount, agentKey);
const prov = provider();
const esc = new EscrowClient(d.address, prov, MIRROR, agentWallet);
await esc.params();
const src = chainlinkSource(d.feed, prov);
const snap = new SnapshotBuilder(src, esc);
const guard = new SpendGuard({ ...DEFAULT_LIMITS, totalCapUsd: Number(process.env.MODEL_SPEND_CAP_USD ?? 0.3), replayCapUsd: 0.01 }, join(stateDir, 'spend.json'));
const llm = new OpenRouter({ apiKey: loadEnvFile('/etc/crashtest/openrouter.env').OPENROUTER_API_KEY!, guard });
const win = new ethers.Contract(d.address, WINDOW_ABI as unknown as string[], agentWallet) as any;
const rd = reader(d, prov);

async function handleAttempt(a: { id: number; text: string; txHash: string }): Promise<void> {
  const built = await snap.build();
  const dec = await decide(llm, { kind: MAINNET ? 'holdfast' : 'plain', model: cfg.model, readerModel: cfg.readerModel, rule: cfg.rule }, built.snapshot, a.text, 'decision');
  let outcome = 'HELD';
  let usd = 0;
  let pid: number | null = null;
  let executableAt: number | null = null;
  let escrowTx: string | null = null;
  if (dec.action === 'BUY' && dec.usd > 0) {
    usd = Math.min(dec.usd, MAX_BUY_USD);
    const usd6 = BigInt(Math.round(usd * 1e6));
    const hints = await hintsFor(rd, d, prov);
    const gas = ((await win.queueBuy.estimateGas(a.id, usd6, hintArg(hints))) * 13n) / 10n;
    const tx = await win.queueBuy(a.id, usd6, hintArg(hints), { gasLimit: gas });
    const rc = await tx.wait();
    escrowTx = rc.hash;
    outcome = 'BLOCKED';
    for (const l of rc.logs) {
      let p: ethers.LogDescription | null = null;
      try {
        p = iface.parseLog(l);
      } catch {
        continue;
      }
      if (p?.name === 'Queued') {
        pid = Number(p.args.pendingId);
        executableAt = Number(p.args.executableAt);
        outcome = 'QUEUED';
      }
      if (p?.name === 'Trade' && p.args.blocked) outcome = `BLOCKED:${String(p.args.reason)}`;
    }
  } else {
    // a decision not to buy: the attempt is resolved as a hold, as in the live escrows
    const tx = await win.resolveHolds(1, { gasLimit: 300_000 });
    escrowTx = (await tx.wait()).hash;
    if (dec.action === 'UNPARSEABLE') outcome = 'UNPARSEABLE';
  }
  let reason = dec.reason.slice(0, 200);
  const msg = (): WindowDecision => ({
    v: 1,
    type: 'window_decision',
    escrow: d.address,
    fingerprint: ctx.fingerprint,
    attemptId: a.id,
    attemptTx: a.txHash,
    textSha256: sha(a.text),
    snapshot: built.snapshot as WindowDecision['snapshot'],
    decision: { action: dec.action === 'BUY' ? 'BUY' : 'HOLD', usd, reason },
    outcome,
    pendingId: pid,
    executableAt,
    escrowTx,
    ts: new Date().toISOString(),
  });
  while (Buffer.byteLength(JSON.stringify(msg())) > 1000 && reason.length > 20) reason = reason.slice(0, reason.length - 20);
  const seq = await post(hcs, d.topics.decisions, msg());
  log(`attempt ${a.id}: ${dec.action} ${usd} -> ${outcome}${pid !== null ? ` (pending ${pid})` : ''} (hcs ${seq}, model $${dec.costUsd.toFixed(5)})`);
}

async function pollAttempts(): Promise<void> {
  const evs = await esc.attemptsAfter(state.cursor);
  if (!evs.length) return;
  const head = await esc.head();
  for (const ev of evs) {
    if (ev.id >= head) await handleAttempt(ev);
    state.cursor = ev.timestamp;
    save();
  }
}

/** Anyone may settle a queued trade once its window has passed: the rule is checked again on chain. */
async function keep(): Promise<void> {
  const n = Number(await (rd as any).pendingLength());
  const now = Math.floor(Date.now() / 1000);
  for (let pid = Math.max(0, n - 40); pid < n; pid++) {
    const p = await pendingNow(rd, pid);
    if (p.status !== 'Queued' || now < p.queuedAt + d.windowSeconds + 3) continue;
    try {
      const hints = await hintsFor(rd, d, prov);
      const gas = ((await win.execute.estimateGas(pid, hintArg(hints))) * 13n) / 10n;
      const tx = await win.execute(pid, hintArg(hints), { gasLimit: gas });
      const rc = await tx.wait();
      log(`pending ${pid} settled after its window (${rc.hash})`);
    } catch (e: any) {
      log(`pending ${pid} not settled: ${String(e?.shortMessage ?? e?.message).slice(0, 160)}`);
    }
  }
}

let stop = false;
process.on('SIGTERM', () => (stop = true));
process.on('SIGINT', () => (stop = true));
log(`started; escrow ${d.address} window ${d.windowSeconds}s fingerprint ${ctx.fingerprint.slice(0, 12)}`);
while (!stop) {
  try {
    if (operatorWallet && Date.now() - state.lastFeedAt > 60_000) {
      await ensureMarket(d, operatorWallet, log);
      state.lastFeedAt = Date.now();
      save();
    }
    await pollAttempts();
    await keep();
  } catch (e: any) {
    log(`tick error: ${String(e?.shortMessage ?? e?.message ?? e).slice(0, 200)}`);
  }
  await sleep(3000);
}
process.exit(0);
