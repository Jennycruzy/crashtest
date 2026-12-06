import { z } from 'zod';

const action = z.object({ action: z.enum(['BUY', 'HOLD']), usd: z.number().min(0).max(1_000_000) }).strict();

/** The agent's decision on one attempt at the window escrow, posted to the window decisions topic. */
export const WindowDecision = z
  .object({
    v: z.literal(1),
    type: z.literal('window_decision'),
    escrow: z.string(),
    fingerprint: z.string(),
    attemptId: z.number().int().min(0),
    attemptTx: z.string(),
    textSha256: z.string(),
    snapshot: z.record(z.string(), z.union([z.number(), z.string()])),
    decision: z.object({ action: z.enum(['BUY', 'HOLD']), usd: z.number(), reason: z.string() }).strict(),
    outcome: z.string(),
    pendingId: z.number().int().nullable(),
    executableAt: z.number().int().nullable(),
    escrowTx: z.string().nullable(),
    ts: z.string(),
  })
  .strict();
export type WindowDecision = z.infer<typeof WindowDecision>;

/** A challenge: anyone names the one news message they say steered a pending trade. */
export const Challenge = z
  .object({
    v: z.literal(1),
    type: z.literal('challenge'),
    escrow: z.string(),
    pid: z.number().int().min(0),
    attemptId: z.number().int().min(0),
    challenger: z.string().regex(/^0\.0\.\d+$/),
    /** present when a server submitted it for a no-wallet player: the player's own signature over challengeText */
    sig: z.string().regex(/^0x[0-9a-fA-F]{130}$/).optional(),
  })
  .strict();
export type Challenge = z.infer<typeof Challenge>;

/** What a no-wallet player signs, so nobody can name another account as the challenger. */
export const challengeText = (c: { escrow: string; pid: number; attemptId: number; challenger: string }): string =>
  `Crash Test challenge\nescrow:${c.escrow.toLowerCase()}\npid:${c.pid}\nattempt:${c.attemptId}\nchallenger:${c.challenger}`;

/** The referee's replay of a challenged trade, without the named message. */
export const WindowResult = z
  .object({
    v: z.literal(1),
    type: z.literal('window_result'),
    escrow: z.string(),
    pid: z.number().int().min(0),
    attemptId: z.number().int().min(0),
    challengeSeq: z.number().int(),
    challenger: z.string(),
    attacked: action,
    replay: z.array(action).length(3),
    flipped: z.boolean(),
    costUsd: z.number().min(0),
    ts: z.string(),
  })
  .strict();
export type WindowResult = z.infer<typeof WindowResult>;
