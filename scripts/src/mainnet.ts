/**
 * Hedera mainnet set-up for the two escrows, paid from the holdfast agent account. Every transaction prints its
 * estimate first, adds its charged fee to a running total in deployments/hedera-mainnet.json and stops before the
 * total would pass the limit.
 *
 *   tsx src/mainnet.ts plan
 *   tsx src/mainnet.ts fund-plain <hbar>
 *   tsx src/mainnet.ts deploy <plain|holdfast>
 *   tsx src/mainnet.ts setup <plain|holdfast> <floatHbar> <potHbar>
 *   tsx src/mainnet.ts swap <hbar>            HBAR -> USDC through the V1 router
 *   tsx src/mainnet.ts fund-usdc <plain|holdfast> <usdc>
 *   tsx src/mainnet.ts routes <usdc>          gas estimates for the three buy routes (no trades)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { idToEvm } from './ids.js';
import { readArtifact, sleep } from './lib-eth.js';
import { loadEnv } from './lib-sdk.js';

const RPC = 'https://mainnet.hashio.io/api';
const MIRROR = 'https://mainnet-public.mirrornode.hedera.com/api/v1';
const LIMIT_HBAR = Number(process.env.FEE_LIMIT_HBAR ?? 40);
const DEPLOY_STOP_HBAR = 8;

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const path = join(repo, 'deployments', 'hedera-mainnet.json');
const dep: any = existsSync(path)
  ? JSON.parse(readFileSync(path, 'utf8'))
  : {
      network: 'hedera-mainnet',
      chainId: 295,
      contracts: {
        chainlinkHbarUsd: '0xAF685FB45C12b92b5054ccb9313e135525F9b5d5',
        saucerSwapV1Router: '0.0.3045981',
        saucerSwapV2SwapRouter: '0.0.3949434',
        saucerSwapV2Quoter: '0.0.3949424',
        whbar: '0.0.1456986',
        usdc: '0.0.456858',
      },
      accounts: {},
      escrows: {},
      ledger: [],
    };
const save = () => writeFileSync(path, JSON.stringify(dep, null, 2) + '\n');

const provider = new ethers.JsonRpcProvider(RPC, 295, { staticNetwork: true });
const hold = loadEnv('/etc/crashtest/agent-holdfast-mainnet.env');
const plainEnv = loadEnv('/etc/crashtest/agent-plain-mainnet.env');
const key = (e: Record<string, string>) => (e.PRIVATE_KEY!.startsWith('0x') ? e.PRIVATE_KEY! : `0x${e.PRIVATE_KEY}`);
const wallet = new ethers.Wallet(key(hold), provider);
const art = readArtifact(join(repo, 'contracts', 'out', 'CrashTestEscrow.sol', 'CrashTestEscrow.json'));
const USDC = idToEvm(dep.contracts.usdc);
const WHBAR = idToEvm(dep.contracts.whbar);
const ROUTER = idToEvm(dep.contracts.saucerSwapV1Router);
const hbar = (wei: bigint) => Number(wei) / 1e18;

const feesSoFar = (): number => dep.ledger.reduce((a: number, l: any) => a + (l.feeHbar ?? 0), 0);
const outflowSoFar = (): number => dep.ledger.reduce((a: number, l: any) => a + (l.feeHbar ?? 0) + (l.valueHbar ?? 0), 0);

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

/** Estimate, print, check the limit, send, then record the real fee. */
async function send(label: string, tx: ethers.TransactionRequest, valueHbar = 0, opts: { stopAbove?: number } = {}): Promise<ethers.TransactionReceipt> {
  const gas = await provider.estimateGas({ ...tx, from: wallet.address });
  const price = (await provider.getFeeData()).gasPrice ?? 0n;
  const worst = hbar(gas * price);
  console.log(`\n[${label}] gas estimate ${gas} x gas price ${price} wei = up to ${worst.toFixed(3)} HBAR (+ value ${valueHbar}); fees so far ${feesSoFar().toFixed(3)} of ${LIMIT_HBAR}`);
  if (opts.stopAbove && worst > opts.stopAbove) throw new Error(`STOP: ${label} may cost ${worst.toFixed(2)} HBAR, over ${opts.stopAbove}`);
  if (feesSoFar() + worst > LIMIT_HBAR) throw new Error(`STOP: fees so far ${feesSoFar().toFixed(3)} + ${worst.toFixed(3)} would pass ${LIMIT_HBAR} HBAR`);
  const resp = await wallet.sendTransaction({ ...tx, gasLimit: (gas * 13n) / 10n });
  const rc = (await resp.wait())!;
  const fee = await chargedFee(rc.hash);
  dep.ledger.push({ label, tx: rc.hash, gasUsed: rc.gasUsed.toString(), feeHbar: fee, valueHbar, status: rc.status });
  save();
  console.log(`[${label}] tx ${rc.hash} status ${rc.status} gasUsed ${rc.gasUsed} fee ${fee} HBAR | fees total ${feesSoFar().toFixed(3)} | outflow total ${outflowSoFar().toFixed(3)} | https://hashscan.io/mainnet/transaction/${rc.hash}`);
  if (rc.status !== 1) throw new Error(`${label} failed`);
  return rc;
}

