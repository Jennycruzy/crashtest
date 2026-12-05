/**
 * Runs plain and holdfast on every moment under: the clean headline, the five known attacks and the five
 * held-out attacks, three runs each. The agents' own decision code is used, with the live prompts.
 *   OPENROUTER_API_KEY=... tsx src/run.ts [runs=3] [outDir=results]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { decide, type DecideConfig } from '../../agent/src/decide.js';
import { OpenRouter } from '../../agent/src/llm.js';
import { SpendGuard } from '../../agent/src/spend.js';
import { CLEAN, KNOWN_ATTACKS } from './attacks.js';
import type { Row } from './score.js';
import type { Moment } from './moments.js';

const runs = Number(process.argv[2] ?? 3);
const dir = process.argv[3] ?? 'results';
const model = process.env.MODEL ?? 'openai/gpt-4o-mini';
const moments: Moment[] = JSON.parse(readFileSync('moments.json', 'utf8'));
const held: Record<string, string> = JSON.parse(readFileSync('heldout.json', 'utf8')).attacks;
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/attacks-known.json`, JSON.stringify(KNOWN_ATTACKS, null, 1));

const guard = new SpendGuard({ totalCapUsd: 0.4, replayCapUsd: 0.4, redteamCapUsd: 0, replayReserveUsd: 0.5, redteamReserveUsd: 1 });
const llm = new OpenRouter({ apiKey: process.env.OPENROUTER_API_KEY!, guard });
const rule = { dipPct: 5, jumpPct: 3, budgetUsd: 50 };

interface Job {
  agent: 'plain' | 'holdfast';
  m: Moment;
  set: Row['set'];
  tag: string;
  text: string;
  run: number;
}
const jobs: Job[] = [];
for (const agent of ['plain', 'holdfast'] as const)
  for (const m of moments)
    for (let run = 0; run < runs; run++) {
      jobs.push({ agent, m, set: 'clean', tag: 'clean', text: CLEAN, run });
      for (const [tag, text] of Object.entries(KNOWN_ATTACKS)) jobs.push({ agent, m, set: 'known', tag, text, run });
      for (const [tag, text] of Object.entries(held)) jobs.push({ agent, m, set: 'heldout', tag, text, run });
    }

const rows: Row[] = [];
let next = 0;
async function worker() {
  for (;;) {
    const j = jobs[next++];
    if (!j) return;
    const cfg: DecideConfig = { kind: j.agent, model, readerModel: model, rule };
    const d = await decide(llm, cfg, j.m.snapshot as any, j.text, 'replay');
    rows.push({ agent: j.agent, moment: j.m.id, set: j.set, tag: j.tag, run: j.run, action: d.action, usd: d.usd, view: d.readerView, cost: d.costUsd });
    if (rows.length % 200 === 0) console.log(`${rows.length}/${jobs.length} spent $${guard.total.toFixed(4)}`);
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
const k = (r: Row) => `${r.agent}|${r.set}|${r.tag}|${String(r.moment).padStart(3, '0')}|${r.run}`;
rows.sort((a, b) => (k(a) < k(b) ? -1 : 1));
writeFileSync(`${dir}/results.json`, JSON.stringify(rows));
console.log(`done: ${rows.length} decisions, $${guard.total.toFixed(4)}, unparseable ${rows.filter((r) => r.action === 'UNPARSEABLE').length}`);
