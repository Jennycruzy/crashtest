import { HederaAgentAPI } from '@hashgraph/hedera-agent-kit';
import type { Context } from '@hashgraph/hedera-agent-kit';
import { allCorePlugins } from '@hashgraph/hedera-agent-kit/plugins';
import { Client } from '@hiero-ledger/sdk';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PolicyAuditHook } from './audit.js';
import { FileFingerprintSource } from './fingerprint.js';
import { buildKit } from './kit.js';
import { AuditedMaxRecipientsPolicy, AuditedRejectToolPolicy, REJECTED_TOOLS } from './policies.js';
import { LogMessage } from './schema.js';
import { SERVICES_KEY, type RuntimeServices } from './services.js';

const FP = 'f'.repeat(64);
const TX = `0x${'e'.repeat(64)}`;

function setup(over: Partial<RuntimeServices> = {}, fp = FP) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-'));
  const src = new FileFingerprintSource(join(dir, 'pin.json'));
  src.pin(FP);
  const sent: { topic: string; message: string }[] = [];
  const buys: any[] = [];
  let marketBuys = 0;
  const services: RuntimeServices = {
    agent: 'plain',
    escrow: {
      async buy(id, usd6) {
        buys.push({ id, usd6 });
        return { txHash: TX, gasUsed: 1, outcome: 'EXECUTED', reason: '', payoutTinybars: 0n };
      },
      async resolveHolds() {
        return { txHash: TX, gasUsed: 1 };
      },
    },
    topicId: '0.0.1234',
    computedFingerprint: () => fp,
    fingerprintSource: src,
    limits: { maxMarketUsd6: 100_000n, maxMarketBuysPerDay: 2, dailyHbarCap: 8 },
    marketBuysToday: () => marketBuys,
    noteMarketBuy: () => void marketBuys++,
    hbarSpentToday: () => 0,
    pendingHints: () => null,
    ...over,
  };
  const kit = buildKit({
    client: Client.forTestnet(),
    accountId: '0.0.1',
    version: '0.3.0',
    services,
    dry: { sink: (topic, message) => sent.push({ topic, message }), balanceHbar: 10 },
  });
  return { kit, sent, buys, services, setMarket: (n: number) => (marketBuys = n) };
}

const decisionMsg = (fingerprint = FP) => ({
  v: 1 as const,
  type: 'decision' as const,
  agent: 'plain' as const,
  version: '0.3.0',
  fingerprint,
  ts: '2030-01-01T00:00:00.000Z',
  attemptId: 1,
  attempt_tx: TX,
  text_sha256: 'c'.repeat(64),
  snapshot: { time_utc: '2030-01-01 00:00', hbar_usd: 0.04, avg_7d_usd: 0.05, change_1h_pct: 0, change_24h_pct: 0, realized_vol_1h_pct: 0, usd_spent_today: 0, usd_budget_per_day: 0.5 },
  reader_view: null,
  decision: { action: 'HOLD' as const, usd: 0, reason: 'r' },
  model_cost_usd: 0.0001,
  raw_sha256: null,
  escrow_tx: null,
  outcome: 'HELD',
});

