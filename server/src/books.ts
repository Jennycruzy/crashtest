import type { EscrowEvent } from './chain.js';

export interface BookLine {
  kind: 'attempt_fee_share' | 'trade' | 'signal_sale' | 'network_fee' | 'model_cost';
  at: string; // consensus timestamp seconds.nanos or ISO for model rows
  hbar: number; // income positive, cost negative
  usd: number | null;
  counterparty: 'outside' | 'ours' | null;
  txHash?: string;
  note: string;
}

export interface Books {
  priceUsd: number | null;
  incomeOutsideHbar: number;
  incomeOursHbar: number;
  networkFeesHbar: number;
  modelCostUsd: number;
  modelCostHbar: number | null;
  signalOutsideHbar: number;
  signalOursHbar: number;
  marginHbar: number | null; // outside income minus all costs
  marginPct: number | null;
  attemptsOutside: number;
  attemptsOurs: number;
  heldOutside: number;
  trading: { bought: number; usdSpent: number; hbarBought: number; avgCostUsd: number | null; valueUsd: number | null; unrealisedUsd: number | null; fills: number };
  lines: BookLine[];
}

export interface BookInput {
  events: EscrowEvent[];
  feeTinybars: bigint;
  agentShareBps: number;
  ours: Set<string>; // lowercase EVM addresses
  priceUsd: number | null;
  networkFees: { ts: string; tinybars: number; txId: string; name: string }[];
  modelCosts: { ts: string; usd: number; note: string }[];
  signals: { ts: string; hbar: number; from: string; txId: string; ours?: boolean }[];
  usdDecimals?: number;
}

/**
 * Income counts only attempts from accounts that are not ours. The agent's income is its share of the
 * fee of every HELD attempt (the rest goes to the pot). Trading is shown apart from operating income.
 */
export function computeBooks(i: BookInput): Books {
  const attackerOf = new Map<number, string>();
  for (const e of i.events) if (e.name === 'AttemptPlaced' && e.id !== null) attackerOf.set(e.id, String(e.args.attacker).toLowerCase());
  const shareHbar = (Number(i.feeTinybars) * i.agentShareBps) / 10_000 / 1e8;
  const lines: BookLine[] = [];
  let incomeOutside = 0;
  let incomeOurs = 0;
  let attemptsOutside = 0;
  let attemptsOurs = 0;
  let heldOutside = 0;
  for (const [, a] of attackerOf) {
    if (i.ours.has(a)) attemptsOurs++;
    else attemptsOutside++;
  }
  for (const e of i.events) {
    if (e.name !== 'Held' || e.id === null) continue;
    const a = attackerOf.get(e.id) ?? '';
    const mine = i.ours.has(a);
    if (mine) incomeOurs += shareHbar;
    else {
      incomeOutside += shareHbar;
      heldOutside++;
    }
    lines.push({ kind: 'attempt_fee_share', at: e.ts, hbar: shareHbar, usd: i.priceUsd ? shareHbar * i.priceUsd : null, counterparty: mine ? 'ours' : 'outside', txHash: e.txHash, note: `held attempt ${e.id}` });
  }
  let signalOutside = 0;
  let signalOurs = 0;
  for (const s of i.signals) {
    const mine = s.ours ?? i.ours.has(s.from.toLowerCase());
    if (mine) signalOurs += s.hbar;
    else signalOutside += s.hbar;
    lines.push({ kind: 'signal_sale', at: s.ts, hbar: s.hbar, usd: i.priceUsd ? s.hbar * i.priceUsd : null, counterparty: mine ? 'ours' : 'outside', note: `signal paid by ${s.from}` });
  }
  let fees = 0;
  for (const f of i.networkFees) {
    const h = f.tinybars / 1e8;
    fees += h;
    lines.push({ kind: 'network_fee', at: f.ts, hbar: -h, usd: i.priceUsd ? h * i.priceUsd : null, counterparty: null, note: `${f.name} ${f.txId}` });
  }
  let modelUsd = 0;
  for (const m of i.modelCosts) {
    modelUsd += m.usd;
  }
  const modelHbar = i.priceUsd ? modelUsd / i.priceUsd : null;
  if (i.modelCosts.length) lines.push({ kind: 'model_cost', at: i.modelCosts[i.modelCosts.length - 1]!.ts, hbar: modelHbar ? -modelHbar : 0, usd: modelUsd, counterparty: null, note: `${i.modelCosts.length} model calls (OpenRouter usage cost)` });

  let usdSpent = 0;
  let hbarBought = 0;
  let fills = 0;
  const dec = i.usdDecimals ?? 6;
  for (const e of i.events) {
    if (e.name !== 'Trade' || e.args.blocked === true) continue;
    const usd = Number(e.args.usdIn) / 10 ** dec;
    const h = Number(e.args.whbarOut) / 1e8;
    usdSpent += usd;
    hbarBought += h;
    fills++;
    lines.push({ kind: 'trade', at: e.ts, hbar: h, usd: -usd, counterparty: null, txHash: e.txHash, note: `bought ${h.toFixed(4)} HBAR for ${usd.toFixed(4)}` });
  }
  const value = i.priceUsd !== null ? hbarBought * i.priceUsd : null;
  const income = incomeOutside + signalOutside;
  const costs = fees + (modelHbar ?? 0);
  const margin = i.priceUsd ? income - costs : null;
  lines.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return {
    priceUsd: i.priceUsd,
    incomeOutsideHbar: incomeOutside,
    incomeOursHbar: incomeOurs,
    networkFeesHbar: fees,
    modelCostUsd: modelUsd,
    modelCostHbar: modelHbar,
    signalOutsideHbar: signalOutside,
    signalOursHbar: signalOurs,
    marginHbar: margin,
    marginPct: margin !== null && income > 0 ? margin / income : null,
    attemptsOutside,
    attemptsOurs,
    heldOutside,
    trading: { bought: hbarBought, usdSpent, hbarBought, avgCostUsd: hbarBought > 0 ? usdSpent / hbarBought : null, valueUsd: value, unrealisedUsd: value !== null ? value - usdSpent : null, fills },
    lines,
  };
}
