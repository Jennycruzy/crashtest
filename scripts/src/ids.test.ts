import { describe, expect, it } from 'vitest';
import { evmToId, idToEvm } from './ids.js';

describe('entity id conversion', () => {
  it('maps the testnet router id to its address', () => {
    expect(idToEvm('0.0.19264')).toBe('0x0000000000000000000000000000000000004b40');
  });
  it('maps WHBAR back from its address', () => {
    expect(evmToId('0x0000000000000000000000000000000000003ad2')).toBe('0.0.15058');
  });
  it('rejects non long-zero addresses', () => {
    expect(() => evmToId('0xb2b8ebf2f0b02e62f15986262a83c11ea041ef5b')).toThrow();
  });
  it('rejects malformed ids', () => {
    expect(() => idToEvm('15058')).toThrow();
  });
});
