/** Moves test HBAR from the operator to the sponsor account that funds free player accounts: tsx src/fund-sponsor.ts <hbar> */
import { AccountId, Hbar, TransferTransaction } from '@hashgraph/sdk';
import { loadEnv, operatorClient } from './lib-sdk.js';

const amount = Number(process.argv[2]);
if (!(amount > 0 && amount <= 50)) throw new Error('usage: fund-sponsor.ts <hbar between 0 and 50>');
const { client, accountId } = operatorClient();
const sponsor = AccountId.fromString(loadEnv('/etc/crashtest/sponsor-testnet.env').ACCOUNT_ID!);
const r = await new TransferTransaction().addHbarTransfer(accountId, new Hbar(-amount)).addHbarTransfer(sponsor, new Hbar(amount)).execute(client);
await r.getReceipt(client);
console.log('sent', amount, 'HBAR to', sponsor.toString(), r.transactionId.toString());
client.close();