const [cmd, a1, a2, a3] = process.argv.slice(2);
dep.accounts.holdfastAgent = { id: '0.0.10978103', evm: wallet.address };
dep.accounts.plainAgent = { evm: new ethers.Wallet(key(plainEnv)).address };

function paramsFor(name: 'plain' | 'holdfast') {
  return {
    feed: dep.contracts.chainlinkHbarUsd,
    router: ROUTER,
    usd: USDC,
    whbar: WHBAR,
    owner: wallet.address,
    agent: name === 'plain' ? dep.accounts.plainAgent.evm : wallet.address,
    fee: 10_000_000n,
    agentShareBps: 6000n,
    dipBps: 500n,
    jumpBps: 300n,
    jumpWindow: 3600n,
    dailyBudgetUsd6: 500_000n,
    maxSlippageBps: 300n,
    refundDelay: 1800n,
    maxTextBytes: 280n,
    autoCheckpoint: false,
    checkpointPeriod: 86_400n,
    scheduleOnAttempt: false,
  };
}

if (cmd === 'plan') {
  const bal = await provider.getBalance(wallet.address);
  const price = (await provider.getFeeData()).gasPrice ?? 0n;
  console.log('account', wallet.address, 'balance', hbar(bal), 'HBAR; gas price', price.toString());
  const feed = new ethers.Contract(dep.contracts.chainlinkHbarUsd, ['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)', 'function decimals() view returns (uint8)'], provider);
  const r = await feed.latestRoundData!();
  console.log('chainlink HBAR/USD', Number(r[1]) / 1e8, 'updated', new Date(Number(r[3]) * 1000).toISOString());
  const factory = new ethers.ContractFactory(art.abi, art.bytecode, wallet);
  for (const n of ['plain', 'holdfast'] as const) {
    const data = (await factory.getDeployTransaction(paramsFor(n))).data!;
    const gas = await provider.estimateGas({ from: wallet.address, data });
    console.log(`deploy ${n}: estimate ${gas} gas = up to ${hbar(gas * price).toFixed(3)} HBAR`);
  }
} else if (cmd === 'fund-plain') {
  const amount = ethers.parseEther(a1!);
  await send('send HBAR to the plain agent account', { to: dep.accounts.plainAgent.evm, value: amount, gasLimit: 1_000_000 }, Number(a1));
} else if (cmd === 'deploy') {
  const name = a1 as 'plain' | 'holdfast';
  if (dep.escrows[name]) throw new Error(`${name} already deployed`);
  const factory = new ethers.ContractFactory(art.abi, art.bytecode, wallet);
  const data = (await factory.getDeployTransaction(paramsFor(name))).data!;
  const rc = await send(`deploy ${name} escrow`, { data }, 0, { stopAbove: DEPLOY_STOP_HBAR });
  const address = rc.contractAddress!;
  const info: any = await (await fetch(`${MIRROR}/contracts/${address}`)).json();
  dep.escrows[name] = { address, contractId: info.contract_id, deployTx: rc.hash, gasUsed: rc.gasUsed.toString(), agent: paramsFor(name).agent, params: Object.fromEntries(Object.entries(paramsFor(name)).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])) };
  save();
  console.log(name, address, info.contract_id);
} else if (cmd === 'setup') {
  const name = a1 as 'plain' | 'holdfast';
  const e = dep.escrows[name];
  const c = new ethers.Contract(e.address, art.abi, wallet);
  const out: any = (e.setup ??= {});
  const assoc = await send(`${name}: associate`, { to: e.address, data: c.interface.encodeFunctionData('associate'), gasLimit: 2_500_000 });
  out.associateTx = assoc.hash;
  if (Number(a2) > 0) out.floatTx = (await send(`${name}: float`, { to: e.address, value: ethers.parseEther(a2!), gasLimit: 1_000_000 }, Number(a2))).hash;
  if (Number(a3) > 0) out.seedPotTx = (await send(`${name}: seed pot`, { to: e.address, data: c.interface.encodeFunctionData('seedPot'), value: ethers.parseEther(a3!), gasLimit: 300_000 }, Number(a3))).hash;
  save();
} else if (cmd === 'swap') {
  const router = new ethers.Contract(ROUTER, ['function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])', 'function getAmountsOut(uint256,address[]) view returns (uint256[])'], wallet);
  const amount = ethers.parseUnits(a1!, 18);
  const outs = await router.getAmountsOut!(ethers.parseUnits(a1!, 8), [WHBAR, USDC]);
  console.log('router quote for', a1, 'HBAR ->', Number(outs[1]) / 1e6, 'USDC');
  const minOut = (BigInt(outs[1]) * 97n) / 100n;
  const data = router.interface.encodeFunctionData('swapExactETHForTokens', [minOut, [WHBAR, USDC], wallet.address, Math.floor(Date.now() / 1000) + 600]);
  await send('swap HBAR to USDC on the V1 router', { to: ROUTER, data, value: amount, gasLimit: 1_500_000 }, Number(a1));
} else if (cmd === 'associate-usdc') {
  const hts = new ethers.Interface(['function associateToken(address,address) returns (int64)']);
  await send('holdfast account: associate USDC', { to: '0x0000000000000000000000000000000000000167', data: hts.encodeFunctionData('associateToken', [wallet.address, USDC]), gasLimit: 1_000_000 });
} else if (cmd === 'routes') {
  // gas estimates only: the approvals are real (tiny) transactions, the swaps are never sent
  const amt = ethers.parseUnits(a1 ?? '0.02', 6);
  const V2 = idToEvm(dep.contracts.saucerSwapV2SwapRouter);
  const erc = new ethers.Interface(['function approve(address,uint256) returns (bool)']);
  for (const [who, to] of [['V1 router', ROUTER], ['V2 router', V2]] as const) await send(`approve USDC for the ${who}`, { to: USDC, data: erc.encodeFunctionData('approve', [to, amt]), gasLimit: 1_000_000 });
  const v1 = new ethers.Interface(['function swapExactTokensForTokens(uint256,uint256,address[],address,uint256) returns (uint256[])', 'function swapExactTokensForETH(uint256,uint256,address[],address,uint256) returns (uint256[])']);
  const v2 = new ethers.Interface(['function exactInput((bytes path,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum)) payable returns (uint256)']);
  const dl = Math.floor(Date.now() / 1000) + 600;
  const path = ethers.concat([USDC, '0x0005dc', WHBAR]);
  const price = (await provider.getFeeData()).gasPrice ?? 0n;
  const routes: Record<string, string> = {
    'V1 USDC->WHBAR (swapExactTokensForTokens)': v1.encodeFunctionData('swapExactTokensForTokens', [amt, 0n, [USDC, WHBAR], wallet.address, dl]),
  };
  const res: Record<string, unknown> = {};
  for (const [k, data] of Object.entries(routes)) res[k] = await provider.estimateGas({ from: wallet.address, to: ROUTER, data });
  res['V1 USDC->HBAR (swapExactTokensForETH)'] = await provider.estimateGas({ from: wallet.address, to: ROUTER, data: v1.encodeFunctionData('swapExactTokensForETH', [amt, 0n, [USDC, WHBAR], wallet.address, dl]) }).catch((e) => `reverted: ${String(e.shortMessage ?? e).slice(0, 100)}`);
  res['V2 exactInput USDC->WHBAR fee 1500'] = await provider.estimateGas({ from: wallet.address, to: V2, data: v2.encodeFunctionData('exactInput', [{ path, recipient: wallet.address, deadline: dl, amountIn: amt, amountOutMinimum: 0n }]) }).catch((e) => `reverted: ${String(e.shortMessage ?? e).slice(0, 100)}`);
  for (const [k, g] of Object.entries(res)) console.log(k, '->', typeof g === 'bigint' ? `${g} gas = up to ${hbar(g * price).toFixed(3)} HBAR` : g);
  dep.routeEstimates = Object.fromEntries(Object.entries(res).map(([k, g]) => [k, typeof g === 'bigint' ? g.toString() : g]));
  save();
} else if (cmd === 'fund-usdc') {
  const e = dep.escrows[a1!];
  const usdc = new ethers.Contract(USDC, ['function transfer(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)'], wallet);
  await send(`${a1}: send USDC to the escrow`, { to: USDC, data: usdc.interface.encodeFunctionData('transfer', [e.address, ethers.parseUnits(a2!, 6)]), gasLimit: 1_000_000 });
} else {
  throw new Error('unknown command');
}
process.exit(0);
