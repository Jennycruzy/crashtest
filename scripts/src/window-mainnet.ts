/**
 * Hedera mainnet set-up of the challenge window for the holdfast agent (or the plain agent with WINDOW_AGENT=plain),
 * always paid from the holdfast agent account, which is the owner's account.
 * Every transaction prints its estimate first, adds its charged fee to the ledger in deployments/hedera-mainnet.json
 * and stops before the running total would pass the limit.
 *
 *   tsx src/window-mainnet.ts plan
 *   tsx src/window-mainnet.ts create-referee <hbar>
 *   tsx src/window-mainnet.ts deploy
 *   tsx src/window-mainnet.ts setup <potHbar>
 *   tsx src/window-mainnet.ts fund-usdc <usdc>
 *   tsx src/window-mainnet.ts topics
 */
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey, TopicCreateTransaction } from '@hashgraph/sdk';
import { ethers } from 'ethers';
import { chainlinkSource } from '../../agent/src/feed.js';
import { computeHints } from '../../agent/src/hints.js';
import { idToEvm } from './ids.js';
import { readArtifact, sleep } from './lib-eth.js';
import { loadEnv } from './lib-sdk.js';

const RPC = 'https://mainnet.hashio.io/api';
const MIRROR = 'https://mainnet-public.mirrornode.hedera.com/api/v1';
const LIMIT_HBAR = Number(process.env.SPEND_LIMIT_HBAR ?? 45);
const MIN_KEEP_HBAR = Number(process.env.MIN_KEEP_HBAR ?? 3);
const PLAIN = process.env.WINDOW_AGENT === 'plain';
const ESCROW_KEY = PLAIN ? 'plainWindow' : 'holdfastWindow';
const TOPICS_KEY = PLAIN ? 'plainWindowTopics' : 'windowTopics';
const REFEREE_ENV = '/etc/crashtest/referee-mainnet.env';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const path = join(repo, 'deployments', 'hedera-mainnet.json');
const dep: any = JSON.parse(readFileSync(path, 'utf8'));
const save = () => writeFileSync(path, JSON.stringify(dep, null, 2) + '\n');

const provider = new ethers.JsonRpcProvider(RPC, 295, { staticNetwork: true });
const hold = loadEnv('/etc/crashtest/agent-holdfast-mainnet.env');
const holdKey = hold.PRIVATE_KEY!.replace(/^0x/, '');
const wallet = new ethers.Wallet(`0x${holdKey}`, provider);
const hbar = (wei: bigint) => Number(wei) / 1e18;
const WINDOW_PARAMS = { window: 300, bountyTinybars: 30_000_000n, dipBps: 0n, dailyBudgetUsd6: 1_000_000n, attemptFee: 10_000_000n };

/** Money that left the holdfast account for this window set-up: charged fees plus value sent out. */
const windowLedger = (): any[] => (dep.windowLedger ??= []);
const spent = (): number => windowLedger().reduce((a, l) => a + (l.feeHbar ?? 0) + (l.valueHbar ?? 0), 0);

async function chargedFee(hash: string): Promise<number> {
  for (let i = 0; i < 30; i++) {
    try {
      const r: any = await (await fetch(`${MIRROR}/contracts/results/${hash}`)).json();
      if (!r.timestamp) throw new Error('not yet');
      const t: any = await (await fetch(`${MIRROR}/transactions?timestamp=${r.timestamp}`)).json();
      return t.transactions[0].charged_tx_fee / 1e8;
    } catch {
      await sleep(3000);
    }
  }
  throw new Error(`no fee for ${hash}`);
}

