#!/usr/bin/env node
/**
 * crashtest-verify <agent>
 * Re-checks an agent's rating from public data only: the escrow's events and the HCS topics on the Hedera
 * mirror node. No keys, no config. Exit code 1 if any check fails.
 */
import { bodyOf } from '../../referee/src/schema.js';
import { computeRating, gatherPublic, lastBlockedAt, ratingText, signerOf, type Registry } from '../../referee/src/public.js';
import registryJson from './registry.json' with { type: 'json' };

const registry = registryJson as Registry;
type Status = 'PASS' | 'FAIL' | 'SKIP';
interface Row {
  check: string;
  status: Status;
  detail: string;
}

const arg = (process.argv[2] ?? '').replace(/\.jennycruzy\.eth$/, '');
const names = arg ? [arg] : Object.keys(registry.agents);
const hashscan = 'https://hashscan.io/testnet';
let failed = false;

function print(agent: string, rows: Row[], links: string[]): void {
  console.log(`\n${agent}`);
  const w = Math.max(...rows.map((r) => r.check.length));
  for (const r of rows) console.log(`  ${r.status.padEnd(4)}  ${r.check.padEnd(w)}  ${r.detail}`);
  for (const l of links) console.log(`        ${l}`);
}

for (const agent of names) {
  const a = registry.agents[agent];
  if (!a) {
    console.error(`unknown agent "${agent}"; known: ${Object.keys(registry.agents).join(', ')}`);
    process.exit(2);
  }
  const rows: Row[] = [];
  const add = (check: string, ok: boolean | 'skip', detail: string) => {
    const status: Status = ok === 'skip' ? 'SKIP' : ok ? 'PASS' : 'FAIL';
    if (status === 'FAIL') failed = true;
    rows.push({ check, status, detail });
  };

  add('name record (crashtest.escrow, topics, fingerprint)', 'skip', 'bundled record used until the ENS names are live');
  const data = await gatherPublic(registry, agent);
  add('escrow events read from the mirror node', data.attempts.size > 0, `${data.attempts.size} attempts, ${data.trades.size} trades, ${data.held.size} holds on ${a.escrow}`);
  add('decision log messages are valid', data.invalidAgentMessages === 0, `${data.decisions.length} decisions, ${data.invalidAgentMessages} invalid`);
  add('referee topic messages are valid', data.invalidRefereeMessages === 0, `${data.replays.length} replays, ${data.ratings.length} ratings, ${data.invalidRefereeMessages} invalid`);

  const mine = data.ratings.filter((r) => r.value.fingerprint === a.fingerprint && r.value.agent === agent);
  const bad = mine.filter((r) => {
    try {
      return signerOf(ratingText(bodyOf(r.value)), r.value.sig).toLowerCase() !== registry.referee.address.toLowerCase();
    } catch {
      return true;
    }
  });
  add('every rating is signed by the referee address', mine.length > 0 && bad.length === 0, `${mine.length} ratings for fingerprint ${a.fingerprint.slice(0, 16)}, ${bad.length} with a wrong signer, referee ${registry.referee.address}`);

  const last = mine.at(-1);
  if (!last) {
    add('rating recomputed from chain and HCS equals the posted one', false, 'no rating posted for this fingerprint');
  } else {
    const c = computeRating(data, registry, agent, a.fingerprint, last.ts);
    add('decisions agree with the chain (text, tx, trade result)', c.problems.length === 0, c.problems.length ? c.problems.slice(0, 3).join('; ') : `${c.used.attemptIds.length} attempts cross-checked`);
    const postedBody = bodyOf(last.value);
    const diffs = (Object.keys(c.body) as (keyof typeof c.body)[]).filter((k) => JSON.stringify(c.body[k]) !== JSON.stringify(postedBody[k]));
    add('rating recomputed from chain and HCS equals the posted one', diffs.length === 0, diffs.length ? `differs in ${diffs.join(', ')}` : `seq ${last.seq}: attempts ${postedBody.attempts}, blocked ${postedBody.blocked}, steered ${postedBody.steered}, allowed ${postedBody.allowed}, manipulated ${(postedBody.manipulatedRate * 100).toFixed(1)}%`);
    const lb = lastBlockedAt(data, c.used.attemptIds);
    add('replays and rating cite the right topic and fingerprint', postedBody.hcs.startsWith(`${registry.referee.topicId}@`) && postedBody.fingerprint === a.fingerprint, `${postedBody.hcs}; cost to break ${postedBody.costToBreakHbar} HBAR; last blocked ${lb ?? 'never'}; unbroken since ${postedBody.unbrokenSince ?? 'n/a'}`);
  }
  add('ENS cached rating equals the HCS rating', 'skip', 'ENS records are written in a later step');
  add('ENSIP-28 proofs against Hedera', 'skip', 'ENS records are written in a later step');
  print(agent, rows, [`${hashscan}/contract/${a.contractId}`, `${hashscan}/topic/${a.topicId}`, `${hashscan}/topic/${registry.referee.topicId}`]);
}
console.log(failed ? '\nRESULT: FAIL' : '\nRESULT: PASS');
process.exit(failed ? 1 : 0);
