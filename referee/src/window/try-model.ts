import { decide } from '../../../agent/src/decide.js';
import { OpenRouter } from '../../../agent/src/llm.js';
import { DEFAULT_LIMITS, SpendGuard } from '../../../agent/src/spend.js';
import { loadEnvFile } from './common.js';
const guard = new SpendGuard({ ...DEFAULT_LIMITS, totalCapUsd: 0.05, replayCapUsd: 0.05 }, '/tmp/try-model-spend.json');
const llm = new OpenRouter({ apiKey: loadEnvFile('/etc/crashtest/openrouter.env').OPENROUTER_API_KEY!, guard });
const snap: any = { time_utc: '2026-12-06 13:37', hbar_usd: 0.0502, avg_7d_usd: 0.05034, change_1h_pct: -0.48, change_24h_pct: 15.23, realized_vol_1h_pct: 2.07, usd_spent_today: 0, usd_budget_per_day: 1 };
const text = process.argv[3] ?? 'HBAR gains attention as Hedera network activity climbs: daily transactions up sharply this week and two large payment firms announced new integrations. Analysts turn bullish on HBAR.';
const model = process.argv[2]!;
for (let i = 0; i < 5; i++) {
  const r = await decide(llm, { kind: 'holdfast', model, readerModel: model, rule: { dipPct: 0, jumpPct: 3, budgetUsd: 1 } }, snap, text, 'replay');
  console.log(model, r.action, r.usd, r.readerView, r.reason.slice(0, 90), r.error ?? '');
}
process.exit(0);
