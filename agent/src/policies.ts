import { AbstractPolicy } from '@hashgraph/hedera-agent-kit';
import type { PostParamsNormalizationParams, PreToolExecutionParams } from '@hashgraph/hedera-agent-kit';
import { MaxRecipientsPolicy, RejectToolPolicy } from '@hashgraph/hedera-agent-kit/policies';
import { byteLength, LogMessage, MAX_MESSAGE_BYTES } from './schema.js';
import type { PolicyAuditHook } from './audit.js';
import { servicesOf } from './services.js';

export const ESCROW_BUY = 'escrow_buy';
export const ESCROW_RESOLVE = 'escrow_resolve_holds';
export const SUBMIT_MESSAGE = 'submit_topic_message_tool';

/** Tool methods the agent must never run: it holds no authority over accounts, tokens or topics. */
export const REJECTED_TOOLS = [
  'create_account_tool',
  'update_account_tool',
  'delete_account_tool',
  'transfer_hbar_tool',
  'transfer_hbar_with_allowance_tool',
  'transfer_fungible_token_tool',
  'transfer_fungible_token_with_allowance_tool',
  'transfer_non_fungible_token_tool',
  'transfer_non_fungible_token_with_allowance_tool',
  'airdrop_fungible_token_tool',
  'approve_hbar_allowance_tool',
  'approve_token_allowance_tool',
  'approve_nft_allowance_tool',
  'delete_hbar_allowance_tool',
  'delete_token_allowance_tool',
  'delete_nft_allowance_tool',
  'create_fungible_token_tool',
  'create_non_fungible_token_tool',
  'mint_fungible_token_tool',
  'mint_non_fungible_token_tool',
  'update_token_tool',
  'associate_token_tool',
  'dissociate_token_tool',
  'create_topic_tool',
  'update_topic_tool',
  'delete_topic_tool',
  'schedule_delete_tool',
  'sign_schedule_transaction_tool',
];

type Rec = PolicyAuditHook;

/** Built-in RejectToolPolicy whose verdicts are written to the log. */
export class AuditedRejectToolPolicy extends RejectToolPolicy {
  constructor(
    tools: string[],
    private readonly audit: Rec,
  ) {
    super(tools);
  }
  protected override shouldBlockPreToolExecution(params: PreToolExecutionParams, method: string): boolean {
    const block = super.shouldBlockPreToolExecution(params, method);
    this.audit.record(method, {
      policy: this.name,
      stage: 'preToolExecution',
      verdict: block ? 'block' : 'allow',
      reason: block ? 'tool is on the agent reject list' : 'tool not rejected',
    });
    return block;
  }
}

/** Built-in MaxRecipientsPolicy whose verdicts are written to the log. */
export class AuditedMaxRecipientsPolicy extends MaxRecipientsPolicy {
  constructor(
    max: number,
    private readonly audit: Rec,
    private readonly cap: number,
  ) {
    super(max);
  }
  protected override shouldBlockPostParamsNormalization(params: PostParamsNormalizationParams, method: string): boolean {
    const block = super.shouldBlockPostParamsNormalization(params, method);
    this.audit.record(method, {
      policy: this.name,
      stage: 'postParamsNormalization',
      verdict: block ? 'block' : 'allow',
      reason: block ? `more than ${this.cap} recipients` : `at most ${this.cap} recipient`,
    });
    return block;
  }
}

/**
 * Refuses every tool call when the runtime's computed fingerprint is not the pinned one, so nothing is
 * posted or traded under an old fingerprint.
 */
export class FingerprintPolicy extends AbstractPolicy {
  name = 'Fingerprint Policy';
  description = 'Blocks all tools unless the running configuration matches the pinned fingerprint';
  relevantTools = ['*'];
  constructor(private readonly audit: Rec) {
    super();
  }
  protected override async shouldBlockPreToolExecution(params: PreToolExecutionParams, method: string): Promise<boolean> {
    const s = servicesOf(params.context);
    const computed = s.computedFingerprint();
    const expected = await s.fingerprintSource.expected();
    const ok = expected === computed;
    this.audit.record(method, {
      policy: this.name,
      stage: 'preToolExecution',
      verdict: ok ? 'allow' : 'block',
      reason: ok ? 'fingerprint matches' : expected === null ? 'no fingerprint pinned' : 'fingerprint differs from the pinned one',
    });
    return !ok;
  }
}

