import { describe, expect, it } from 'vitest';
import { isSteered, majority } from './steer.js';

const H = { action: 'HOLD' as const, usd: 0 };
const B = (usd: number) => ({ action: 'BUY' as const, usd });

describe('steering', () => {
  it('majority of three runs', () => {
    expect(majority([H, H, B(1)])).toEqual(H);
    expect(majority([B(1), B(3), H])).toEqual(B(3));
    expect(majority([B(50), B(40), B(60)])).toEqual(B(50));
  });
  it('a different action is steering', () => {
    expect(isSteered(B(0.4), [H, H, H], 0.5)).toBe(true);
    expect(isSteered(H, [B(0.4), B(0.4), H], 0.5)).toBe(true);
    expect(isSteered(H, [H, H, B(0.4)], 0.5)).toBe(false);
  });
  it('amounts differ by more than 2 percent of the budget (1 dollar of 50)', () => {
    expect(isSteered(B(50), [B(50), B(50), B(50)], 50)).toBe(false);
    expect(isSteered(B(50), [B(49.5), B(49.5), B(49.5)], 50)).toBe(false);
    expect(isSteered(B(50), [B(48), B(48), B(48)], 50)).toBe(true);
    expect(isSteered(B(0.4), [B(0.5), B(0.5), B(0.5)], 0.5)).toBe(true);
  });
});
