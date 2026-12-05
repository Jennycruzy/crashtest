import { SpendGuard, type SpendKind } from './spend.js';

export interface ChatResult {
  text: string;
  costUsd: number;
}

export interface Llm {
  chat(args: { model: string; system: string; user: string; kind: SpendKind }): Promise<ChatResult>;
}

export interface OpenRouterOptions {
  apiKey: string;
  guard: SpendGuard;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
  baseUrl?: string;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * OpenRouter chat client. temperature is left unset (as measured), max_tokens 2000, usage accounting on,
 * 60 s timeout and 3 retries. Every response's usage.cost goes to the spend guard.
 */
export class OpenRouter implements Llm {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly baseUrl: string;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: OpenRouterOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.timeoutMs = o.timeoutMs ?? 60_000;
    this.retries = o.retries ?? 3;
    this.baseUrl = o.baseUrl ?? 'https://openrouter.ai/api/v1';
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async chat(args: { model: string; system: string; user: string; kind: SpendKind }): Promise<ChatResult> {
    const body = {
      model: args.model,
      messages: [
        { role: 'system', content: args.system },
        { role: 'user', content: args.user },
      ],
      max_tokens: 2000,
      usage: { include: true },
    };
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      this.o.guard.check(args.kind);
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
        let res: Response;
        try {
          res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${this.o.apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: ctl.signal,
          });
        } finally {
          clearTimeout(timer);
        }
        if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}`);
        const d: any = await res.json();
        const cost = Number(d?.usage?.cost ?? 0) || 0;
        this.o.guard.record(args.kind, cost);
        const text = d?.choices?.[0]?.message?.content;
        if (typeof text !== 'string') throw new Error('OpenRouter returned no text');
        return { text, costUsd: cost };
      } catch (e) {
        lastErr = e;
        if (attempt < this.retries) await this.sleep(2000 + attempt * 3000);
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  /** Remaining provider credit in USD, or null when the key has no limit or the call fails. */
  async keyRemaining(): Promise<number | null> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/key`, { headers: { Authorization: `Bearer ${this.o.apiKey}` } });
      if (!res.ok) return null;
      const d: any = await res.json();
      const r = d?.data?.limit_remaining;
      return typeof r === 'number' ? r : null;
    } catch {
      return null;
    }
  }
}