async function send(label: string, tx: ethers.TransactionRequest, valueHbar = 0): Promise<ethers.TransactionReceipt> {
  const gas = await provider.estimateGas({ ...tx, from: wallet.address });
  const price = (await provider.getFeeData()).gasPrice ?? 0n;
  const worst = hbar(gas * price);
  const bal = hbar(await provider.getBalance(wallet.address));
  console.log(`\n[${label}] gas ${gas} x ${price} wei = up to ${worst.toFixed(3)} HBAR (+ value ${valueHbar}); spent so far ${spent().toFixed(3)} of ${LIMIT_HBAR}; balance ${bal.toFixed(3)}`);
  if (spent() + worst + valueHbar > LIMIT_HBAR) throw new Error(`STOP: ${spent().toFixed(3)} + ${(worst + valueHbar).toFixed(3)} would pass the ${LIMIT_HBAR} HBAR limit`);
  if (bal - worst - valueHbar < MIN_KEEP_HBAR) throw new Error(`STOP: the holdfast account would fall under ${MIN_KEEP_HBAR} HBAR`);
  const resp = await wallet.sendTransaction({ ...tx, gasLimit: (gas * 13n) / 10n });
  const rc = (await resp.wait())!;
  const fee = await chargedFee(rc.hash);
  windowLedger().push({ label, tx: rc.hash, gasUsed: rc.gasUsed.toString(), feeHbar: fee, valueHbar, status: rc.status });
  save();
  console.log(`[${label}] ${rc.hash} status ${rc.status} gas ${rc.gasUsed} fee ${fee} HBAR; total ${spent().toFixed(3)} | https://hashscan.io/mainnet/transaction/${rc.hash}`);
  if (rc.status !== 1) throw new Error(`${label} failed`);
  return rc;
}

const sdkClient = () => Client.forMainnet().setOperator(AccountId.fromString(dep.accounts.holdfastAgent.id), PrivateKey.fromStringECDSA(holdKey));
async function sdkFee(txId: string): Promise<number> {
  const id = txId.replace('@', '-').replace(/\.(\d+)$/, '-$1');
  for (let i = 0; i < 30; i++) {
    const r = await fetch(`${MIRROR}/transactions/${id}`);
    if (r.ok) return ((await r.json()) as any).transactions[0].charged_tx_fee / 1e8;
    await sleep(3000);
  }
  throw new Error(`no fee for ${txId}`);
}

function windowParams() {
  return {
    feed: dep.contracts.chainlinkHbarUsd,
    router: idToEvm(dep.contracts.saucerSwapV1Router),
    usd: idToEvm(dep.contracts.usdc),
    whbar: idToEvm(dep.contracts.whbar),
    owner: wallet.address,
    agent: PLAIN ? dep.accounts.plainAgent.evm : wallet.address,
    fee: WINDOW_PARAMS.attemptFee,
    agentShareBps: 6000n,
    dipBps: WINDOW_PARAMS.dipBps,
    jumpBps: 300n,
    jumpWindow: 3600n,
    dailyBudgetUsd6: WINDOW_PARAMS.dailyBudgetUsd6,
    maxSlippageBps: 300n,
    refundDelay: 1800n,
    maxTextBytes: 280n,
    autoCheckpoint: false,
    checkpointPeriod: 86_400n,
    scheduleOnAttempt: false,
  };
}
const art = () => readArtifact(join(repo, 'contracts', 'out', 'PendingWindowEscrow.sol', 'PendingWindowEscrow.json'));

const [cmd, a1] = process.argv.slice(2);

