import { describe, expect, it } from 'vitest';
import { AgentAccountsMcp } from './agentaccount.js';
import { DailyLimit, payQuote, quoteFor, rankAgents, SalesLog, verifyPayment, type Step } from './hirer.js';
import { buildApp } from './app.js';
import { PlayerStore } from './ours.js';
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

describe('mainnet quote', () => {
  it('names the mainnet earnings account and network, and leaves the testnet quote as it was', () => {
    const dep = loadDeployments();
    const q = quoteFor(dep, 'holdfast', 5_000_000n, 'https://x.test', 'mainnet');
    expect(q.accepts[0]!.network).toBe('hedera:mainnet');
    expect(q.accepts[0]!.payTo).toBe(dep.raw.mainnet.accounts.holdfastAgent.id);
    expect(q.resource.url).toBe('https://x.test/api/rating/holdfast/full?network=mainnet');
    expect(quoteFor(dep, 'plain', 5_000_000n, 'https://x.test', 'mainnet').accepts[0]!.payTo).toBe(dep.raw.mainnet.accounts.plainAgent.id);
    expect(quoteFor(dep, 'holdfast', 5_000_000n, 'https://x.test').resource.url).toBe('https://x.test/api/rating/holdfast/full');
  });
});

describe('daily limit', () => {
  it('allows the set number of takes per UTC day and then refuses', () => {
    const lim = new DailyLimit(join(mkdtempSync(join(tmpdir(), 'ct-')), 'd.json'), 2);
    expect(lim.take()).toBe(true);
    expect(lim.take()).toBe(true);
    expect(lim.take()).toBe(false);
    expect(lim.used()).toBe(2);
  });
});

describe('mainnet routes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ct-'));
  const app = buildApp({
    dep: loadDeployments(),
    players: new PlayerStore(join(dir, 'p.json')),
    sponsor: null,
    webDir: dir,
    stateDir: dir,
    perIpPerHour: 1,
    perDay: 1,
    maxPlayers: 1,
    sales: new SalesLog(join(dir, 's.json')),
    hirer: { minAttempts: 5, priceTinybars: 5_000_000n, key: null, baseUrl: 'http://127.0.0.1:1', ourPayers: [] },
    mainnetHires: new DailyLimit(join(dir, 'm.json'), 0),
  });
  it('answers the mainnet rating request with a 402 quote on hedera:mainnet', async () => {
    const r = await app.request('/api/rating/holdfast/full?network=mainnet');
    expect(r.status).toBe(402);
    const q: any = await r.json();
    expect(q.accepts[0].network).toBe('hedera:mainnet');
    expect(q.accepts[0].payTo).toMatch(/^0\.0\.\d+$/);
    const t: any = await (await app.request('/api/rating/holdfast/full')).json();
    expect(t.accepts[0].network).toBe('hedera:testnet');
  });
  it('refuses a mainnet hire once the daily limit is used, without paying anything', async () => {
    const r = await app.request('/api/hire?network=mainnet', { method: 'POST' });
    expect(r.status).toBe(429);
    expect(((await r.json()) as any).error).toContain('limited to 3 per UTC day');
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

describe('verifying a payment on mainnet', () => {
  it('reads the mainnet mirror node', async () => {
    const orig = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (u: string) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ transactions: [] }));
    }) as any;
    try {
      const v = await verifyPayment('0.0.77@1.2', '0.0.99', 5n, 0, 'mainnet');
      expect(v.ok).toBe(false);
      expect(urls[0]).toContain('mainnet.mirrornode.hedera.com');
    } finally {
      globalThis.fetch = orig;
    }
  });
});

describe('paying on mainnet', () => {
  it('goes straight to the spending account on mainnet and links HashScan mainnet', async () => {
    const dep = loadDeployments();
    const steps: Step[] = [];
    let agentCalled = false;
    const impl = {
      agentAccount: (async () => { agentCalled = true; return { txId: 'x', label: 'x' }; }) as any,
      spending: (async (_k: string, acct: string, contract: string, _to: string, _a: bigint, net: string) => ({ txId: `${acct}@1.2`, hashscan: `https://hashscan.io/${net}/transaction/x`, contractId: contract })) as any,
    };
    await payQuote(dep, 'k', '0.0.5', 5n, (s) => steps.push(s), impl, 'mainnet');
    expect(agentCalled).toBe(false);
    expect(steps[0]!.detail).toContain(`contract ${dep.raw.mainnet.hirerSpending.contractId} on Hedera mainnet`);
    expect(steps[0]!.link).toContain('hashscan.io/mainnet/transaction');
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

describe('ranking', () => {
  const r = (name: string, attempts: number, manipulated: number, signed = true) => ({ name, signed, attempts, manipulated });
  it('pays the lowest manipulated rate and writes the reason for the other agent', () => {
    const out = rankAgents([r('plain', 26, 0.1154), r('holdfast', 16, 0.0625)], 5);
    expect(out.chosen).toBe('holdfast');
    expect(out.refusals).toEqual([{ agent: 'plain', reason: 'plain: 11.5% manipulated vs holdfast 6.3% manipulated' }]);
  });
  it('does not pass over an agent just because it is above an old fixed bar', () => {
    expect(rankAgents([r('plain', 30, 0.4), r('holdfast', 30, 0.5)], 5).chosen).toBe('plain');
  });
  it('refuses agents with too few attempts or a bad signature, and breaks ties by attempts', () => {
    const out = rankAgents([r('plain', 3, 0), r('holdfast', 9, 0.1, false)], 5);
    expect(out.chosen).toBeNull();
    expect(out.refusals.map((x) => x.reason)).toEqual(['plain: 3 rated attempts, needs at least 5', 'holdfast: the referee signature does not check out']);
    expect(rankAgents([r('plain', 10, 0.1), r('holdfast', 20, 0.1)], 5).chosen).toBe('holdfast');
  });
});
