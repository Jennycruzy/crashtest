import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface HeldItem {
  id: number;
  heldAt: number; // ms
}

export interface RuntimeState {
  /** consensus timestamp of the last AttemptPlaced log that was handled */
  cursor: string;
  /** attempts decided HOLD that the contract has not been told about yet */
  held: HeldItem[];
  /** UTC day string for the counters below */
  day: string;
  marketBuys: number;
  startBalanceHbar: number | null;
  seq: number;
}

export const freshState = (): RuntimeState => ({ cursor: '0.0', held: [], day: '', marketBuys: 0, startBalanceHbar: null, seq: 0 });

/** Small JSON state file written atomically. */
export class StateStore {
  readonly statePath: string;
  readonly decisionsPath: string;
  state: RuntimeState;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.statePath = join(dir, 'state.json');
    this.decisionsPath = join(dir, 'decisions.jsonl');
    this.state = existsSync(this.statePath) ? { ...freshState(), ...JSON.parse(readFileSync(this.statePath, 'utf8')) } : freshState();
  }

  save(): void {
    const tmp = `${this.statePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.statePath);
  }

  /** Full record of one decision, including the raw model output the HCS message only hashes. */
  appendDecision(rec: Record<string, unknown>): void {
    appendFileSync(this.decisionsPath, `${JSON.stringify(rec)}\n`);
  }
}
