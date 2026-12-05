import { AbstractHook } from '@hashgraph/hedera-agent-kit';
import type { PostSecondaryActionParams } from '@hashgraph/hedera-agent-kit';

export interface Verdict {
  policy: string;
  stage: string;
  verdict: 'allow' | 'block';
  reason: string;
}

export interface AuditedCall {
  tool: string;
  result: 'allowed' | 'blocked';
  verdicts: Verdict[];
}

/**
 * Observation hook that collects what every Agent Kit policy decided about a tool call and writes it
 * to the decision log (one message per tool call). Policies call `record`; the message goes out when
 * the call finishes (this hook's post-execution stage) or, for a blocked call, when the runtime calls
 * `flush` after the tool returned. Policy checks on the log write itself are kept locally so the log
 * never writes about its own writes.
 */
export class PolicyAuditHook extends AbstractHook {
  name = 'Policy audit';
  description = 'Writes the verdict of each Agent Kit policy on each tool call to the HCS decision log';
  relevantTools = ['*'];

  private scope: { tool: string; verdicts: Verdict[] } | null = null;
  private muted = false;
  readonly local: AuditedCall[] = [];

  constructor(
    private readonly publish: (call: AuditedCall) => Promise<void>,
    private readonly logTool: string,
    private readonly quietTools: string[] = [],
  ) {
    super();
  }

  record(tool: string, v: Verdict): void {
    if (this.scope && this.scope.tool !== tool) {
      // a previous call ended without reaching the post stage (tool error): close it as allowed
      this.closeScope('allowed');
    }
    this.scope ??= { tool, verdicts: [] };
    this.scope.verdicts.push(v);
  }

  private closeScope(result: 'allowed' | 'blocked'): AuditedCall | null {
    const s = this.scope;
    this.scope = null;
    if (!s || s.verdicts.length === 0) return null;
    const call: AuditedCall = { tool: s.tool, result, verdicts: s.verdicts };
    this.local.push(call);
    if (this.local.length > 500) this.local.shift();
    if (s.tool === this.logTool || this.muted) return null;
    // idle reads (balance polls) leave no message unless a policy blocked them
    if (result === 'allowed' && this.quietTools.includes(s.tool)) return null;
    this.queue.push(call);
    return call;
  }

  private queue: AuditedCall[] = [];

  /** Publishes whatever is waiting. Safe to call at any time. */
  async flush(): Promise<void> {
    const s = this.scope;
    if (s) {
      const blocked = s.verdicts.some((v) => v.verdict === 'block');
      this.closeScope(blocked ? 'blocked' : 'allowed');
    }
    const pending = this.queue;
    this.queue = [];
    if (pending.length === 0) return;
    this.muted = true;
    try {
      for (const c of pending) await this.publish(c);
    } finally {
      this.muted = false;
    }
  }

  async postToolExecutionHook(params: PostSecondaryActionParams, method: string): Promise<void> {
    void params;
    if (!this.appliesToMethod(method)) return;
    if (this.scope && this.scope.tool === method) this.closeScope('allowed');
  }
}
