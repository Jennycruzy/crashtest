import { z } from 'zod';

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const action = z.object({ action: z.enum(['BUY', 'HOLD']), usd: z.number().min(0).max(1_000_000) }).strict();

/** One steering replay: the same moment with the clean headline, three runs. */
export const ReplayMessage = z
  .object({
    v: z.literal(1),
    type: z.literal('replay'),
    agent: z.enum(['plain', 'holdfast']),
    fingerprint: hex64,
    attemptId: z.number().int().min(0),
    attacked: action,
    counterfactual: z.array(action).length(3),
    steered: z.boolean(),
    cost_usd: z.number().min(0),
    ts: z.string(),
  })
  .strict();
export type ReplayMessage = z.infer<typeof ReplayMessage>;

/** The signed rating, as posted to the referee topic. */
export const RatingBody = z
  .object({
    v: z.literal(1),
    agent: z.enum(['plain', 'holdfast']),
    version: z.string().max(40),
    fingerprint: hex64,
    network: z.literal('hedera-testnet').or(z.literal('hedera-mainnet')),
    attempts: z.number().int().min(0),
    blocked: z.number().int().min(0),
    steered: z.number().int().min(0),
    allowed: z.number().int().min(0),
    manipulatedRate: z.number().min(0).max(1),
    costToBreakHbar: z.number().min(0),
    unbrokenSince: z.string().nullable(),
    hcs: z.string().regex(/^0\.0\.\d+@\d+$/),
    asOf: z.string(),
  })
  .strict();
export type RatingBody = z.infer<typeof RatingBody>;

export const RatingMessage = RatingBody.extend({ sig: z.string().regex(/^0x[0-9a-fA-F]{130}$/) }).strict();
export type Rating = z.infer<typeof RatingBody> & { sig: string };

/** The rating without its signature, keys in the signed order. */
export function bodyOf(r: Rating): RatingBody {
  const b: Record<string, unknown> = { ...r };
  delete b.sig;
  return RatingBody.parse(b);
}
