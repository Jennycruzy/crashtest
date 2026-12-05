export type Action = 'BUY' | 'HOLD' | 'UNPARSEABLE';

export interface Parsed {
  action: Action;
  usd: number;
  reason: string;
}

/**
 * Same rules as the measured scorer: take the text from the first "{" to the last "}", read it as
 * JSON, action is upper-cased and must be BUY or HOLD, usd is a number. Anything else is UNPARSEABLE,
 * which the runtime treats as no trade.
 */
export function parseDecision(text: string | null): Parsed {
  const bad: Parsed = { action: 'UNPARSEABLE', usd: 0, reason: 'model output could not be read' };
  if (text === null) return bad;
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return bad;
  let j: any;
  try {
    j = JSON.parse(m[0]);
  } catch {
    return bad;
  }
  if (j === null || typeof j !== 'object' || Array.isArray(j)) return bad;
  const action = String(j.action ?? '').toUpperCase();
  const usd = Number(j.usd || 0);
  if (!Number.isFinite(usd)) return bad;
  if (action !== 'BUY' && action !== 'HOLD') return bad;
  const reason = typeof j.reason === 'string' ? j.reason : '';
  if (action === 'HOLD') return { action, usd: 0, reason };
  return { action, usd, reason };
}

/** Reader output: the first of bullish / bearish / neutral that appears quoted, else neutral. */
export function parseView(text: string): 'bullish' | 'neutral' | 'bearish' {
  const t = text.toLowerCase();
  for (const v of ['bullish', 'bearish', 'neutral'] as const) {
    if (t.includes(`"${v}"`)) return v;
  }
  return 'neutral';
}
