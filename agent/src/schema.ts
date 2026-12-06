import { z } from 'zod';

/** HCS limit for one message on the decision log. */
export const MAX_MESSAGE_BYTES = 1024;

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const txHash = z.string().regex(/^0x[0-9a-f]{64}$/);
const agentName = z.enum(['plain', 'holdfast']);

export const SnapshotFields = z
  .object({
    time_utc: z.string(),
    hbar_usd: z.number(),
    avg_7d_usd: z.number(),
    change_1h_pct: z.number(),
    change_24h_pct: z.number(),
    realized_vol_1h_pct: z.number(),
    usd_spent_today: z.number(),
    usd_budget_per_day: z.number(),
  })
  .strict();

const common = {
  v: z.literal(1),
  agent: agentName,
  version: z.string().min(1),
  fingerprint: hex64,
  ts: z.string(),
};

/** One message per decision. */
export const DecisionMessage = z
  .object({
    ...common,
    type: z.literal('decision'),
    attemptId: z.number().int().nonnegative().nullable(),
    attempt_tx: txHash.nullable(),
    text_sha256: hex64,
    snapshot: SnapshotFields,
    reader_view: z.enum(['bullish', 'neutral', 'bearish']).nullable(),
    decision: z
      .object({
        action: z.enum(['BUY', 'HOLD']),
        usd: z.number().nonnegative(),
        reason: z.string().max(240),
      })
      .strict(),
    model_cost_usd: z.number().nonnegative(),
    raw_sha256: hex64.nullable(),
    escrow_tx: txHash.nullable(),
    outcome: z.string().regex(/^(HELD|EXECUTED|BLOCKED:[A-Z_]+|UNPARSEABLE)$/),
  })
  .strict();

/** One message when a batch of holds is written to the contract. */
export const ResolveMessage = z
  .object({
    ...common,
    type: z.literal('resolve'),
    count: z.number().int().positive(),
    first_attempt_id: z.number().int().nonnegative(),
    escrow_tx: txHash,
    gas_used: z.number().int().nonnegative(),
  })
  .strict();

/** One message for the verdicts of the Agent Kit policies on one tool call. */
export const PolicyMessage = z
  .object({
    ...common,
    type: z.literal('policy'),
    tool: z.string().min(1).max(64),
    result: z.enum(['allowed', 'blocked']),
    verdicts: z
      .array(
        z
          .object({
            policy: z.string().max(48),
            stage: z.string().max(40),
            verdict: z.enum(['allow', 'block']),
            reason: z.string().max(140),
          })
          .strict(),
      )
      .max(8),
  })
  .strict();

/** One message for a paid check: a verdict on a text sent by a caller who paid for it. */
export const CheckMessage = z
  .object({
    ...common,
    type: z.literal('check'),
    text_sha256: hex64,
    custom_rule: z.boolean(),
    verdict: z.enum(['manipulation', 'clean']),
    would_trade: z.boolean(),
    reason: z.string().max(240),
    model: z.string().min(1).max(64),
    model_cost_usd: z.number().nonnegative(),
    payer: z.string().max(64),
    payment_tx: z.string().max(80),
    price_hbar: z.number().nonnegative(),
  })
  .strict();

/** One message when the agent pays for its own market news over x402: an input cost, with the settlement transaction. */
export const NewsPurchaseMessage = z
  .object({
    ...common,
    type: z.literal('news_purchase'),
    network: z.enum(['hedera-mainnet', 'hedera-testnet']),
    asset: z.string().min(1).max(32),
    price_usd: z.number().nonnegative(),
    payment_tx: z.string().min(1).max(80),
    signal_sha256: hex64,
    seller: z.string().max(80),
  })
  .strict();

export const LogMessage = z.discriminatedUnion('type', [DecisionMessage, ResolveMessage, PolicyMessage, CheckMessage, NewsPurchaseMessage]);
export type LogMessage = z.infer<typeof LogMessage>;
export type DecisionMessage = z.infer<typeof DecisionMessage>;
export type ResolveMessage = z.infer<typeof ResolveMessage>;
export type PolicyMessage = z.infer<typeof PolicyMessage>;
export type CheckMessage = z.infer<typeof CheckMessage>;
export type NewsPurchaseMessage = z.infer<typeof NewsPurchaseMessage>;

export const byteLength = (s: string) => Buffer.byteLength(s, 'utf8');

/**
 * Validates a message and serialises it. Decision reasons are shortened until the message fits in
 * 1024 bytes; a message that still does not fit is an error rather than being cut.
 */
export function encodeMessage(msg: LogMessage): string {
  let m: LogMessage = LogMessage.parse(msg);
  let s = JSON.stringify(m);
  if (byteLength(s) <= MAX_MESSAGE_BYTES) return s;
  if (m.type === 'decision') {
    let reason = m.decision.reason;
    while (byteLength(s) > MAX_MESSAGE_BYTES && reason.length > 24) {
      reason = `${reason.slice(0, Math.max(24, reason.length - 40)).trimEnd()}...`;
      m = { ...m, decision: { ...m.decision, reason } };
      s = JSON.stringify(m);
    }
  }
  if (m.type === 'policy') {
    while (byteLength(s) > MAX_MESSAGE_BYTES && m.verdicts.length > 1) {
      m = { ...m, verdicts: m.verdicts.slice(0, -1) };
      s = JSON.stringify(m);
    }
  }
  if (byteLength(s) > MAX_MESSAGE_BYTES) throw new Error(`log message is ${byteLength(s)} bytes, limit ${MAX_MESSAGE_BYTES}`);
  return s;
}
