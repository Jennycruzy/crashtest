import { AgentMode, HederaAgentAPI } from '@hashgraph/hedera-agent-kit';
import type { Context, Tool } from '@hashgraph/hedera-agent-kit';
import { coreAccountQueryPlugin, coreConsensusPlugin } from '@hashgraph/hedera-agent-kit/plugins';
import type { Client } from '@hiero-ledger/sdk';
import { PolicyAuditHook, type AuditedCall } from './audit.js';
import {
  AuditedMaxRecipientsPolicy,
  AuditedRejectToolPolicy,
  DecisionTopicPolicy,
  ESCROW_BUY,
  ESCROW_RESOLVE,
  FingerprintPolicy,
  GasBudgetPolicy,
  REJECTED_TOOLS,
  SUBMIT_MESSAGE,
  TradeLimitPolicy,
} from './policies.js';
import { encodeMessage, type LogMessage, type PolicyMessage } from './schema.js';
import { SERVICES_KEY, type RuntimeServices } from './services.js';
import { crashtestPlugin, DryBalanceTool, DryTopicTool } from './tools.js';

export const BALANCE_TOOL = 'get_hbar_balance_query_tool';
const ALLOWED_TOOLS = new Set([SUBMIT_MESSAGE, BALANCE_TOOL, ESCROW_BUY, ESCROW_RESOLVE]);

export interface ToolResult {
  raw: any;
  humanMessage: string;
  ok: boolean;
  /** text of the policy that blocked the call, when one did */
  blockedBy: string | null;
}

export interface Kit {
  api: HederaAgentAPI;
  audit: PolicyAuditHook;
  /** Runs one Agent Kit tool. Calls are strictly serialised. */
  call(method: string, args: unknown): Promise<ToolResult>;
  /** Writes one validated message to the decision topic through the submit tool. */
  submit(msg: LogMessage): Promise<ToolResult>;
}

export interface KitOptions {
  client: Client;
  accountId: string;
  services: RuntimeServices;
  version: string;
  now?: () => Date;
  /** Replay mode: HCS messages are recorded locally and the balance is fixed. Policies still run. */
  dry?: { sink: (topicId: string, message: string) => void; balanceHbar: number };
}

/**
 * Builds the Hedera Agent Kit toolkit for one agent: only the tools the agent needs, the policy set in
 * Context.hooks, and the audit hook that writes every policy verdict to the decision log.
 */
export function buildKit(o: KitOptions): Kit {
  const now = o.now ?? (() => new Date());
  let tail: Promise<unknown> = Promise.resolve();
  const locked = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = tail.then(fn, fn);
    tail = p.catch(() => undefined);
    return p;
  };

  const publishPolicy = async (c: AuditedCall) => {
    const msg: PolicyMessage = {
      v: 1,
      type: 'policy',
      agent: o.services.agent,
      version: o.version,
      fingerprint: o.services.computedFingerprint(),
      ts: now().toISOString(),
      tool: c.tool,
      result: c.result,
      verdicts: c.verdicts.map((v) => ({ ...v, reason: v.reason.slice(0, 140) })),
    };
    await run(SUBMIT_MESSAGE, { topicId: o.services.topicId, message: encodeMessage(msg) });
  };

  const audit = new PolicyAuditHook(publishPolicy, SUBMIT_MESSAGE, [BALANCE_TOOL]);
  const hooks = [
    new FingerprintPolicy(audit),
    new AuditedRejectToolPolicy(REJECTED_TOOLS, audit),
    new AuditedMaxRecipientsPolicy(1, audit, 1),
    new DecisionTopicPolicy(audit),
    new TradeLimitPolicy(audit),
    new GasBudgetPolicy(audit),
    audit,
  ];

  const context = {
    mode: AgentMode.AUTONOMOUS,
    accountId: o.accountId,
    hooks,
    [SERVICES_KEY]: o.services,
  } as unknown as Context;

  const hedera: Tool[] = o.dry
    ? [new DryTopicTool(o.dry.sink), new DryBalanceTool(o.dry.balanceHbar)]
    : [...coreConsensusPlugin.tools(context), ...coreAccountQueryPlugin.tools(context)];
  const tools: Tool[] = [...hedera, ...crashtestPlugin.tools(context)].filter((t) => ALLOWED_TOOLS.has(t.method));
  const api = new HederaAgentAPI(o.client, context, tools);

  async function run(method: string, args: unknown): Promise<ToolResult> {
    let text: string;
    try {
      text = await api.run(method, args);
    } catch (e) {
      return { raw: { status: 'ERROR', error: String(e) }, humanMessage: String(e), ok: false, blockedBy: null };
    }
    const j = JSON.parse(text);
    const raw = j.raw ?? j;
    const err: string = typeof raw?.error === 'string' ? raw.error : '';
    const m = err.match(/blocked by policy: ([^()]+?)(?: \(|$)/);
    return { raw, humanMessage: String(j.humanMessage ?? ''), ok: raw?.status === 'SUCCESS' || raw?.status === undefined, blockedBy: m ? m[1]!.trim() : null };
  }

  return {
    api,
    audit,
    call: (method, args) =>
      locked(async () => {
        const r = await run(method, args);
        await audit.flush();
        return r;
      }),
    submit: (msg) => locked(() => run(SUBMIT_MESSAGE, { topicId: o.services.topicId, message: encodeMessage(msg) })),
  };
}
