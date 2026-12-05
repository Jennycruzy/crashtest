/**
 * Finds the Chainlink round ids the escrow asks for. For each UTC midnight and for the point one
 * window ago it returns the last round updated at or before that moment. The contract checks each
 * hint itself, so a wrong answer here can only make a trade revert, never change a price.
 */

export interface Round {
  id: bigint;
  answer: bigint;
  updatedAt: bigint;
}

export interface RoundSource {
  latest(): Promise<Round>;
  /** null when the round does not exist */
  round(id: bigint): Promise<Round | null>;
}

/** Last round with updatedAt <= boundary. Round ids inside one phase are consecutive. */
export async function lastRoundAtOrBefore(src: RoundSource, boundary: bigint): Promise<bigint> {
  const latest = await src.latest();
  if (latest.updatedAt <= boundary) return latest.id;

  const bounds = await bracket(src, latest.id, boundary);
  let { lo, hi } = bounds;
  // invariant: round(lo).updatedAt <= boundary < round(hi).updatedAt
  while (hi - lo > 1n) {
    const mid: bigint = lo + (hi - lo) / 2n;
    const r = await src.round(mid);
    if (r !== null && r.updatedAt <= boundary) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Walks back from the newest round with doubling steps until a round at or before the boundary is found. */
async function bracket(src: RoundSource, newest: bigint, boundary: bigint): Promise<{ lo: bigint; hi: bigint }> {
  let hi = newest;
  let step = 1n;
  for (;;) {
    const probe = hi - step;
    const r = await src.round(probe);
    if (r === null) {
      // ran past the start of the phase: continue from the oldest round that exists
      const oldest = await oldestRound(src, probe + 1n, hi);
      if (oldest.updatedAt > boundary) throw new Error('feed history does not reach the boundary');
      return { lo: oldest.id, hi };
    }
    if (r.updatedAt <= boundary) return { lo: r.id, hi };
    hi = r.id;
    step *= 2n;
  }
}

async function oldestRound(src: RoundSource, from: bigint, to: bigint): Promise<Round> {
  let lo = from;
  let hi = to;
  while (lo < hi) {
    const mid = lo + (hi - lo) / 2n;
    if ((await src.round(mid)) === null) lo = mid + 1n;
    else hi = mid;
  }
  const r = await src.round(lo);
  if (r === null) throw new Error('no rounds');
  return r;
}

export interface Hints {
  dayRounds: bigint[];
  hourRound: bigint;
}

/** `boundaries` and `hourBoundary` come from the escrow's boundaries() view. */
export async function computeHints(src: RoundSource, boundaries: bigint[], hourBoundary: bigint): Promise<Hints> {
  const dayRounds: bigint[] = [];
  for (const b of boundaries) dayRounds.push(await lastRoundAtOrBefore(src, b));
  return { dayRounds, hourRound: await lastRoundAtOrBefore(src, hourBoundary) };
}
