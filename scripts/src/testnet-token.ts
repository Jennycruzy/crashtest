/**
 * Creates the testnet dollar token (tUSD) and its SaucerSwap V1 pool against WHBAR.
 * Idempotent: progress is stored in deployments/hedera-testnet.json.
 *
 *   tsx src/testnet-token.ts create | approve | pool <hbar> | swap
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AccountAllowanceApproveTransaction, ContractExecuteTransaction, ContractId, Hbar, HbarUnit, TokenCreateTransaction,
  TokenId, TokenSupplyType, TokenType,
} from '@hashgraph/sdk';
import { ethers } from 'ethers';
import { idToEvm } from './ids.js';
import { operatorClient } from './lib-sdk.js';

const here = dirname(fileURLToPath(import.meta.url));
const depPath = join(here, '..', '..', 'deployments', 'hedera-testnet.json');
const dep: any = existsSync(depPath) ? JSON.parse(readFileSync(depPath, 'utf8')) : {};
const save = () => writeFileSync(depPath, JSON.stringify(dep, null, 2) + '\n');

const ROUTER = '0.0.19264';
const WHBAR = '0.0.15058';
const FEED = '0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a';
const prov = new ethers.JsonRpcProvider('https://testnet.hashio.io/api', 296, { staticNetwork: true });
const { client, accountId } = operatorClient();
const opEvm = '0xb2b8ebf2f0b02e62f15986262a83c11ea041ef5b';

async function chainlinkPrice(): Promise<number> {
  const c = new ethers.Contract(FEED, ['function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)'], prov);
  return Number((await c.latestRoundData!())[1]) / 1e8;
}

async function getBalance(): Promise<number> {
  const a = await (await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${accountId}`)).json() as any;
  return Number(a.balance.balance) / 1e8;
}
const cmd = process.argv[2];
if (cmd === 'create') {
  if (dep.tUSD?.tokenId) throw new Error('tUSD already created');
  const tx = await new TokenCreateTransaction()
    .setTokenName('Crash Test USD').setTokenSymbol('tUSD').setDecimals(6)
    .setTokenType(TokenType.FungibleCommon).setSupplyType(TokenSupplyType.Infinite)
    .setInitialSupply(1_000_000n * 1_000_000n)
    .setTreasuryAccountId(accountId).setAdminKey(client.operatorPublicKey!).setSupplyKey(client.operatorPublicKey!)
    .setTokenMemo('Testnet dollar token for Crash Test').execute(client);
  const rc = await tx.getReceipt(client);
  dep.network = 'hedera-testnet';
  dep.tUSD = { tokenId: rc.tokenId!.toString(), evm: idToEvm(rc.tokenId!.toString()), decimals: 6, symbol: 'tUSD', treasury: accountId.toString(), createTx: tx.transactionId.toString() };
  save();
  console.log('created', dep.tUSD);
} else if (cmd === 'approve') {
  const tx = await new AccountAllowanceApproveTransaction()
    .approveTokenAllowance(TokenId.fromString(dep.tUSD.tokenId), accountId, ROUTER, 1_000_000n * 1_000_000n).execute(client);
  await tx.getReceipt(client);
  console.log('approved router', tx.transactionId.toString());
} else if (cmd === 'pool') {
  const hbar = Number(process.argv[3]);
  const extraFeeHbar = Number(process.argv[4] ?? 0);
  const price = await chainlinkPrice();
  const tusd = BigInt(Math.round(hbar * price * 1e6));
  console.log(`price ${price}, adding ${hbar} HBAR + ${Number(tusd) / 1e6} tUSD, extra fee ${extraFeeHbar}`);
  const iface = new ethers.Interface(['function addLiquidityETHNewPool(address token,uint256 amountTokenDesired,uint256 amountTokenMin,uint256 amountETHMin,address to,uint256 deadline) payable']);
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const data = iface.encodeFunctionData('addLiquidityETHNewPool', [dep.tUSD.evm, tusd, tusd * 95n / 100n, BigInt(Math.round(hbar * 1e8 * 0.95)), opEvm, deadline]);
  const tx = await new ContractExecuteTransaction().setContractId(ContractId.fromString(ROUTER)).setGas(Number(process.env.GAS ?? 3_200_000))
    .setPayableAmount(Hbar.from(hbar + extraFeeHbar, HbarUnit.Hbar)).setFunctionParameters(Buffer.from(data.slice(2), 'hex')).execute(client);
  const rec = await tx.getRecord(client);
  console.log('status', rec.receipt.status.toString(), 'tx', tx.transactionId.toString(), 'fee', rec.transactionFee.toString(), 'gasUsed', rec.contractFunctionResult?.gasUsed.toString());
  dep.pool = { ...(dep.pool ?? {}), lastAddLiquidityTx: tx.transactionId.toString(), hbar: hbar, tUSD: Number(tusd) / 1e6, chainlinkPriceAtAdd: price };
  save();
} else if (cmd === 'record') {
  const f = new ethers.Contract(idToEvm('0.0.9959'), ['function getPair(address,address) view returns (address)'], prov);
  const pair: string = await f.getPair!(dep.tUSD.evm, idToEvm(WHBAR));
  const p = new ethers.Contract(pair, ['function getReserves() view returns (uint112,uint112,uint32)', 'function token0() view returns (address)'], prov);
  const [r0, r1] = await p.getReserves!();
  const t0: string = await p.token0!();
  const tusdIsToken0 = t0.toLowerCase() === dep.tUSD.evm.toLowerCase();
  dep.pool = { ...dep.pool, pair, factory: '0.0.9959', router: ROUTER, whbar: WHBAR, reservesTUSD: Number(tusdIsToken0 ? r0 : r1) / 1e6, reservesHBAR: Number(tusdIsToken0 ? r1 : r0) / 1e8 };
  save();
  console.log(dep.pool);
} else if (cmd === 'swap') {
  const amt = BigInt(Math.round(Number(process.argv[3] ?? 1) * 1e6));
  const iface = new ethers.Interface(['function swapExactTokensForETH(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline)']);
  const data = iface.encodeFunctionData('swapExactTokensForETH', [amt, 1n, [dep.tUSD.evm, idToEvm(WHBAR)], opEvm, Math.floor(Date.now() / 1000) + 600]);
  const before = await getBalance();
  const tx = await new ContractExecuteTransaction().setContractId(ContractId.fromString(ROUTER)).setGas(Number(process.env.GAS ?? 700_000))
    .setFunctionParameters(Buffer.from(data.slice(2), 'hex')).execute(client);
  const rec = await tx.getRecord(client);
  const after = await getBalance();
  console.log('status', rec.receipt.status.toString(), 'tx', tx.transactionId.toString(), 'fee', rec.transactionFee.toString(), 'gasUsed', rec.contractFunctionResult?.gasUsed.toString(), 'balance change HBAR', after - before);
  dep.pool = { ...dep.pool, swapTestTx: tx.transactionId.toString(), swapTestGasUsed: rec.contractFunctionResult?.gasUsed.toString() };
  save();
} else if (cmd === 'rebalance') {
  // buy tUSD with HBAR until the pool price matches Chainlink again
  const price = await chainlinkPrice();
  const hbarR = dep.pool.reservesHBAR as number;
  const tusdR = dep.pool.reservesTUSD as number;
  const target = Math.sqrt((hbarR * tusdR) / price);
  const hbarIn = (target - hbarR) / 0.997;
  console.log(`price ${price}, sending ${hbarIn.toFixed(2)} HBAR`);
  const iface = new ethers.Interface(['function swapExactETHForTokens(uint256 amountOutMin,address[] path,address to,uint256 deadline) payable']);
  const data = iface.encodeFunctionData('swapExactETHForTokens', [1n, [idToEvm(WHBAR), dep.tUSD.evm], opEvm, Math.floor(Date.now() / 1000) + 600]);
  const tx = await new ContractExecuteTransaction().setContractId(ContractId.fromString(ROUTER)).setGas(1_500_000)
    .setPayableAmount(Hbar.fromTinybars(Math.round(hbarIn * 1e8))).setFunctionParameters(Buffer.from(data.slice(2), 'hex')).execute(client);
  const rec = await tx.getRecord(client);
  console.log('status', rec.receipt.status.toString(), 'tx', tx.transactionId.toString(), 'gasUsed', rec.contractFunctionResult?.gasUsed.toString());
  dep.pool = { ...dep.pool, rebalanceTx: tx.transactionId.toString() };
  save();
} else {
  throw new Error('unknown command');
}
client.close();
