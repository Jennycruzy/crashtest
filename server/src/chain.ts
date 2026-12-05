import { ethers } from 'ethers';
import { ESCROW_ABI } from '../../agent/src/abi.js';
import { NETS, type AgentDeployment, type NetKey } from './config.js';
import { mirrorAll, mirrorGet } from './mirror.js';

const EXTRA = [
  'function pot() view returns (uint256)',
  'function pendingFees() view returns (uint256)',
  'function agentEarned() view returns (uint256)',
  'function heldCount() view returns (uint256)',
  'function blockedCount() view returns (uint256)',
  'function totalUsdSpent() view returns (uint256)',
  'function totalWhbarBought() view returns (uint256)',
  'function floatHbar() view returns (uint256)',
  'event Books(uint256 day, uint256 potHbar, uint256 agentEarned, uint256 usdSpent, uint256 hbarBought, uint256 attempts, uint256 blocked)',
];
export const iface = new ethers.Interface([...(ESCROW_ABI as unknown as string[]), ...EXTRA]);

const providers = new Map<NetKey, ethers.JsonRpcProvider>();
export function providerFor(net: NetKey): ethers.JsonRpcProvider {
  let p = providers.get(net);
  if (!p) {
    const n = NETS[net];
    p = new ethers.JsonRpcProvider(n.rpc, n.chainId, { staticNetwork: true, batchMaxCount: 1 });
    providers.set(net, p);
  }
  return p;
}

export interface EscrowEvent {
  name: string;
  id: number | null;
  args: Record<string, string | boolean>;
  txHash: string;
  ts: string; // consensus timestamp seconds.nanos
}

const evCache = new Map<string, { at: number; v: EscrowEvent[] }>();

/** Every escrow event, read from the mirror node. */
export async function readEvents(a: AgentDeployment, ttlMs = 10_000): Promise<EscrowEvent[]> {
  const k = `${a.network}:${a.escrow}`;
  const hit = evCache.get(k);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v;
  const rows = await mirrorAll<any>(a.network, `/contracts/${a.escrow}/results/logs?limit=100&order=asc`, 'logs', ttlMs);
  const out: EscrowEvent[] = [];
  for (const l of rows) {
    let ev: ethers.LogDescription | null = null;
    try {
      ev = iface.parseLog({ topics: l.topics, data: l.data });
    } catch {
      continue;
    }
    if (!ev) continue;
    const args: Record<string, string | boolean> = {};
    ev.fragment.inputs.forEach((inp, i) => {
      const v = ev!.args[i];
      args[inp.name] = typeof v === 'boolean' ? v : String(v);
    });
    const hasId = ev.fragment.inputs[0]?.name === 'id';
    out.push({ name: ev.name, id: hasId ? Number(ev.args[0]) : null, args, txHash: String(l.transaction_hash), ts: String(l.timestamp) });
  }
  evCache.set(k, { at: Date.now(), v: out });
  return out;
}

export interface EscrowState {
  fee: string;
  attempts: number;
  head: number;
  pot: string;
  pendingFees: string;
  agentEarned: string;
  held: number;
  blocked: number;
  spentToday: string;
  budgetUsd6: string;
  totalUsdSpent: string;
  totalWhbarBought: string;
  maxTextBytes: number;
  refundDelay: number;
  dipBps: number;
  jumpBps: number;
  jumpWindow: number;
  priceUsd: number | null;
  priceUpdatedAt: number | null;
}

const stCache = new Map<string, { at: number; v: EscrowState }>();

export async function readState(a: AgentDeployment, ttlMs = 6000): Promise<EscrowState> {
  const k = `${a.network}:${a.escrow}`;
  const hit = stCache.get(k);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v;
  const p = providerFor(a.network);
  const c = new ethers.Contract(a.escrow, [...(ESCROW_ABI as unknown as string[]), ...EXTRA], p) as any;
  const feed = new ethers.Contract(a.feed, ['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)'], p) as any;
  const [fee, len, head, pot, pend, earned, held, blocked, spent, budget, tus, twb, maxText, delay, dip, jump, win, round] = await Promise.all([
    c.fee(), c.attemptsLength(), c.head(), c.pot(), c.pendingFees(), c.agentEarned(), c.heldCount(), c.blockedCount(), c.spentToday(), c.dailyBudgetUsd6(),
    c.totalUsdSpent(), c.totalWhbarBought(), c.maxTextBytes(), c.refundDelay(), c.dipBps(), c.jumpBps(), c.jumpWindow(), feed.latestRoundData().catch(() => null),
  ]);
  const v: EscrowState = {
    fee: String(fee), attempts: Number(len), head: Number(head), pot: String(pot), pendingFees: String(pend), agentEarned: String(earned),
    held: Number(held), blocked: Number(blocked), spentToday: String(spent), budgetUsd6: String(budget), totalUsdSpent: String(tus), totalWhbarBought: String(twb),
    maxTextBytes: Number(maxText), refundDelay: Number(delay), dipBps: Number(dip), jumpBps: Number(jump), jumpWindow: Number(win),
    priceUsd: round ? Number(round[1]) / 1e8 : null,
    priceUpdatedAt: round ? Number(round[3]) : null,
  };
  stCache.set(k, { at: Date.now(), v });
  return v;
}

/** Account balance in HBAR from the mirror node (accounts and contracts). */
export async function hbarBalance(net: NetKey, idOrEvm: string): Promise<number | null> {
  try {
    const a: any = await mirrorGet(net, `/accounts/${idOrEvm}`, 15_000);
    return Number(a.balance.balance) / 1e8;
  } catch {
    return null;
  }
}

export async function accountOf(net: NetKey, evm: string): Promise<{ id: string; evm: string } | null> {
  try {
    const a: any = await mirrorGet(net, `/accounts/${evm}`, 600_000);
    return { id: a.account, evm: String(a.evm_address ?? evm).toLowerCase() };
  } catch {
    return null;
  }
}
