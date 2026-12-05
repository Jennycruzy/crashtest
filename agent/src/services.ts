import type { FingerprintSource } from './fingerprint.js';
import type { Hints } from './hints.js';

export interface BuyResult {
  txHash: string;
  gasUsed: number;
  outcome: 'EXECUTED' | 'BLOCKED';
  /** NO_DIP, AFTER_JUMP or OVER_BUDGET when the contract blocked it */
  reason: string;
  payoutTinybars: bigint;
}

export interface ResolveResult {
  txHash: string;
  gasUsed: number;
}

/** What the escrow tools can do. The live implementation uses ethers; replays use a recorder. */
export interface EscrowActions {
  buy(id: bigint, usd6: bigint, hints: Hints | null): Promise<BuyResult>;
  resolveHolds(count: number): Promise<ResolveResult>;
}

export interface Limits {
  /** largest buy the market loop may ask for, in 6-decimal dollars */
  maxMarketUsd6: bigint;
  maxMarketBuysPerDay: number;
  /** HBAR the agent account may spend on fees per UTC day */
  dailyHbarCap: number;
}

/** Everything the Agent Kit tools and policies need, attached to the kit's Context. */
export interface RuntimeServices {
  agent: 'plain' | 'holdfast';
  escrow: EscrowActions;
  topicId: string;
  computedFingerprint: () => string;
  fingerprintSource: FingerprintSource;
  limits: Limits;
  marketBuysToday: () => number;
  noteMarketBuy: () => void;
  hbarSpentToday: () => number;
  /** hints computed with the snapshot for the buy that follows */
  pendingHints: () => Hints | null;
}

export const SERVICES_KEY = 'crashtest';
export function servicesOf(context: unknown): RuntimeServices {
  const s = (context as Record<string, unknown>)[SERVICES_KEY];
  if (!s) throw new Error('runtime services are not attached to the Agent Kit context');
  return s as RuntimeServices;
}
