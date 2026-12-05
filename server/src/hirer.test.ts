import { describe, expect, it } from 'vitest';
import { AgentAccountsMcp } from './agentaccount.js';
import { quoteFor, SalesLog } from './hirer.js';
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
