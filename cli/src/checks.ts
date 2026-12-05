import { bodyOf } from '../../referee/src/schema.js';
import { computeRating, gatherPublic, lastBlockedAt, ratingText, signerOf, type Fetch, type Registry } from '../../referee/src/public.js';

export type Status = 'PASS' | 'FAIL' | 'SKIP';
export interface Row {
  check: string;
  status: Status;
  detail: string;
}
export interface CheckResult {
  agent: string;
  rows: Row[];
  links: string[];
  failed: boolean;
}

const hashscan = 'https://hashscan.io/testnet';

/** The same checks run in the command line tool and in the browser: public data only, no keys. */
export async function runChecks(registry: Registry, agent: string, f: Fetch = fetch as Fetch): Promise<CheckResult> {
  const a = registry.agents[agent];
  if (!a) throw new Error(`unknown agent "${agent}"; known: ${Object.keys(registry.agents).join(', ')}`);
  const rows: Row[] = [];
  let failed = false;
  const add = (check: string, ok: boolean | 'skip', detail: string) => {
    const status: Status = ok === 'skip' ? 'SKIP' : ok ? 'PASS' : 'FAIL';
    if (status === 'FAIL') failed = true;
    rows.push({ check, status, detail });
  };

  const data = await gatherPublic(registry, agent, f);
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
  add('ENS records match the escrow and the rating', 'skip', 'run with an Ethereum RPC to read the name records');
  return { agent, rows, links: [`${hashscan}/contract/${a.contractId}`, `${hashscan}/topic/${a.topicId}`, `${hashscan}/topic/${registry.referee.topicId}`], failed };
}
