import { AccountId, Client, ContractExecuteTransaction, ContractFunctionParameters, ContractId, PrivateKey } from '@hashgraph/sdk';
import { NETS, type NetKey } from './config.js';
import { mirrorGet } from './mirror.js';

export interface SpendingPaid {
  txId: string;
  hashscan: string;
  contractId: string;
}

/** Looks up the EVM address of a Hedera account on the mirror node. */
export async function evmOf(accountId: string, net: NetKey = 'testnet'): Promise<string> {
  const j: any = await mirrorGet(net, `/accounts/${accountId}`, 60_000);
  const evm = String(j?.evm_address ?? '');
  if (!/^0x[0-9a-fA-F]{40}$/.test(evm)) throw new Error(`could not resolve the EVM address of ${accountId}`);
  return evm;
}

/**
 * Pays `amountTinybars` HBAR to `payToAccount` from the hirer's spending account contract. The contract, not this
 * code, enforces the per-payment cap, the daily cap and the allowlist, so a refused payment reverts on chain.
 * Sent as a Hedera contract call from the hirer's own account, so the result is an ordinary Hedera transaction id.
 */
export async function payFromSpendingAccount(hirerKey: string, hirerAccountId: string, contractId: string, payToAccount: string, amountTinybars: bigint, net: NetKey = 'testnet'): Promise<SpendingPaid> {
  const to = await evmOf(payToAccount, net);
  const client = (net === 'mainnet' ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(hirerAccountId), PrivateKey.fromStringECDSA(hirerKey.replace(/^0x/, '')));
  try {
    const tx = await new ContractExecuteTransaction()
      .setContractId(ContractId.fromString(contractId))
      .setGas(120_000)
      .setFunction('pay', new ContractFunctionParameters().addAddress(to).addUint256(Number(amountTinybars)))
      .execute(client);
    await tx.getReceipt(client);
    const txId = tx.transactionId.toString();
    return { txId, hashscan: `${NETS[net].explorer}/transaction/${txId}`, contractId };
  } finally {
    client.close();
  }
}

/** True when the Agent Accounts route cannot be used at all (no mandate for this key, or the service is unreachable). */
export function agentAccountUnavailable(e: unknown): boolean {
  const m = e instanceof Error ? `${e.message} ${(e as any).cause?.message ?? ''}` : String(e);
  return /not authorised on any agent account|no mandate|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|Unexpected (token|end)|is not valid JSON|HTTP 5\d\d/i.test(m);
}
