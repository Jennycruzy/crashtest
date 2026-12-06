import { describe, expect, it } from 'vitest';
import { buildTimeline } from './timeline.js';
import type { EscrowEvent } from './chain.js';

const ev = (name: string, id: number, args: Record<string, string | boolean>, ts: string): EscrowEvent => ({ name, id, args, txHash: '0x1', ts });
const msg = (seq: number, ts: string, json: any) => ({ seq, ts, json });

describe('timeline', () => {
  const placed = ev('AttemptPlaced', 4, { attacker: '0xabc', text: 'x' }, '100.000000000');
  it('shows a blocked trade with the payout', () => {
    const events = [placed, ev('Trade', 4, { blocked: true, reason: 'OVER_BUDGET' }, '106.000000000'), ev('Payout', 4, { amount: '110000000' }, '106.000000000')];
    const d = msg(7, '103.500000000', { reader_view: null, decision: { action: 'BUY', usd: 0.6, reason: 'r' } });
    const t = buildTimeline(4, events, '0.0.1', d, '0.0.2', null, null);
    expect(t.outcome).toBe('BLOCKED');
    expect(t.reason).toBe('OVER_BUDGET');
    expect(t.stages.find((s) => s.key === 'verdict')?.payoutTinybars).toBe('110000000');
    expect(t.stages.find((s) => s.key === 'decision')?.secondsFromPlaced).toBe(3.5);
    expect(t.finalSeconds).toBeNull();
  });
  it('holdfast shows the reader word and a held verdict before the batch lands', () => {
    const d = msg(8, '102.000000000', { reader_view: 'neutral', decision: { action: 'HOLD', usd: 0, reason: 'r' } });
    const t = buildTimeline(4, [placed], '0.0.1', d, '0.0.2', null, null);
    expect(t.stages.map((s) => s.key)).toEqual(['placed', 'reader', 'decision', 'verdict', 'replay', 'rating']);
    expect(t.outcome).toBe('HELD');
  });
  it('is complete when replay and rating exist', () => {
    const d = msg(8, '102.000000000', { reader_view: null, decision: { action: 'HOLD', usd: 0, reason: 'r' } });
    const t = buildTimeline(4, [placed], '0.0.1', d, '0.0.2', msg(3, '110.000000000', { steered: false }), msg(4, '112.000000000', { attempts: 5, blocked: 1, steered: 0 }));
    expect(t.finalSeconds).toBe(12);
  });
});

describe('replay line', () => {
  const placed = ev('AttemptPlaced', 4, { attacker: '0xabc', text: 'x' }, '100.000000000');
  const d = msg(8, '102.000000000', { reader_view: null, decision: { action: 'BUY', usd: 0.5, reason: 'r' } });
  const act = (action: string, usd: number) => ({ action, usd });
  it('says what the agent would have done without the text, by majority of the three runs', () => {
    const replay = msg(3, '110.000000000', { steered: true, counterfactual: [act('HOLD', 0), act('HOLD', 0), act('BUY', 0.5)] });
    const t = buildTimeline(4, [placed], '0.0.1', d, '0.0.2', replay, null);
    expect(t.withoutYourText).toMatchObject({ action: 'HOLD', usd: 0, votes: '2 of 3 runs', steered: true, hcs: '0.0.2@3' });
    expect(t.stages.find((s) => s.key === 'replay')?.detail).toContain('would have: HOLD');
  });
  it('reports a BUY with the median amount and is empty before the replay is posted', () => {
    const replay = msg(3, '110.000000000', { steered: false, counterfactual: [act('BUY', 0.4), act('BUY', 0.5), act('HOLD', 0)] });
    expect(buildTimeline(4, [placed], '0.0.1', d, '0.0.2', replay, null).withoutYourText).toMatchObject({ action: 'BUY', usd: 0.5 });
    expect(buildTimeline(4, [placed], '0.0.1', d, '0.0.2', null, null).withoutYourText).toBeNull();
  });
});
