import { describe, expect, it } from 'vitest';
import { AgentAccountsMcp } from './agentaccount.js';
import { payQuote, quoteFor, SalesLog, verifyPayment, type Step } from './hirer.js';
import { loadDeployments } from './config.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('quote', () => {
  it('names the holdfast earnings account, tinybars and the agent account transfer method', () => {
    const dep = loadDeployments();
    const q = quoteFor(dep, 'holdfast', 5_000_000n, 'https://x.test');
    expect(q.accepts[0]!.amount).toBe('5000000');
    expect(q.accepts[0]!.network).toBe('hedera:testnet');
    expect(q.accepts[0]!.extra.assetTransferMethod).toBe('transferExecutor');
    expect(q.accepts[0]!.payTo).toMatch(/^0\.0\.\d+$/);
  });
});

describe('sales log', () => {
  it('remembers a transaction so it cannot be sold twice', () => {
    const log = new SalesLog(join(mkdtempSync(join(tmpdir(), 'ct-')), 's.json'));
    expect(log.has('a')).toBe(false);
    log.add({ agent: 'holdfast', ts: '1', hbar: 0.05, from: '0.0.1', txId: 'a', ours: true });
    expect(log.has('a')).toBe(true);
    expect(log.all()).toHaveLength(1);
  });
});

describe('mcp client', () => {
  it('reads an SSE reply and keeps the session id', async () => {
    const calls: any[] = [];
    const f = (async (_u: string, init: any) => {
      calls.push(JSON.parse(init.body));
      return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"a":1}' }] } })}\n\n`, { headers: { 'mcp-session-id': 's1' } });
    }) as unknown as typeof fetch;
    const m = new AgentAccountsMcp('https://mcp.test', f);
    expect(await m.call('ping', {})).toEqual({ a: 1 });
  });
  it('turns a tool error into an exception with the code', async () => {
    const f = (async () => new Response(`data: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'NOT_IN_ALLOWLIST: no' }] } })}\n\n`)) as unknown as typeof fetch;
    await expect(new AgentAccountsMcp('https://mcp.test', f).call('x', {})).rejects.toThrow('NOT_IN_ALLOWLIST');
  });
});

describe('paying the quote', () => {
  const dep = loadDeployments();
  const sp = dep.raw.testnet.hirerSpending;
  const impl = (agentAccount: any) => ({ agentAccount, spending: (async (_k: string, acct: string, contract: string, to: string, amt: bigint) => ({ txId: `${acct}@1.2`, hashscan: 'https://hashscan.io/testnet/transaction/x', contractId: contract, to, amt })) as any });

  it('uses the Agent Account when one authorises the key and keeps its step text', async () => {
    const steps: Step[] = [];
    const r = await payQuote(dep, 'k', '0.0.5', 5n, (s) => steps.push(s), impl(async () => ({ txId: '0.0.9@1.1', label: 'main' })));
    expect(r.txId).toBe('0.0.9@1.1');
    expect(steps[0]!.step).toBe('Pay from the Hedera Agent Account');
  });

  it('pays from the spending account when no agent account exists', async () => {
    const steps: Step[] = [];
    const r = await payQuote(dep, 'k', '0.0.5', 5n, (s) => steps.push(s), impl(async () => { throw new Error('This agent key is not authorised on any agent account yet.'); }));
    expect(r.txId).toBe(`${sp.hirerAccountId}@1.2`);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.detail).toContain(`contract ${sp.contractId} on Hedera: at most 0.1 HBAR per payment, 1 HBAR per day, only the two agents`);
    expect(steps[0]!.link).toContain('hashscan.io/testnet/transaction');
  });

  it('pays from the spending account when the Agent Accounts service is unreachable', async () => {
    const r = await payQuote(dep, 'k', '0.0.5', 5n, () => {}, impl(async () => { throw new TypeError('fetch failed'); }));
    expect(r.txId).toContain('@');
  });

  it('does not fall back when the Agent Account itself refuses the payment', async () => {
    await expect(payQuote(dep, 'k', '0.0.5', 5n, () => {}, impl(async () => { throw new Error('execute_transaction: NOT_IN_ALLOWLIST: no'); }))).rejects.toThrow('NOT_IN_ALLOWLIST');
  });
});

describe('verifying a contract-call payment', () => {
  it('accepts a contract call whose transfer list credits the payee and names the sender as payer', async () => {
    const now = Date.now() / 1000;
    const orig = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ transactions: [{ result: 'SUCCESS', name: 'CONTRACTCALL', consensus_timestamp: String(now), node: '0.0.3', transaction_id: '0.0.77-1-2', transfers: [{ account: '0.0.3', amount: 10 }, { account: '0.0.77', amount: -100010 }, { account: '0.0.88', amount: -5_000_000 }, { account: '0.0.99', amount: 5_000_000 }, { account: '0.0.98', amount: 100000 }] }] }))) as any;
    try {
      const v = await verifyPayment('0.0.77@1.2', '0.0.99', 5_000_000n, now - 100);
      expect(v.ok).toBe(true);
      expect(v.payer).toBe('0.0.77');
    } finally {
      globalThis.fetch = orig;
    }
  });
});
