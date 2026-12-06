/**
 * Probe for the challenge window on the lab escrow (testnet): wraps the agent's buy in an SDK schedule with the
 * referee as admin key, then either deletes it before expiry or lets it run.
 *
 *   tsx src/probe-window.ts prep            fresh lab feed rounds with an allowed dip
 *   tsx src/probe-window.ts run <delete|execute> [windowSeconds]
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { AccountId, Client, ContractExecuteTransaction, ContractId, PrivateKey, ScheduleCreateTransaction, ScheduleDeleteTransaction, ScheduleSignTransaction, Timestamp } from '@hashgraph/sdk';
import { chainlinkSource } from '../../agent/src/feed.js';
import { computeHints } from '../../agent/src/hints.js';
import { loadEnv } from './lib-sdk.js';
import { mirrorJson, readArtifact, sleep, testnetProvider, walletFromEnv } from './lib-eth.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dep: any = JSON.parse(readFileSync(join(repo, 'deployments', 'hedera-testnet.json'), 'utf8'));
const provider = testnetProvider();
const art = readArtifact(join(repo, 'contracts', 'out', 'CrashTestEscrow.sol', 'CrashTestEscrow.json'));
const feedArt = readArtifact(join(repo, 'contracts', 'out', 'Mocks.sol', 'MockFeed.json'));
const sponsor = walletFromEnv('/etc/crashtest/sponsor-testnet.env', provider);
const lab = dep.escrows.lab;
const esc = new ethers.Contract(lab.address, art.abi, provider);
const [mode, arg1, arg2] = process.argv.slice(2);
const price = (usd: number) => BigInt(Math.round(usd * 1e8));
const BASE = (1n << 64n) + 1000n;
const POOL = Number(process.env.POOL_PRICE ?? 0.0445);

async function hints() {
  const [b, hb] = await esc.boundaries!();
  return computeHints(chainlinkSource(dep.lab.feed, provider), (b as bigint[]).map(BigInt), BigInt(hb));
}

async function chargedFee(txId: string, scheduled = false): Promise<number> {
  const id = txId.replace('@', '-').replace(/\.(\d+)$/, '-$1');
  for (let i = 0; i < 25; i++) {
    try {
      const r = await mirrorJson(`/transactions/${id}`);
      const t = r.transactions.find((x: any) => !!x.scheduled === scheduled);
      if (t) return t.charged_tx_fee / 1e8;
    } catch { /* wait */ }
    await sleep(3000);
  }
  return NaN;
}