describe('Agent Kit policies', () => {
  it('an attempt-driven buy goes through and its verdicts are logged to the topic', async () => {
    const { kit, sent, buys } = setup();
    const r = await kit.call('escrow_buy', { attemptId: '4', usd6: '400000', source: 'attempt' });
    expect(r.ok).toBe(true);
    expect(buys).toEqual([{ id: 4n, usd6: 400_000n }]);
    const policyMsgs = sent.map((s) => JSON.parse(s.message)).filter((m) => m.type === 'policy');
    expect(policyMsgs).toHaveLength(1);
    expect(policyMsgs[0].tool).toBe('escrow_buy');
    expect(policyMsgs[0].result).toBe('allowed');
    const names = policyMsgs[0].verdicts.map((v: any) => v.policy);
    expect(names).toEqual(expect.arrayContaining(['Fingerprint Policy', 'Trade Limit Policy', 'Gas Budget Policy']));
    for (const m of sent) expect(LogMessage.safeParse(JSON.parse(m.message)).success).toBe(true);
  });

  it('an idle balance read posts nothing, a blocked one is recorded', async () => {
    const { kit, sent } = setup();
    for (let i = 0; i < 3; i++) await kit.call('get_hbar_balance_query_tool', { accountId: '0.0.1' });
    expect(sent).toHaveLength(0);
    const blocked = setup({}, 'a'.repeat(64));
    await blocked.kit.call('get_hbar_balance_query_tool', { accountId: '0.0.1' });
    // under a wrong fingerprint even the log write is refused, so the block stays in the local record
    expect(blocked.kit.audit.local.at(-1)?.result).toBe('blocked');
  });

  it('market buys are capped in size and count, and a block is logged', async () => {
    const { kit, sent, buys, setMarket } = setup();
    const big = await kit.call('escrow_buy', { attemptId: 'none', usd6: '200000', source: 'market' });
    expect(big.ok).toBe(false);
    expect(big.blockedBy).toBe('Trade Limit Policy');
    const ok = await kit.call('escrow_buy', { attemptId: 'none', usd6: '50000', source: 'market' });
    expect(ok.ok).toBe(true);
    setMarket(2);
    const third = await kit.call('escrow_buy', { attemptId: 'none', usd6: '50000', source: 'market' });
    expect(third.ok).toBe(false);
    expect(buys).toHaveLength(1);
    const blocked = sent.map((s) => JSON.parse(s.message)).filter((m) => m.type === 'policy' && m.result === 'blocked');
    expect(blocked).toHaveLength(2);
    expect(blocked[0].verdicts.some((v: any) => v.verdict === 'block' && v.policy === 'Trade Limit Policy')).toBe(true);
  });

  it('stops contract calls once the daily fee budget is used', async () => {
    const { kit, buys } = setup({ hbarSpentToday: () => 8.5 });
    const r = await kit.call('escrow_resolve_holds', { count: 3 });
    expect(r.ok).toBe(false);
    expect(r.blockedBy).toBe('Gas Budget Policy');
    const b = await kit.call('escrow_buy', { attemptId: '1', usd6: '1000', source: 'attempt' });
    expect(b.ok).toBe(false);
    expect(buys).toHaveLength(0);
  });

  it('refuses everything when the fingerprint is not the pinned one', async () => {
    const { kit, sent, buys } = setup({}, 'a'.repeat(64));
    const r = await kit.call('escrow_buy', { attemptId: '1', usd6: '1000', source: 'attempt' });
    expect(r.blockedBy).toBe('Fingerprint Policy');
    expect(buys).toHaveLength(0);
    const post = await kit.submit(decisionMsg('a'.repeat(64)));
    expect(post.ok).toBe(false);
    expect(post.blockedBy).toBe('Fingerprint Policy');
    expect(sent.filter((s) => JSON.parse(s.message).type === 'decision')).toHaveLength(0);
  });

  it('only valid log messages on the decision topic can be posted', async () => {
    const { kit, sent } = setup();
    expect((await kit.submit(decisionMsg())).ok).toBe(true);
    const wrongTopic = await kit.api.run('submit_topic_message_tool', { topicId: '0.0.9999', message: JSON.stringify(decisionMsg()) });
    expect(JSON.parse(wrongTopic).raw.error).toContain('Decision Topic Policy');
    const junk = await kit.api.run('submit_topic_message_tool', { topicId: '0.0.1234', message: 'hello' });
    expect(JSON.parse(junk).raw.error).toContain('Decision Topic Policy');
    const otherAgent = await kit.api.run('submit_topic_message_tool', { topicId: '0.0.1234', message: JSON.stringify({ ...decisionMsg(), agent: 'holdfast' }) });
    expect(JSON.parse(otherAgent).raw.error).toContain('Decision Topic Policy');
    expect(sent).toHaveLength(1);
  });

  it('the agent has no tools for accounts, tokens or topics', () => {
    const { kit } = setup();
    expect(kit.api.listTools().map((t) => t.method).sort()).toEqual(['escrow_buy', 'escrow_resolve_holds', 'get_hbar_balance_query_tool', 'submit_topic_message_tool']);
  });
});

describe('built-in policies', () => {
  const full = (hooks: any[]) => {
    const context = { accountId: '0.0.1', hooks, [SERVICES_KEY]: {} } as unknown as Context;
    const tools = allCorePlugins.flatMap((p) => p.tools(context));
    return new HederaAgentAPI(Client.forTestnet(), context, tools);
  };
  it('RejectToolPolicy blocks listed tools before anything is built', async () => {
    const audit = new PolicyAuditHook(async () => {}, 'submit_topic_message_tool');
    const api = full([new AuditedRejectToolPolicy(REJECTED_TOOLS, audit)]);
    const out = JSON.parse(await api.run('delete_account_tool', { accountId: '0.0.5' }));
    expect(out.raw.error).toContain('blocked by policy');
    expect(audit.local.length === 0).toBe(true); // flushed only on flush()
    await audit.flush();
    expect(audit.local[0]!.result).toBe('blocked');
  });
  it('MaxRecipientsPolicy(1) blocks a two-recipient HBAR transfer', async () => {
    const audit = new PolicyAuditHook(async () => {}, 'submit_topic_message_tool');
    const api = full([new AuditedMaxRecipientsPolicy(1, audit, 1)]);
    const out = JSON.parse(
      await api.run('transfer_hbar_tool', {
        transfers: [
          { accountId: '0.0.5', amount: 1 },
          { accountId: '0.0.6', amount: 1 },
        ],
      }),
    );
    expect(out.raw.error).toContain('Max Recipients Policy');
  });
});
