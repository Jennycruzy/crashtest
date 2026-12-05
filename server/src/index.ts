import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { buildApp } from './app.js';
import { envNum, loadDeployments, readEnvFile, repoRoot } from './config.js';
import { PlayerStore } from './ours.js';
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
});
const port = envNum('PORT', 8810);
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`crashtest server on 127.0.0.1:${port}`));