if (mode === 'prep') {
  const feed = new ethers.Contract(dep.lab.feed, feedArt.abi, sponsor);
  const now = BigInt((await provider.getBlock('latest'))!.timestamp);
  const today = now / 86400n;
  let id = BASE + 100n + BigInt(process.env.PREP_N ?? 70) * 20n;
  for (let i = 6n; i >= 0n; i--) await (await (feed as any).add(id++, price(0.05), (today - i) * 86400n - 3600n, { gasLimit: 120000 })).wait();
  await (await (feed as any).add(id++, price(POOL), now - 5400n, { gasLimit: 120000 })).wait();
  await (await (feed as any).add(id++, price(POOL), now, { gasLimit: 120000 })).wait();
  console.log('rounds added up to', String(id - 1n));
  const h = await hints();
  console.log('hints ok', h.dayRounds.length, String(h.hourRound));
} else if (mode === 'run') {
  const action = arg1 as 'delete' | 'execute';
  const windowSec = Number(arg2 ?? 180);
  const refEnv = loadEnv('/etc/crashtest/referee.env');
  const agEnv = loadEnv('/etc/crashtest/agent-plain-testnet.env');
  const refKey = PrivateKey.fromStringECDSA(refEnv.PRIVATE_KEY!.replace(/^0x/, ''));
  const agKey = PrivateKey.fromStringECDSA(agEnv.PRIVATE_KEY!.replace(/^0x/, ''));
  const refId = AccountId.fromString(dep.referee.accountId);
  const agId = AccountId.fromString(dep.accounts.agentPlain.id);
  const client = Client.forTestnet().setOperator(refId, refKey);

  const head = await esc.head!(), len = await esc.attemptsLength!();
  console.log('lab head', String(head), 'attempts', String(len), 'spentToday', String(await esc.dailySpent?.().catch(() => 'n/a')));
  if (head !== len) throw new Error('lab queue not empty');
  const h = await hints();
  const NONE = await esc.NONE!();
  const calldata = esc.interface.encodeFunctionData('buy', [NONE, BigInt(process.env.USD6 ?? 50000), { dayRounds: h.dayRounds, hourRound: h.hourRound }]);
  const inner = new ContractExecuteTransaction().setContractId(ContractId.fromString(lab.contractId)).setGas(Number(process.env.GAS ?? 1_500_000)).setFunctionParameters(Buffer.from(calldata.slice(2), 'hex'));
  const expiry = new Date(Date.now() + windowSec * 1000);
  const out: any = { action, windowSec };

  const create = await new ScheduleCreateTransaction().setScheduledTransaction(inner).setAdminKey(refKey.publicKey).setPayerAccountId(agId).setWaitForExpiry(true).setExpirationTime(Timestamp.fromDate(expiry)).setScheduleMemo('crash test window').execute(client);
  const cr = await create.getReceipt(client);
  const scheduleId = cr.scheduleId!;
  out.scheduleId = scheduleId.toString();
  out.createTx = create.transactionId.toString();
  out.createFee = await chargedFee(out.createTx);
  console.log('created', out.scheduleId, 'fee', out.createFee, 'tx', out.createTx);

  const agClient = Client.forTestnet().setOperator(agId, agKey);
  const sign = await new ScheduleSignTransaction().setScheduleId(scheduleId).execute(agClient);
  await sign.getReceipt(agClient);
  out.signTx = sign.transactionId.toString();
  out.signFee = await chargedFee(out.signTx);
  console.log('agent signed, fee', out.signFee, 'tx', out.signTx);

  const agBefore = Number((await mirrorJson(`/accounts/${agId}`)).balance.balance) / 1e8;
  const tradesBefore = (await mirrorJson(`/contracts/${lab.contractId}/results/logs?order=desc&limit=5`)).logs.length;
  void tradesBefore;
  if (action === 'delete') {
    await sleep(20_000);
    const del = await new ScheduleDeleteTransaction().setScheduleId(scheduleId).execute(client);
    await del.getReceipt(client);
    out.deleteTx = del.transactionId.toString();
    out.deleteFee = await chargedFee(out.deleteTx);
    console.log('deleted, fee', out.deleteFee, 'tx', out.deleteTx);
  }
  const wait = expiry.getTime() - Date.now() + 25_000;
  console.log('waiting', Math.round(wait / 1000), 's past expiry');
  await sleep(Math.max(wait, 0));
  const s: any = await mirrorJson(`/schedules/${scheduleId}`);
  out.schedule = { executed: s.executed_timestamp, deleted: s.deleted, expiration: s.expiration_time, payer: s.payer_account_id, admin: !!s.admin_key };
  const tx = s.executed_timestamp ? await mirrorJson(`/transactions?timestamp=${s.executed_timestamp}`) : null;
  if (tx) {
    const t = tx.transactions[0];
    out.exec = { result: t.result, fee: t.charged_tx_fee / 1e8, scheduled: t.scheduled, txId: t.transaction_id, name: t.name, payer: t.transaction_id.split('-')[0] };
    const res = await mirrorJson(`/contracts/results/${s.executed_timestamp}`).catch(() => null);
    if (res) out.contract = { result: res.result, gas: res.gas_used, from: res.from, error: res.error_message, events: (res.logs ?? []).length, trade: (res.logs ?? []).map((l: any) => { try { return esc.interface.parseLog({ topics: l.topics, data: l.data })?.name; } catch { return null; } }) };
  }
  out.agentBalanceChange = Number((await mirrorJson(`/accounts/${agId}`)).balance.balance) / 1e8 - agBefore;
  console.log(JSON.stringify(out, null, 1));
  client.close();
  agClient.close();
}
