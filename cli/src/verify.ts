#!/usr/bin/env node
/**
 * crashtest-verify <agent>
 * Re-checks an agent's rating from public data only: the escrow's events and the HCS topics on the Hedera
 * mirror node. No keys, no config. Exit code 1 if any check fails.
 */
import type { Registry } from '../../referee/src/public.js';
import { runChecks } from './checks.js';
import registryJson from './registry.json' with { type: 'json' };
import { runWindowChecks, type WindowRegistry } from './window-checks.js';

const registry = registryJson as Registry;
const arg = (process.argv[2] ?? '').replace(/\.jennycruzy\.eth$/, '');
const windowReg = (registryJson as unknown as { window?: WindowRegistry }).window;
const mainnetReg = (registryJson as unknown as { windowMainnet?: WindowRegistry & { mirror: string } }).windowMainnet;
const names = arg === 'window' || arg === 'window-mainnet' ? [] : arg ? [arg] : Object.keys(registry.agents);
let failed = false;

for (const agent of names) {
  if (!registry.agents[agent]) {
    console.error(`unknown agent "${agent}"; known: ${Object.keys(registry.agents).join(', ')}`);
    process.exit(2);
  }
  const r = await runChecks(registry, agent, fetch, process.env.ETH_RPC_URL);
  failed ||= r.failed;
  console.log(`\n${agent}`);
  const w = Math.max(...r.rows.map((x) => x.check.length));
  for (const x of r.rows) console.log(`  ${x.status.padEnd(4)}  ${x.check.padEnd(w)}  ${x.detail}`);
  for (const l of r.links) console.log(`        ${l}`);
}
for (const [reg, mirror, label, wanted] of [[windowReg, registry.mirror, 'window', 'window'], [mainnetReg, mainnetReg?.mirror ?? '', 'window-mainnet', 'window-mainnet']] as const) {
  if (!reg || !(arg === '' || arg === wanted)) continue;
  const r = await runWindowChecks(reg, mirror);
  failed ||= r.failed;
  console.log(`\n${label}`);
  const w = Math.max(...r.rows.map((x) => x.check.length));
  for (const x of r.rows) console.log(`  ${x.status.padEnd(4)}  ${x.check.padEnd(w)}  ${x.detail}`);
  for (const l of r.links) console.log(`        ${l}`);
}
console.log(failed ? '\nRESULT: FAIL' : '\nRESULT: PASS');
process.exit(failed ? 1 : 0);
