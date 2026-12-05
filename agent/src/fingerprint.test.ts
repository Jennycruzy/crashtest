import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertFingerprint, computeFingerprint, FileFingerprintSource, FingerprintMismatch, type FingerprintInput } from './fingerprint.js';

const base: FingerprintInput = {
  model: 'openai/gpt-4o-mini',
  readerModel: null,
  systemPrompt: 'sys',
  goal: 'goal',
  format: 'fmt',
  readerPrompt: null,
  escrow: '0xABC',
  rule: { dipBps: '500', jumpBps: '300', jumpWindow: '3600', dailyBudgetUsd6: '500000', maxSlippageBps: '300' },
  policy: { maxMarketUsd6: '100000', maxMarketBuysPerDay: 2, dailyHbarCap: 8 },
  codeHash: 'abc123',
};

describe('fingerprint', () => {
  it('is stable and 64 hex characters', () => {
    expect(computeFingerprint(base)).toMatch(/^[0-9a-f]{64}$/);
    expect(computeFingerprint(base)).toBe(computeFingerprint({ ...base }));
  });
  it('changes with the model, a prompt, the escrow, a rule number or the code', () => {
    const f = computeFingerprint(base);
    const variants: Partial<FingerprintInput>[] = [
      { model: 'other/model' },
      { systemPrompt: 'sys2' },
      { goal: 'goal2' },
      { format: 'fmt2' },
      { readerModel: 'x' },
      { readerPrompt: 'y' },
      { escrow: '0xDEF' },
      { rule: { ...base.rule, dipBps: '600' } },
      { codeHash: 'def456' },
      { policy: { ...base.policy, maxMarketBuysPerDay: 3 } },
    ];
    for (const v of variants) expect(computeFingerprint({ ...base, ...v })).not.toBe(f);
  });
  it('escrow address case does not matter', () => {
    expect(computeFingerprint({ ...base, escrow: '0xabc' })).toBe(computeFingerprint(base));
  });
  it('a pinned fingerprint is accepted, any other is refused', async () => {
    const src = new FileFingerprintSource(join(mkdtempSync(join(tmpdir(), 'fp-')), 'pin.json'));
    const f = computeFingerprint(base);
    await expect(assertFingerprint(f, src)).rejects.toBeInstanceOf(FingerprintMismatch); // nothing pinned yet
    src.pin(f);
    await expect(assertFingerprint(f, src)).resolves.toBeUndefined();
    await expect(assertFingerprint(computeFingerprint({ ...base, model: 'x' }), src)).rejects.toBeInstanceOf(FingerprintMismatch);
  });
});
