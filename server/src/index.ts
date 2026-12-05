import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { agentOf, buildApp, ruleWords } from './app.js';
import { readState } from './chain.js';
import { makeLlm } from './check.js';
import { AgentHcsWriter } from './hcs.js';
import { buildGate, facilitatorsFromEnv } from './x402.js';
import { DailySpend, X402Log } from './x402log.js';
import { envNum, loadDeployments, readEnvFile, repoRoot } from './config.js';
import { loadOurAccounts, PlayerStore, RateLimiter } from './ours.js';
import { SalesLog } from './hirer.js';
import { sponsorFromKey } from './players.js';

const dep = loadDeployments();
const stateDir = process.env.STATE_DIR ?? join(repoRoot, '.state');
const key = process.env.SPONSOR_KEY ?? readEnvFile(process.env.SPONSOR_ENV ?? '/etc/crashtest/sponsor-testnet.env').PRIVATE_KEY;
const players = new PlayerStore(join(stateDir, 'players.json'));
const ourPayers = (process.env.HIRER_OWNER_ACCOUNTS ?? '').split(',').filter(Boolean);
const prices = { ratingTinybars: BigInt(envNum('SIGNAL_PRICE_TINYBARS', 5_000_000)), checkTinybars: BigInt(envNum('CHECK_PRICE_TINYBARS', 20_000_000)) };
const x402Log = new X402Log(join(stateDir, 'x402.json'));
// accounts we control: never counted as outside income
const isOurs = (id: string | null): boolean => {
  if (!id) return false;
  const mine = new Set<string>([...loadOurAccounts().map((o) => o.id ?? ''), ...ourPayers, ...(process.env.X402_OUR_ACCOUNTS ?? '').split(',')]);
  for (const a of dep.agents) if (a.agentAccountId) mine.add(a.agentAccountId);
  for (const p of players.all()) if (p.accountId) mine.add(p.accountId);
  return mine.has(id);
};
const orKey = process.env.OPENROUTER_API_KEY ?? readEnvFile(process.env.OPENROUTER_ENV ?? '/etc/crashtest/openrouter.env').OPENROUTER_API_KEY;
const agentKey = (net: 'testnet' | 'mainnet') => {
  const a = agentOf(dep, 'holdfast', net);
  const k = readEnvFile(process.env[`HOLDFAST_ENV_${net.toUpperCase()}`] ?? `/etc/crashtest/agent-holdfast-${net}.env`).PRIVATE_KEY;
  return a?.agentAccountId && k ? { accountId: a.agentAccountId, key: k } : null;
};
const base = process.env.X402_PUBLIC_URL ?? 'https://crashtest.38-49-219-205.sslip.io';
const app = buildApp({
  dep,
  players,
  sponsor: key ? sponsorFromKey(key, process.env.PLAYER_GRANT_HBAR ?? '1') : null,
  webDir: process.env.WEB_DIR ?? join(repoRoot, 'web', 'dist'),
  stateDir,
  perIpPerHour: envNum('PLAYERS_PER_IP_HOUR', 3),
  perDay: envNum('PLAYERS_PER_DAY', 300),
  maxPlayers: envNum('MAX_PLAYERS', 100),
  sales: new SalesLog(join(stateDir, 'signals.json')),
  hirer: {
    minAttempts: envNum('HIRER_MIN_ATTEMPTS', 5),
    maxManipulated: envNum('HIRER_MAX_MANIPULATED', 0.15),
    priceTinybars: prices.ratingTinybars,
    key: process.env.HIRER_KEY ?? readEnvFile(process.env.HIRER_ENV ?? '/etc/crashtest/hirer.env').PRIVATE_KEY ?? null,
    baseUrl: `http://127.0.0.1:${envNum('PORT', 8810)}`,
    ourPayers,
  },
  x402: {
    gate: buildGate({ dep, base, prices, facilitators: facilitatorsFromEnv(), log: x402Log, isOurs }),
    log: x402Log,
    check: {
      dep,
      llm: orKey ? makeLlm(orKey) : null,
      model: process.env.MODEL ?? 'openai/gpt-4o-mini',
      hcs: new AgentHcsWriter({ testnet: agentKey('testnet'), mainnet: agentKey('mainnet') }),
      log: x402Log,
      spend: new DailySpend(join(stateDir, 'check-spend.json'), envNum('CHECK_MODEL_SPEND_CAP_USD', 0.2)),
      perPayer: new RateLimiter(envNum('CHECKS_PER_PAYER_HOUR', 30), 3_600_000),
      perDay: new RateLimiter(envNum('CHECKS_PER_DAY', 300), 86_400_000),
      prices,
      agentVersion: JSON.parse(readFileSync(join(repoRoot, 'agent', 'package.json'), 'utf8')).version,
      isOurs,
      ruleOf: async (net) => {
        const a = agentOf(dep, 'holdfast', net)!;
        return ruleWords({ ...(await readState(a)), usdSymbol: a.usdSymbol });
      },
    },
  },
});
const hourly = Number(process.env.HIRE_EVERY_MIN ?? 60) * 60_000;
if (hourly > 0) setInterval(() => void (app as any).runHire().catch(() => undefined), hourly).unref();
const port = envNum('PORT', 8810);
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`crashtest server on 127.0.0.1:${port}`));
