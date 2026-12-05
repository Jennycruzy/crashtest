/** Measures gas/fee of the candidate swap routes on testnet (operator account, tiny amounts). */
import { AccountAllowanceApproveTransaction, ContractExecuteTransaction, ContractId, TokenId } from '@hashgraph/sdk';
import { ethers } from 'ethers';
import { idToEvm } from './ids.js';
import { operatorClient } from './lib-sdk.js';

const { client, accountId } = operatorClient();
const op = '0xb2b8ebf2f0b02e62f15986262a83c11ea041ef5b';
const V1 = '0.0.19264', V2 = '0.0.1414040';
const WHBAR = idToEvm('0.0.15058'), SAUCE = idToEvm('0.0.1183558'), TUSD = idToEvm('0.0.11744291');
const dl = () => Math.floor(Date.now() / 1000) + 600;

async function approve(token: string, spender: string, amt: number) {
  await (await new AccountAllowanceApproveTransaction().approveTokenAllowance(TokenId.fromString(token), accountId, spender, amt).execute(client)).getReceipt(client);
}
async function exec(label: string, router: string, data: string, gas: number) {
  const tx = await new ContractExecuteTransaction().setContractId(ContractId.fromString(router)).setGas(gas).setFunctionParameters(Buffer.from(data.slice(2), 'hex')).execute(client);
  const rec = await tx.getRecord(client);
  console.log(label, rec.receipt.status.toString(), 'gasUsed', rec.contractFunctionResult?.gasUsed.toString(), 'fee HBAR', rec.transactionFee.toString(), tx.transactionId.toString());
}
const which = process.argv[2];
if (which === 'v1tt-sauce' || which === 'v1tt-tusd') {
  const tok = which === 'v1tt-sauce' ? SAUCE : TUSD, amt = which === 'v1tt-sauce' ? 1_000_000n : 50_000n;
  if (which === 'v1tt-sauce') await approve('0.0.1183558', V1, 5_000_000);
  const i = new ethers.Interface(['function swapExactTokensForTokens(uint256,uint256,address[],address,uint256)']);
  await exec(`V1 ${which} (token -> WHBAR token)`, V1, i.encodeFunctionData('swapExactTokensForTokens', [amt, 1n, [tok, WHBAR], op, dl()]), 1_500_000);
} else if (which === 'v1eth-sauce') {
  const i = new ethers.Interface(['function swapExactTokensForETH(uint256,uint256,address[],address,uint256)']);
  await exec('V1 SAUCE -> HBAR (swapExactTokensForETH)', V1, i.encodeFunctionData('swapExactTokensForETH', [1_000_000n, 1n, [SAUCE, WHBAR], op, dl()]), 1_500_000);
} else if (which === 'v2-sauce') {
  await approve('0.0.1183558', V2, 5_000_000);
  const path = ethers.solidityPacked(['address', 'uint24', 'address'], [SAUCE, 3000, WHBAR]);
  const i = new ethers.Interface(['function exactInput((bytes path,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum)) payable returns (uint256)']);
  await exec('V2 SAUCE -> WHBAR token (exactInput, fee 3000)', V2, i.encodeFunctionData('exactInput', [{ path, recipient: op, deadline: dl(), amountIn: 1_000_000n, amountOutMinimum: 1n }]), 2_000_000);
}
client.close();
