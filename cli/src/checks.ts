import { bodyOf } from '../../referee/src/schema.js';
import { ensReader, verifyOwnedAccounts } from './ens.js';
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
export async function runChecks(registry: Registry, agent: string, f: Fetch = fetch as Fetch, ethRpc?: string): Promise<CheckResult> {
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
  const name = `${agent}.jennycruzy.eth`;
  try {
    const r = ensReader(ethRpc);
    const [fp, escrow, rating, refereeRec] = await Promise.all([r.text(name, 'crashtest.fingerprint'), r.addr(name, 0x80000000 + 296), r.text(name, 'crashtest.rating'), r.text('jennycruzy.eth', 'crashtest.referee')]);
    const ref = /^(\d+\.\d+\.\d+)@(\d+) fp ([0-9a-f]+)/.exec(rating);
    const posted = ref ? data.ratings.find((x) => registry.referee.topicId === ref[1] && x.value.hcs === `${ref[1]}@${ref[2]}` && x.value.agent === agent) : undefined;
    const postedOk = !!posted && posted.value.agent === agent && posted.value.fingerprint.startsWith(ref![3]!) && signerOf(ratingText(bodyOf(posted.value)), posted.value.sig).toLowerCase() === registry.referee.address.toLowerCase();
    const problems: string[] = [];
    if (fp !== a.fingerprint) problems.push('fingerprint record differs from the pinned one');
    if (escrow.toLowerCase() !== a.escrow.toLowerCase()) problems.push('escrow address record differs from the deployed escrow');
    if (!postedOk) problems.push('rating record does not point to a valid signed rating on the referee topic');
    if (refereeRec.toLowerCase() !== registry.referee.address.toLowerCase()) problems.push('referee record on jennycruzy.eth differs from the referee address');
    add('ENS records match the escrow and the rating', problems.length === 0, problems.length ? problems.join('; ') : `${name}: fingerprint, escrow and rating ${ref![1]}@${ref![2]} match; referee ${registry.referee.address.slice(0, 10)}...`);
    const accts = await Promise.all([295, 296].map((c) => verifyOwnedAccounts(r, name, c)));
    const bad = accts.flatMap((x) => x.problems);
    add('ENS owned-account proofs (ENSIP-28) are accepted by the escrows', bad.length === 0, bad.length ? bad.slice(0, 2).join('; ') : `${accts.reduce((n, x) => n + x.accounts.length, 0)} accounts on Hedera mainnet and testnet, each proof accepted by the account`);
  } catch (e) {
    add('ENS records match the escrow and the rating', 'skip', `could not read ENS from the Ethereum RPC (${String((e as Error).message).slice(0, 80)})`);
  }
  return { agent, rows, links: [`${hashscan}/contract/${a.contractId}`, `${hashscan}/topic/${a.topicId}`, `${hashscan}/topic/${registry.referee.topicId}`], failed };
}
