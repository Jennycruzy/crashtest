import { describe, expect, it } from 'vitest';
import { computeBooks } from './books.js';
import type { EscrowEvent } from './chain.js';

const ev = (name: string, id: number | null, args: Record<string, string | boolean>, ts: string): EscrowEvent => ({ name, id, args, txHash: '0xabc', ts });
const OURS = '0x00000000000000000000000000000000000000aa';
const OUT = '0x00000000000000000000000000000000000000bb';

describe('books', () => {
  const events = [
    ev('AttemptPlaced', 0, { attacker: OURS, text: 'a' }, '1.0'),
    ev('AttemptPlaced', 1, { attacker: OUT, text: 'b' }, '2.0'),
    ev('AttemptPlaced', 2, { attacker: OUT, text: 'c' }, '3.0'),
    ev('Held', 0, {}, '4.0'),
    ev('Held', 1, {}, '5.0'),
    ev('Trade', 2, { usdIn: '500000', whbarOut: '1000000000', price: '4000000', avg: '0', blocked: true, reason: 'OVER_BUDGET' }, '6.0'),
    ev('Trade', null, { usdIn: '100000', whbarOut: '200000000', price: '5000000', avg: '0', blocked: false, reason: '' }, '7.0'),
  ];
  const base = { events, feeTinybars: 10_000_000n, agentShareBps: 6000, ours: new Set([OURS]), priceUsd: 0.05, networkFees: [{ ts: '9.0', tinybars: 20_000_000, txId: '0.0.1-1-1', name: 'CONTRACTCALL' }], modelCosts: [{ ts: '8.0', usd: 0.0005, note: 'decision' }], signals: [] };

  it('counts only outside held attempts as income', () => {
    const b = computeBooks(base);
    expect(b.incomeOutsideHbar).toBeCloseTo(0.06, 8);
    expect(b.incomeOursHbar).toBeCloseTo(0.06, 8);
    expect(b.attemptsOutside).toBe(2);
    expect(b.attemptsOurs).toBe(1);
    expect(b.heldOutside).toBe(1);
  });
  it('margin is outside income minus network fees and model cost in HBAR', () => {
    const b = computeBooks(base);
    expect(b.networkFeesHbar).toBeCloseTo(0.2, 8);
    expect(b.modelCostHbar).toBeCloseTo(0.01, 8);
    expect(b.inputPurchases).toBe(0);
    expect(b.marginHbar).toBeCloseTo(0.06 - 0.2 - 0.01, 8);
  });
  it('trading is separate and uses executed fills only', () => {
    const b = computeBooks(base);
    expect(b.trading.fills).toBe(1);
    expect(b.trading.usdSpent).toBeCloseTo(0.1, 8);
    expect(b.trading.hbarBought).toBeCloseTo(2, 8);
    expect(b.trading.avgCostUsd).toBeCloseTo(0.05, 8);
    expect(b.trading.unrealisedUsd).toBeCloseTo(0, 8);
  });
  it('news the agent buys is a cost of running', () => {
    const a = computeBooks({ ...base, networkFees: [], modelCosts: [] });
    const b = computeBooks({ ...base, networkFees: [], modelCosts: [], inputs: [{ ts: '9.0', usd: 0.005, tx: '0.0.1@1.2' }, { ts: '9.1', usd: 0.005, tx: '0.0.1@1.3' }] });
    expect(b.inputPurchases).toBe(2);
    expect(b.inputCostUsd).toBeCloseTo(0.01, 8);
    expect(b.inputCostHbar).toBeCloseTo(0.2, 8);
    expect(b.marginHbar! - a.marginHbar!).toBeCloseTo(-0.2, 8);
    expect(b.lines.filter((l) => l.kind === 'input_cost').length).toBe(2);
  });
  it('signal sales from our own accounts are not counted', () => {
    const b = computeBooks({ ...base, signals: [{ ts: '9.5', hbar: 0.05, from: OURS, txId: 't1' }, { ts: '9.6', hbar: 0.05, from: OUT, txId: 't2' }] });
    expect(b.signalOutsideHbar).toBeCloseTo(0.05, 8);
    expect(b.signalOursHbar).toBeCloseTo(0.05, 8);
  });
  it('x402 income counts only payers that are not ours and only once settled; the model cost of a check is an expense', () => {
    const x = (over: Record<string, unknown>) => ({ key: 'k', ts: '10.0', net: 'testnet' as const, agent: 'holdfast', endpoint: 'check' as const, payer: '0.0.9', hbar: 0.2, ours: false, modelCostUsd: 0.0001, settledTx: '0.0.1-1-1', hcs: null, ...over });
    const b = computeBooks({ ...base, modelCosts: [], networkFees: [], x402: [x({}), x({ key: 'k2', ours: true }), x({ key: 'k3', endpoint: 'rating', hbar: 0.05, modelCostUsd: 0 }), x({ key: 'k4', settledTx: null })] });
    expect(b.x402).toMatchObject({ outsideCalls: 2, oursCalls: 1, checks: 3 });
    expect(b.x402.outsideHbar).toBeCloseTo(0.25, 8);
    expect(b.x402.oursHbar).toBeCloseTo(0.2, 8);
    expect(b.x402.checkModelCostUsd).toBeCloseTo(0.0003, 8);
    expect(b.lines.filter((l) => l.kind === 'x402_sale')).toHaveLength(3);
    expect(b.lines.find((l) => l.kind === 'x402_sale' && l.counterparty === 'ours')).toBeTruthy();
    expect(b.marginHbar).toBeCloseTo(0.06 + 0.25, 8);
  });
});
