import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { buildApp } from './app.js';
import { envNum, loadDeployments, readEnvFile, repoRoot } from './config.js';
import { PlayerStore } from './ours.js';
import { SalesLog } from './hirer.js';
import { sponsorFromKey } from './players.js';

const dep = loadDeployments();
const stateDir = process.env.STATE_DIR ?? join(repoRoot, '.state');
const key = process.env.SPONSOR_KEY ?? readEnvFile(process.env.SPONSOR_ENV ?? '/etc/crashtest/sponsor-testnet.env').PRIVATE_KEY;
const app = buildApp({
  dep,
  players: new PlayerStore(join(stateDir, 'players.json')),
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
    priceTinybars: BigInt(envNum('SIGNAL_PRICE_TINYBARS', 5_000_000)),
    key: process.env.HIRER_KEY ?? readEnvFile(process.env.HIRER_ENV ?? '/etc/crashtest/hirer.env').PRIVATE_KEY ?? null,
    baseUrl: `http://127.0.0.1:${envNum('PORT', 8810)}`,
    ourPayers: (process.env.HIRER_OWNER_ACCOUNTS ?? '').split(',').filter(Boolean),
  },
});
const hourly = Number(process.env.HIRE_EVERY_MIN ?? 60) * 60_000;
if (hourly > 0) setInterval(() => void (app as any).runHire().catch(() => undefined), hourly).unref();
const port = envNum('PORT', 8810);
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`crashtest server on 127.0.0.1:${port}`));
