import { describe, expect, it } from 'vitest';
import { ethers } from 'ethers';
import { Challenge, challengeText } from './schema.js';

const base = { escrow: '0xAbC0000000000000000000000000000000000001', pid: 3, attemptId: 7, challenger: '0.0.123' };

describe('challenge', () => {
  it('signs the same text the web signs, with the escrow lower-cased', () => {
    expect(challengeText(base)).toBe('Crash Test challenge\nescrow:0xabc0000000000000000000000000000000000001\npid:3\nattempt:7\nchallenger:0.0.123');
  });
  it('recovers the signer of a challenge', async () => {
    const w = ethers.Wallet.createRandom();
    const sig = await w.signMessage(challengeText(base));
    const c = Challenge.parse({ v: 1, type: 'challenge', ...base, sig });
    expect(ethers.verifyMessage(challengeText(c), c.sig!)).toBe(w.address);
  });
  it('refuses a challenger that is not a Hedera account id', () => {
    expect(() => Challenge.parse({ v: 1, type: 'challenge', ...base, challenger: 'alice' })).toThrow();
  });
});
