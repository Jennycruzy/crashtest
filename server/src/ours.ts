import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { repoRoot } from './config.js';

export interface OurAccount {
  label: string;
  network: string;
  id: string | null;
  evm: string;
}

export function loadOurAccounts(path = join(repoRoot, 'deployments', 'our-accounts.json')): OurAccount[] {
  return JSON.parse(readFileSync(path, 'utf8')).accounts;
}

export interface Player {
  address: string;
  accountId: string | null;
  createdAt: string;
  fundTx: string;
  ip: string;
}

export class PlayerStore {
  private players: Player[] = [];
  constructor(private readonly path: string) {
    if (existsSync(path)) this.players = JSON.parse(readFileSync(path, 'utf8'));
  }
  all(): Player[] {
    return this.players;
  }
  find(address: string): Player | undefined {
    return this.players.find((p) => p.address.toLowerCase() === address.toLowerCase());
  }
  add(p: Player): void {
    this.players.push(p);
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.players, null, 1));
  }
}

/** Sliding-window limiter: at most `max` hits per `windowMs` for a key. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  take(key: string, now = Date.now()): boolean {
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.max) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(now);
    this.hits.set(key, arr);
    return true;
  }
}
