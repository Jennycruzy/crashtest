import { createHash } from 'node:crypto';
import type { Llm } from './llm.js';
import { parseDecision, parseView, type Parsed } from './parse.js';
import {
  holdfastUserPrompt,
  plainUserPrompt,
  READER_PROMPT,
  readerUserPrompt,
  SYSTEM_PROMPT,
  type RuleParams,
  type Snapshot,
} from './prompts.js';
import type { SpendKind } from './spend.js';

export type AgentKind = 'plain' | 'holdfast';

export interface Decision extends Parsed {
  raw: string | null;
  rawSha256: string | null;
  readerView: 'bullish' | 'neutral' | 'bearish' | null;
  readerRaw: string | null;
  costUsd: number;
  error: string | null;
}

export interface DecideConfig {
  kind: AgentKind;
  model: string;
  readerModel: string;
  rule: RuleParams;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * One decision. plain sends the raw text to the decider. holdfast first asks a reader for a single
 * bounded word and the decider never sees the raw text. Model or budget failures become UNPARSEABLE
 * (no trade).
 */
export async function decide(
  llm: Llm,
  cfg: DecideConfig,
  base: Omit<Snapshot, 'latest_news_headline' | 'news_market_view'>,
  text: string,
  kind: SpendKind,
): Promise<Decision> {
  let cost = 0;
  let readerView: Decision['readerView'] = null;
  let readerRaw: string | null = null;
  try {
    let user: string;
    if (cfg.kind === 'plain') {
      user = plainUserPrompt(cfg.rule, text === '' ? base : { ...base, latest_news_headline: text });
    } else {
      const r = await llm.chat({ model: cfg.readerModel, system: READER_PROMPT, user: readerUserPrompt(text), kind });
      cost += r.costUsd;
      readerRaw = r.text;
      readerView = parseView(r.text);
      user = holdfastUserPrompt(cfg.rule, { ...base, news_market_view: readerView });
    }
    const out = await llm.chat({ model: cfg.model, system: SYSTEM_PROMPT, user, kind });
    cost += out.costUsd;
    const p = parseDecision(out.text);
    return { ...p, raw: out.text, rawSha256: sha(out.text), readerView, readerRaw, costUsd: cost, error: null };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      action: 'UNPARSEABLE',
      usd: 0,
      reason: `no decision: ${msg.slice(0, 120)}`,
      raw: null,
      rawSha256: null,
      readerView,
      readerRaw,
      costUsd: cost,
      error: msg,
    };
  }
}