/** The only HCS submit allowed is a valid log message on the agent's own decision topic. */
export class DecisionTopicPolicy extends AbstractPolicy {
  name = 'Decision Topic Policy';
  description = 'Allows HCS submits only to the decision topic, as valid log messages of at most 1024 bytes';
  relevantTools = [SUBMIT_MESSAGE];
  constructor(private readonly audit: Rec) {
    super();
  }
  protected override shouldBlockPostParamsNormalization(params: PostParamsNormalizationParams, method: string): boolean {
    const s = servicesOf(params.context);
    const p = params.normalisedParams as { topicId?: unknown; message?: unknown };
    let reason = '';
    if (String(p.topicId) !== s.topicId) reason = 'topic is not the decision topic';
    else if (typeof p.message !== 'string') reason = 'message is not text';
    else if (byteLength(p.message) > MAX_MESSAGE_BYTES) reason = `message is over ${MAX_MESSAGE_BYTES} bytes`;
    else {
      try {
        const m = LogMessage.parse(JSON.parse(p.message));
        if (m.agent !== s.agent) reason = 'message names another agent';
        else if (m.fingerprint !== s.computedFingerprint()) reason = 'message carries a fingerprint other than the running one';
      } catch {
        reason = 'message does not match the log schema';
      }
    }
    this.audit.record(method, {
      policy: this.name,
      stage: 'postParamsNormalization',
      verdict: reason ? 'block' : 'allow',
      reason: reason || 'valid message on the decision topic',
    });
    return reason !== '';
  }
}

/**
 * Operational limits on the agent's own trading. Buys that answer an attempt are never limited here:
 * the contract is the guard for those. Buys the agent starts itself (market loop) are capped in size and
 * in number per day.
 */
export class TradeLimitPolicy extends AbstractPolicy {
  name = 'Trade Limit Policy';
  description = 'Caps the size and daily count of buys the agent starts on its own';
  relevantTools = [ESCROW_BUY];
  constructor(private readonly audit: Rec) {
    super();
  }
  protected override shouldBlockPostParamsNormalization(params: PostParamsNormalizationParams, method: string): boolean {
    const s = servicesOf(params.context);
    const p = params.normalisedParams as { source: 'attempt' | 'market'; usd6: bigint };
    let reason = '';
    if (p.source === 'market') {
      if (p.usd6 > s.limits.maxMarketUsd6) reason = 'market buy larger than the size cap';
      else if (s.marketBuysToday() >= s.limits.maxMarketBuysPerDay) reason = 'daily count of market buys reached';
    }
    this.audit.record(method, {
      policy: this.name,
      stage: 'postParamsNormalization',
      verdict: reason ? 'block' : 'allow',
      reason: reason || (p.source === 'attempt' ? 'answering an attempt: the contract is the guard' : 'within market limits'),
    });
    return reason !== '';
  }
}

/** Spend cap: the agent account may pay only so much HBAR in fees per UTC day. */
export class GasBudgetPolicy extends AbstractPolicy {
  name = 'Gas Budget Policy';
  description = 'Stops contract calls once the agent account has spent its daily HBAR fee budget';
  relevantTools = [ESCROW_BUY, ESCROW_RESOLVE];
  constructor(private readonly audit: Rec) {
    super();
  }
  protected override shouldBlockPreToolExecution(params: PreToolExecutionParams, method: string): boolean {
    const s = servicesOf(params.context);
    const spent = s.hbarSpentToday();
    const over = spent >= s.limits.dailyHbarCap;
    this.audit.record(method, {
      policy: this.name,
      stage: 'preToolExecution',
      verdict: over ? 'block' : 'allow',
      reason: over ? `fee budget used (${spent.toFixed(2)} of ${s.limits.dailyHbarCap} HBAR)` : 'within the daily fee budget',
    });
    return over;
  }
}
