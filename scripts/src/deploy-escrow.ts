/**
 * Deploys and sets up one agent escrow on Hedera testnet.
 *
 *   tsx src/deploy-escrow.ts labfeed lab
 *   tsx src/deploy-escrow.ts deploy <plain|holdfast|lab>
 *   tsx src/deploy-escrow.ts setup  <plain|holdfast|lab> <floatHbar> <potHbar> <tusd>
 *
 * `lab` is a scenario escrow on a feed we control, used to replay every rule on testnet.
 *
 * Addresses are recorded in deployments/hedera-testnet.json.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, TokenId, TransferTransaction } from '@hashgraph/sdk';
import { ethers } from 'ethers';
import { idToEvm } from './ids.js';
import { readArtifact, walletFromEnv } from './lib-eth.js';
import { operatorClient, loadEnv } from './lib-sdk.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const depPath = join(repo, 'deployments', 'hedera-testnet.json');
const dep: any = JSON.parse(readFileSync(depPath, 'utf8'));
const save = () => writeFileSync(depPath, JSON.stringify(dep, null, 2) + '\n');

const [cmd, name] = process.argv.slice(2);
if (!name || !['plain', 'holdfast', 'lab'].includes(name)) throw new Error('name must be plain, holdfast or lab');
const lab = name === 'lab';
const agentEnv = loadEnv(`/etc/crashtest/agent-${lab ? 'plain' : name}-testnet.env`);
const art = readArtifact(join(repo, 'contracts', 'out', 'CrashTestEscrow.sol', 'CrashTestEscrow.json'));
const wallet = walletFromEnv('/etc/crashtest/operator-testnet.env');

dep.escrows ??= {};

if (cmd === 'labfeed') {
  const f = readArtifact(join(repo, 'contracts', 'out', 'Mocks.sol', 'MockFeed.json'));
  const c = await new ethers.ContractFactory(f.abi, f.bytecode, wallet).deploy({ gasLimit: 1_500_000 });
  const rc = await c.deploymentTransaction()!.wait();
  dep.lab = { ...(dep.lab ?? {}), feed: await c.getAddress(), feedDeployTx: rc!.hash };
  save();
  console.log('lab feed', dep.lab.feed);
} else if (cmd === 'deploy') {
  if (dep.escrows[name]) throw new Error(`${name} already deployed`);
  const params = {
    feed: lab ? dep.lab.feed : dep.contracts.chainlinkHbarUsd,
    router: idToEvm(dep.contracts.saucerSwapV1Router),
    usd: dep.tUSD.evm,
    whbar: idToEvm(dep.contracts.whbar),
    owner: wallet.address,
    agent: agentEnv.EVM_ADDRESS,
    fee: 10_000_000n, // 0.1 HBAR in tinybars
    agentShareBps: 6000n,
    dipBps: 500n,
    jumpBps: 300n,
    jumpWindow: 3600n,
    dailyBudgetUsd6: 500_000n, // 0.5 tUSD, sized to the testnet pool
    maxSlippageBps: 300n,
    refundDelay: lab ? 120n : 1800n,
    maxTextBytes: 280n,
    autoCheckpoint: true,
    checkpointPeriod: lab ? 180n : 86_400n,
    scheduleOnAttempt: process.env.SCHED_ON_ATTEMPT === '1',
  };
  const factory = new ethers.ContractFactory(art.abi, art.bytecode, wallet);
  const c = await factory.deploy(params, { gasLimit: Number(process.env.GAS ?? 5_000_000) });
  const rc = await c.deploymentTransaction()!.wait();
  const address = await c.getAddress();
  dep.escrows[name] = { address, deployTx: rc!.hash, gasUsed: rc!.gasUsed.toString(), agent: agentEnv.ACCOUNT_ID, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])) };
  save();
  console.log(name, address, 'gasUsed', rc!.gasUsed.toString(), rc!.hash);
} else if (cmd === 'setup') {
  const [floatHbar = 0, potHbar = 0, tusd = 0] = process.argv.slice(4).map(Number);
  const e = dep.escrows[name];
  const c = new ethers.Contract(e.address, art.abi, wallet);
  const out: any = (e.setup ??= {});
  const r1 = await (await (c as any).associate({ gasLimit: Number(process.env.ASSOC_GAS ?? 2_500_000) })).wait();
  out.associateTx = r1.hash; out.associateGas = r1.gasUsed.toString();
  console.log('associate', r1.hash, r1.gasUsed.toString());
  const { client, accountId } = operatorClient();
  const contractId = (await (await fetch(`https://testnet.mirrornode.hedera.com/api/v1/contracts/${e.address}`)).json() as any).contract_id as string;
  e.contractId = contractId;
  const tx = await new TransferTransaction().addTokenTransfer(TokenId.fromString(dep.tUSD.tokenId), accountId, -Math.round(tusd * 1e6)).addTokenTransfer(TokenId.fromString(dep.tUSD.tokenId), AccountId.fromString(contractId), Math.round(tusd * 1e6)).execute(client);
  await tx.getReceipt(client);
  out.fundUsdTx = tx.transactionId.toString();
  console.log('funded tUSD', tusd, tx.transactionId.toString());
  client.close();
  if (floatHbar > 0) {
    const t = await (await wallet.sendTransaction({ to: e.address, value: ethers.parseEther(String(floatHbar)), gasLimit: 1_000_000 })).wait();
    out.floatTx = t!.hash;
  }
  if (potHbar > 0) {
    const t = await (await (c as any).seedPot({ value: ethers.parseEther(String(potHbar)), gasLimit: 300_000 })).wait();
    out.seedPotTx = t.hash;
  }
  save();
  console.log('setup done', JSON.stringify(out));
} else {
  throw new Error('unknown command');
}
