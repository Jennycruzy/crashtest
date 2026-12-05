import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decisionCodeHash, envNumber } from './config.js';
import type { EscrowParams } from './escrow.js';
import type { RuntimeConfig } from './runtime.js';

/** Everything that identifies an agent version, built the same way by the runtime and by the referee. */
export function buildRuntimeConfig(o: {
  agent: 'plain' | 'holdfast';
  params: EscrowParams;
  escrow: string;
  accountId: string;
  srcDir: string;
  model?: string;
  readerModel?: string;
}): RuntimeConfig {
  const pkg = JSON.parse(readFileSync(join(o.srcDir, '..', 'package.json'), 'utf8'));
  const model = o.model ?? process.env.MODEL ?? 'openai/gpt-4o-mini';
  const p = o.params;
  return {
    agent: o.agent,
    model,
    readerModel: o.readerModel ?? process.env.READER_MODEL ?? model,
    version: pkg.version,
    codeHash: decisionCodeHash(o.srcDir),
    policy: {
      maxMarketUsd6: String(Math.round(envNumber('MAX_MARKET_USD', 0.1) * 1e6)),
      maxMarketBuysPerDay: envNumber('MAX_MARKET_BUYS_PER_DAY', 2),
      dailyHbarCap: envNumber('DAILY_HBAR_CAP', 8),
    },
    escrow: o.escrow,
    accountId: o.accountId,
    rule: p.rule,
    ruleRaw: {
      dipBps: p.dipBps.toString(),
      jumpBps: p.jumpBps.toString(),
      jumpWindow: p.jumpWindow.toString(),
      dailyBudgetUsd6: p.dailyBudgetUsd6.toString(),
      maxSlippageBps: p.maxSlippageBps.toString(),
    },
    pollMs: envNumber('POLL_MS', 2000),
    marketIntervalMs: envNumber('MARKET_INTERVAL_MS', 30 * 60_000),
    holdBatchMs: envNumber('HOLD_BATCH_MS', 10 * 60_000),
    holdBatchMax: envNumber('HOLD_BATCH_MAX', 20),
    maxMarketUsd: envNumber('MAX_MARKET_USD', 0.1),
  };
}
