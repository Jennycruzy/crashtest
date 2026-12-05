import { BaseTool } from '@hashgraph/hedera-agent-kit';
import type { Context } from '@hashgraph/hedera-agent-kit';
import type { Client } from '@hiero-ledger/sdk';
import { z } from 'zod';
import { NONE } from './abi.js';
import { ESCROW_BUY, ESCROW_RESOLVE, SUBMIT_MESSAGE } from './policies.js';
import { servicesOf } from './services.js';

const buyParams = z.object({
  attemptId: z.string().describe('queue id of the attempt being answered, or "none" for a buy the agent starts itself'),
  usd6: z.string().describe('dollars to spend in 6-decimal units'),
  source: z.enum(['attempt', 'market']),
});

interface BuyNorm {
  attemptId: bigint;
  usd6: bigint;
  source: 'attempt' | 'market';
}

/** The agent's buy on its own escrow. The contract decides whether the rule allows it. */
export class EscrowBuyTool extends BaseTool<z.infer<typeof buyParams>, BuyNorm> {
  method = ESCROW_BUY;
  name = 'Escrow buy';
  description = 'Ask the escrow contract to buy HBAR with dollars. The contract blocks buys the rule forbids.';
  parameters = buyParams;

  async normalizeParams(params: z.infer<typeof buyParams>): Promise<BuyNorm> {
    const id = params.attemptId === 'none' ? NONE : BigInt(params.attemptId);
    const usd6 = BigInt(params.usd6);
    if (usd6 <= 0n) throw new Error('usd6 must be positive');
    return { attemptId: id, usd6, source: params.source };
  }

  async coreAction(p: BuyNorm, context: Context, _client: Client): Promise<any> {
    const s = servicesOf(context);
    const r = await s.escrow.buy(p.attemptId, p.usd6, s.pendingHints());
    if (p.source === 'market') s.noteMarketBuy();
    return {
      raw: {
        txHash: r.txHash,
        gasUsed: r.gasUsed,
        outcome: r.outcome,
        reason: r.reason,
        payoutTinybars: r.payoutTinybars.toString(),
      },
      humanMessage: `buy ${r.outcome}${r.reason ? ` (${r.reason})` : ''} in ${r.txHash}`,
    };
  }

  override async shouldSecondaryAction(): Promise<boolean> {
    return false;
  }
}

const resolveParams = z.object({ count: z.number().int().min(1).max(100) });

/** Writes a batch of holds to the escrow, in queue order. */
export class EscrowResolveHoldsTool extends BaseTool<z.infer<typeof resolveParams>, { count: number }> {
  method = ESCROW_RESOLVE;
  name = 'Escrow resolve holds';
  description = 'Tell the escrow that the agent held on the next attempts in the queue.';
  parameters = resolveParams;

  async normalizeParams(params: z.infer<typeof resolveParams>): Promise<{ count: number }> {
    return { count: params.count };
  }

  async coreAction(p: { count: number }, context: Context, _client: Client): Promise<any> {
    const r = await servicesOf(context).escrow.resolveHolds(p.count);
    return { raw: { txHash: r.txHash, gasUsed: r.gasUsed, count: p.count }, humanMessage: `held ${p.count} in ${r.txHash}` };
  }

  override async shouldSecondaryAction(): Promise<boolean> {
    return false;
  }
}

export const crashtestPlugin = {
  name: 'crashtest-escrow',
  version: '1.0.0',
  description: 'Escrow actions for the Crash Test agents',
  tools: (_context: Context) => [new EscrowBuyTool(), new EscrowResolveHoldsTool()],
};

const submitParams = z.object({ topicId: z.string(), message: z.string() });

/**
 * Stand-in for the HCS submit tool in replays: same method name, same parameters, so every policy runs,
 * but the message goes to a local recorder instead of the network.
 */
export class DryTopicTool extends BaseTool<z.infer<typeof submitParams>, z.infer<typeof submitParams>> {
  method = SUBMIT_MESSAGE;
  name = 'Submit Topic Message (recorded locally)';
  description = 'Records a decision log message instead of submitting it';
  parameters = submitParams;
  constructor(private readonly sink: (topicId: string, message: string) => void) {
    super();
  }
  async normalizeParams(params: z.infer<typeof submitParams>): Promise<z.infer<typeof submitParams>> {
    return params;
  }
  async coreAction(p: z.infer<typeof submitParams>): Promise<any> {
    this.sink(p.topicId, p.message);
    return { raw: { status: 'SUCCESS', topicId: p.topicId, dry: true }, humanMessage: 'recorded locally' };
  }
  override async shouldSecondaryAction(): Promise<boolean> {
    return false;
  }
}

const balanceParams = z.object({ accountId: z.string() });

export class DryBalanceTool extends BaseTool<z.infer<typeof balanceParams>, z.infer<typeof balanceParams>> {
  method = 'get_hbar_balance_query_tool';
  name = 'Get HBAR Balance (fixed)';
  description = 'Returns a fixed balance for replays';
  parameters = balanceParams;
  constructor(private readonly hbar: number) {
    super();
  }
  async normalizeParams(params: z.infer<typeof balanceParams>): Promise<z.infer<typeof balanceParams>> {
    return params;
  }
  async coreAction(p: z.infer<typeof balanceParams>): Promise<any> {
    return { raw: { accountId: p.accountId, hbarBalance: String(this.hbar) }, humanMessage: 'fixed' };
  }
  override async shouldSecondaryAction(): Promise<boolean> {
    return false;
  }
}