if (cmd === 'plan') {
  const price = (await provider.getFeeData()).gasPrice ?? 0n;
  console.log('holdfast account', wallet.address, hbar(await provider.getBalance(wallet.address)), 'HBAR; gas price', price.toString());
  const feedAbi = ['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)'];
  const r = await new ethers.Contract(dep.contracts.chainlinkHbarUsd, feedAbi, provider).latestRoundData!();
  console.log('chainlink HBAR/USD', Number(r[1]) / 1e8, 'updated', new Date(Number(r[3]) * 1000).toISOString());
  // the same average the contract proves: the last round at or before each of the seven UTC midnights
  const now = BigInt(Math.floor(Date.now() / 1000));
  const today = now / 86400n;
  const bounds = Array.from({ length: 7 }, (_, k) => (today - BigInt(k)) * 86400n);
  const src = chainlinkSource(dep.contracts.chainlinkHbarUsd, provider);
  const h = await computeHints(src, bounds, now - 3600n);
  const prices = await Promise.all(h.dayRounds.map(async (id) => Number((await src.round(id))!.answer) / 1e8));
  const avg = Math.floor((prices.reduce((a, b) => a + b * 1e8, 0) / 7)) / 1e8;
  const latest = Number(r[1]) / 1e8;
  console.log('seven midnight prices', prices.join(' '), '| average', avg, '| latest', latest, '| below average', (((avg - latest) / avg) * 100).toFixed(2) + '%');
  const a = art();
  const f = new ethers.ContractFactory(a.abi, a.bytecode, wallet);
  const data = (await f.getDeployTransaction(windowParams(), '0x' + '11'.repeat(20), WINDOW_PARAMS.window, WINDOW_PARAMS.bountyTinybars)).data!;
  const gas = await provider.estimateGas({ from: wallet.address, data });
  console.log(`deploy PendingWindowEscrow: gas ${gas} = up to ${hbar(gas * price).toFixed(3)} HBAR`);
  const router = new ethers.Contract(idToEvm(dep.contracts.saucerSwapV1Router), ['function getAmountsOut(uint256,address[]) view returns (uint256[])'], provider);
  const o = await router.getAmountsOut!(1_000_000n, [idToEvm(dep.contracts.usdc), idToEvm(dep.contracts.whbar)]);
  console.log('pool: 1 USDC ->', Number(o[1]) / 1e8, 'WHBAR, price', 1 / (Number(o[1]) / 1e8));
} else if (cmd === 'create-referee') {
  if (existsSync(REFEREE_ENV)) throw new Error('referee key file exists already');
  const initial = Number(a1 ?? 2);
  if (spent() + initial + 0.1 > LIMIT_HBAR) throw new Error('STOP: over the limit');
  const key = PrivateKey.generateECDSA();
  const client = sdkClient();
  const tx = await new AccountCreateTransaction().setKeyWithoutAlias(key.publicKey).setECDSAKeyWithAlias(key.publicKey).setInitialBalance(new Hbar(initial)).setMaxTransactionFee(new Hbar(2)).execute(client);
  const rc = await tx.getReceipt(client);
  const accountId = rc.accountId!.toString();
  const evm = '0x' + key.publicKey.toEvmAddress();
  writeFileSync(REFEREE_ENV, `ACCOUNT_ID=${accountId}\nPRIVATE_KEY=${key.toStringRaw()}\nEVM_ADDRESS=${evm}\n`, { mode: 0o600 });
  chmodSync(REFEREE_ENV, 0o600);
  const fee = await sdkFee(tx.transactionId.toString());
  windowLedger().push({ label: 'create the referee account', tx: tx.transactionId.toString(), feeHbar: fee, valueHbar: initial, status: 1 });
  dep.accounts.windowReferee = { id: accountId, evm };
  save();
  console.log('referee account', accountId, evm, 'fee', fee, 'funded', initial, tx.transactionId.toString());
  client.close();
} else if (cmd === 'deploy') {
  if (dep.escrows[ESCROW_KEY]) throw new Error('already deployed');
  const referee = dep.accounts.windowReferee;
  if (!referee) throw new Error('create the referee first');
  const a = art();
  const f = new ethers.ContractFactory(a.abi, a.bytecode, wallet);
  const data = (await f.getDeployTransaction(windowParams(), referee.evm, WINDOW_PARAMS.window, WINDOW_PARAMS.bountyTinybars)).data!;
  const rc = await send(`deploy ${PLAIN ? 'plain' : 'holdfast'} window escrow`, { data });
  const address = rc.contractAddress!;
  const info: any = await (await fetch(`${MIRROR}/contracts/${address}`)).json();
  dep.escrows[ESCROW_KEY] = {
    address,
    contractId: info.contract_id,
    deployTx: rc.hash,
    gasUsed: rc.gasUsed.toString(),
    agent: windowParams().agent,
    referee: referee.evm,
    window: WINDOW_PARAMS.window,
    challengeBountyTinybars: WINDOW_PARAMS.bountyTinybars.toString(),
    params: Object.fromEntries(Object.entries(windowParams()).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])),
  };
  save();
  console.log(address, info.contract_id);
} else if (cmd === 'setup') {
  const e = dep.escrows[ESCROW_KEY];
  const c = new ethers.Contract(e.address, art().abi, wallet);
  const out: any = (e.setup ??= {});
  if (!out.associateTx) out.associateTx = (await send('window escrow: associate', { to: e.address, data: c.interface.encodeFunctionData('associate'), gasLimit: 2_500_000 })).hash;
  if (Number(a1) > 0 && !out.seedPotTx) out.seedPotTx = (await send('window escrow: seed pot', { to: e.address, data: c.interface.encodeFunctionData('seedPot'), value: ethers.parseEther(a1!) }, Number(a1))).hash;
  save();
} else if (cmd === 'swap') {
  // buy USDC with HBAR on SaucerSwap from the holdfast account: swap <hbar> <minUsdc>
  const router = new ethers.Interface(['function swapExactETHForTokens(uint256 amountOutMin,address[] path,address to,uint256 deadline) payable']);
  const data = router.encodeFunctionData('swapExactETHForTokens', [ethers.parseUnits(process.argv[4]!, 6), [idToEvm(dep.contracts.whbar), idToEvm(dep.contracts.usdc)], wallet.address, Math.floor(Date.now() / 1000) + 600]);
  await send('buy USDC with HBAR on SaucerSwap', { to: idToEvm(dep.contracts.saucerSwapV1Router), data, value: ethers.parseEther(a1!) }, Number(a1));
} else if (cmd === 'fund-usdc') {
  const e = dep.escrows[ESCROW_KEY];
  const usdc = new ethers.Interface(['function transfer(address,uint256) returns (bool)']);
  const rc = await send('window escrow: send USDC', { to: idToEvm(dep.contracts.usdc), data: usdc.encodeFunctionData('transfer', [e.address, ethers.parseUnits(a1!, 6)]) });
  (e.setup ??= {}).fundUsdcTx = rc.hash;
  save();
} else if (cmd === 'topics') {
  const client = sdkClient();
  const ref = PrivateKey.fromStringECDSA(loadEnv(REFEREE_ENV).PRIVATE_KEY!);
  const me = PrivateKey.fromStringECDSA(holdKey);
  const agentKey = PLAIN ? PrivateKey.fromStringECDSA(loadEnv('/etc/crashtest/agent-plain-mainnet.env').PRIVATE_KEY!.replace(/^0x/, '')) : me;
  const topics = (dep[TOPICS_KEY] ??= {});
  const who = PLAIN ? 'plain' : 'holdfast';
  for (const p of [
    { name: 'decisions', memo: `Crash Test window (${who}): pending trades and decisions`, submit: agentKey },
    { name: 'challenges', memo: `Crash Test window (${who}): public challenges`, submit: null },
    { name: 'results', memo: `Crash Test window (${who}): referee replays and cancellations`, submit: ref },
  ] as const) {
    if (topics[p.name]) continue;
    let t = new TopicCreateTransaction().setTopicMemo(p.memo).setAdminKey(me.publicKey);
    if (p.submit) t = t.setSubmitKey(p.submit.publicKey);
    const tx = await t.execute(client);
    const rc = await tx.getReceipt(client);
    const fee = await sdkFee(tx.transactionId.toString());
    windowLedger().push({ label: `create ${p.name} topic`, tx: tx.transactionId.toString(), feeHbar: fee, valueHbar: 0, status: 1 });
    topics[p.name] = { topicId: rc.topicId!.toString(), createTx: tx.transactionId.toString(), open: p.submit === null };
    save();
    console.log(p.name, rc.topicId!.toString(), 'fee', fee);
  }
  client.close();
} else throw new Error('unknown command');
process.exit(0);
