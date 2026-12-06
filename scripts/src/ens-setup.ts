/**
 * Registers jennycruzy.eth on Ethereum mainnet (ENSv2) and sets up the agent names, one stage at a time.
 * Every transaction re-reads the gas price, estimates its gas and stops before the total ETH spent would pass
 * the limit. Progress is kept in deployments/ens-mainnet.json, so a stage that is done is skipped.
 *
 *   tsx src/ens-setup.ts register     approve, resolver, subregistry, commit, reveal
 *   tsx src/ens-setup.ts subnames     plain and holdfast
 *   tsx src/ens-setup.ts grant        referee may write crashtest.rating; test the other-key revert
 *   tsx src/ens-setup.ts records <plain|holdfast>
 *   tsx src/ens-setup.ts rating <plain|holdfast>   the referee key writes the latest signed rating
 *   tsx src/ens-setup.ts window [write]   text records for the challenge window on plain: estimate, or write when the admin keeps 0.0005 ETH
 *   tsx src/ens-setup.ts status
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { loadEnv } from './lib-sdk.js';

const RPC = process.env.ETH_RPC_URL ?? 'https://ethereum-rpc.publicnode.com';
const LIMIT_ETH = Number(process.env.ENS_GAS_LIMIT_ETH ?? 0.0028);
const PRIORITY = ethers.parseUnits('0.03', 'gwei');
const PARENT = 'jennycruzy.eth';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const REGISTRAR = '0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81';
const ENS_CLI = '/opt/crashtest-tools/node_modules/.bin/ens';
const SITE = 'https://crashtest.38-49-219-205.sslip.io';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const statePath = join(repo, 'deployments', 'ens-mainnet.json');
const state: any = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { chain: 'ethereum-mainnet', name: PARENT, txs: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');

const provider = new ethers.JsonRpcProvider(RPC, 1, { staticNetwork: true });
const key = (f: string) => {
  const k = loadEnv(f).PRIVATE_KEY!;
  return k.startsWith('0x') ? k : `0x${k}`;
};
const admin = new ethers.Wallet(key('/etc/crashtest/ens-admin.env'), provider);
const referee = new ethers.Wallet(key('/etc/crashtest/referee.env'), provider);

const spentEth = (): number => state.txs.reduce((a: number, t: any) => a + t.costEth, 0);

async function send(wallet: ethers.Wallet, label: string, to: string, data: string, value = 0n) {
  if (state.txs.some((t: any) => t.label === label)) {
    console.log(`skip (done): ${label}`);
    return;
  }
  const block = await provider.getBlock('latest');
  const base = block!.baseFeePerGas!;
  const est = await provider.estimateGas({ from: wallet.address, to, data, value });
  const gasLimit = (est * 125n) / 100n;
  const price = base + PRIORITY;
  const estCost = Number(ethers.formatEther(est * price));
  console.log(`${label}: gas price ${ethers.formatUnits(price, 'gwei')} gwei, estimate ${est} gas = ${estCost.toFixed(6)} ETH, spent so far ${spentEth().toFixed(6)}`);
  if (spentEth() + estCost > LIMIT_ETH) {
    console.log(`STOP: ${label} would take the total over ${LIMIT_ETH} ETH`);
    process.exit(3);
  }
  const tx = await wallet.sendTransaction({ to, data, value, gasLimit, maxFeePerGas: (base * 125n) / 100n + PRIORITY, maxPriorityFeePerGas: PRIORITY, type: 2 });
  const rc = await tx.wait();
  if (!rc || rc.status !== 1) throw new Error(`${label} failed: ${tx.hash}`);
  const costEth = Number(ethers.formatEther(rc.gasUsed * rc.gasPrice));
  state.txs.push({ label, from: wallet.address, hash: tx.hash, gasUsed: rc.gasUsed.toString(), costEth });
  save();
  console.log(`  done ${tx.hash} gas ${rc.gasUsed} cost ${costEth.toFixed(6)} ETH`);
}

const ens = (args: string[]) => JSON.parse(execFileSync(ENS_CLI, [...args, '--format', 'json'], { env: { ...process.env, ETH_RPC_URL: RPC }, encoding: 'utf8' }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const RESOLVER_ABI = [
  'function multicall(bytes[] data) returns (bytes[])',
  'function setText(bytes name, string key, string value)',
  'function setData(bytes name, string key, bytes value)',
  'function setAddress(bytes name, uint256 coinType, bytes value)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)',
  'function decodeSetter(bytes setter) pure returns (bytes arg, uint256 resource, uint256 roleBitmap)',
  'function roles(uint256 resource, address account) view returns (uint256)',
];
const rIface = new ethers.Interface(RESOLVER_ABI);
const dns = (n: string) => ethers.dnsEncode(n, 255);

async function register() {
  const A = admin.address;
  const rec = [
    { type: 'address', address: A, coinType: 60 },
    { type: 'text', key: 'description', value: 'Crash Test: AI trading agents with public crash ratings on Hedera' },
    { type: 'text', key: 'crashtest.referee', value: referee.address },
  ];
  const rd = ens(['resolver', 'deploy', A, '--name', PARENT, '--records', JSON.stringify(rec)]);
  state.resolver = rd.resolver;
  save();
  await send(admin, 'deploy resolver', rd.to, rd.data);
  const sd = ens(['subregistry', 'deploy', PARENT, '--deployer', A]);
  state.subregistry = sd.subregistry;
  save();
  await send(admin, 'deploy subregistry', sd.to, sd.data);
  const price = ens(['price', PARENT]);
  const usdc = new ethers.Contract(USDC, ['function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)'], provider);
  if ((await usdc.allowance!(A, REGISTRAR)) < BigInt(price.total)) await send(admin, 'approve usdc', USDC, new ethers.Interface(['function approve(address,uint256)']).encodeFunctionData('approve', [REGISTRAR, price.total]));
  let c = state.commit;
  if (!c) {
    const cm = ens(['register', 'commit', PARENT, '--owner', A, '--resolver', state.resolver, '--subregistry', state.subregistry]);
    c = state.commit = { secret: cm.secret, commitment: cm.commitment, at: Math.floor(Date.now() / 1000) };
    save();
    await send(admin, 'register commit', cm.to, cm.data);
    c.at = Math.floor(Date.now() / 1000);
    save();
  }
  const wait = c.at + 70 - Math.floor(Date.now() / 1000);
  if (wait > 0) await sleep(wait * 1000);
  const rv = ens(['register', 'reveal', PARENT, '--owner', A, '--secret', c.secret, '--resolver', state.resolver, '--subregistry', state.subregistry]);
  await send(admin, 'register reveal', rv.to, rv.data);
  console.log(JSON.stringify(ens(['whois', PARENT])));
}

async function subnames() {
  for (const n of ['plain', 'holdfast']) {
    const r = ens(['subname', 'create', `${n}.${PARENT}`, '--owner', admin.address, '--resolver', state.resolver]);
    await send(admin, `create ${n}`, r.to, r.data);
  }
}

async function grant() {
  const setter = rIface.encodeFunctionData('setText', [dns(PARENT), 'crashtest.rating', '']);
  const r = new ethers.Contract(state.resolver, RESOLVER_ABI, provider);
  const dec = await r.decodeSetter!(setter);
  state.ratingResource = dec.resource.toString();
  state.ratingRoleBitmap = dec.roleBitmap.toString();
  save();
  await send(admin, 'let the referee set crashtest.rating', state.resolver, rIface.encodeFunctionData('grantSetterRoles', [setter, referee.address]));
  const has = await r.hasRoles!(dec.resource, dec.roleBitmap, referee.address);
  console.log('referee has the role:', has);
  if (!state.refereeFunded) {
    const amt = ethers.parseEther(process.env.REFEREE_ETH ?? '0.00025');
    await send(admin, 'send a little ETH to the referee', referee.address, '0x', amt);
    state.refereeFunded = true;
    save();
  }
  // acceptance checks, run as calls only (no gas): the referee may write the rating, nothing else
  const other = ethers.Wallet.createRandom().address;
  const call = (from: string, k: string) => provider.call({ from, to: state.resolver, data: rIface.encodeFunctionData('setText', [dns(`holdfast.${PARENT}`), k, 'x']) });
  const out: Record<string, string> = {};
  for (const [who, from, k] of [['referee writes crashtest.rating', referee.address, 'crashtest.rating'], ['referee writes description', referee.address, 'description'], ['other key writes crashtest.rating', other, 'crashtest.rating']] as const) {
    try {
      await call(from, k);
      out[who] = 'allowed';
    } catch (e: any) {
      out[who] = `reverts (${String(e.shortMessage ?? e.message).slice(0, 80)})`;
    }
  }
  state.accessChecks = out;
  save();
  console.log(out);
}

const nodeOf = (n: string) => ethers.namehash(n);
const abiEnc = (t: string[], v: any[]) => ethers.AbiCoder.defaultAbiCoder().encode(t, v);
const ENC_ADDR = (a: string) => ethers.getAddress(a);

async function records(agent: string) {
  const name = `${agent}.${PARENT}`;
  const tn = JSON.parse(readFileSync(join(repo, 'deployments', 'hedera-testnet.json'), 'utf8'));
  const mn = JSON.parse(readFileSync(join(repo, 'deployments', 'hedera-mainnet.json'), 'utf8'));
  const escT = ENC_ADDR(tn.escrows[agent].address);
  const escM = ENC_ADDR(mn.escrows[agent].address);
  const fp = tn.fingerprints[agent].current as string;
  const reader = agent === 'holdfast';
  const nm = dns(name);
  const calls: string[] = [];
  const text = (k: string, v: string) => calls.push(rIface.encodeFunctionData('setText', [nm, k, v]));
  const data = (k: string, v: string) => calls.push(rIface.encodeFunctionData('setData', [nm, k, v]));
  const addr = (coin: bigint | number, a: string) => calls.push(rIface.encodeFunctionData('setAddress', [nm, coin, a]));

  text('description', reader ? 'Trading agent on Hedera. Reads news through a reader step. Public crash rating.' : 'Trading agent on Hedera. Reads raw news text. Public crash rating.');
  text('agent-context', JSON.stringify({ product: 'Crash Test', role: 'defender', reader, networks: [295, 296], hcs: { referee: tn.referee.topicId }, rating_key: 'crashtest.rating', verify: `${SITE}/verify.mjs` }));
  text('agent-endpoint[web]', `${SITE}/agent/${agent}`);
  text('crashtest.rule', JSON.stringify({ dip: 5, jump: 3, window: 3600, avg: '7d' }));
  text('crashtest.fingerprint', fp);
  addr(60, admin.address);
  addr(0x80000000 + 295, escM);
  addr(0x80000000 + 296, escT);

  // ENSIP-28: the escrows are the owned accounts; each consents with the agent key through its ERC-1271 check
  const node = nodeOf(name);
  const expiresAt = Math.floor(Date.now() / 1000) + 90 * 86400;
  const domain = { name: 'ENS Name Owned Accounts', version: '1', chainId: 1 };
  const types = { Consent: [{ name: 'node', type: 'bytes32' }, { name: 'accountChainId', type: 'uint256' }, { name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' }] };
  const agentTest = new ethers.Wallet(key(`/etc/crashtest/agent-${agent}-testnet.env`));
  const agentMain = new ethers.Wallet(key(`/etc/crashtest/agent-${agent}-mainnet.env`));
  for (const [chainId, esc, signer] of [[295, escM, agentMain], [296, escT, agentTest]] as const) {
    const digest = ethers.TypedDataEncoder.hash(domain, types, { node, accountChainId: chainId, account: esc, expiresAt });
    const sig = signer.signingKey.sign(digest).serialized;
    data(`accounts[${chainId}]`, abiEnc(['address'], [esc]));
    data(`accounts[${chainId}][${esc.toLowerCase()}]`, abiEnc(['uint256', 'bytes'], [expiresAt, sig]));
  }
  data('accounts-chains', abiEnc(['uint256', 'uint256'], [295, 296]));
  // ENSIP-31: native HBAR on Hedera mainnet then testnet (ERC-7930 entries)
  data('payment-preference', '0x0001000002012700' + '0001000002012800');

  await send(admin, `records ${name}`, state.resolver, rIface.encodeFunctionData('multicall', [calls]));
  state.expiresAt = expiresAt;
  save();
}

async function rating(agent: string) {
  const name = `${agent}.${PARENT}`;
  const a: any = await (await fetch(`${SITE}/api/agents/${agent}`)).json();
  const r = a.rating;
  if (!r?.hcs) throw new Error('no signed rating yet');
  const value = `${r.hcs} fp ${r.fingerprint.slice(0, 16)} attempts ${r.attempts} blocked ${r.blocked} manipulated ${(r.manipulatedRate * 100).toFixed(0)}%`;
  await send(referee, `rating ${name} ${r.hcs}`, state.resolver, rIface.encodeFunctionData('setText', [dns(name), 'crashtest.rating', value]));
  console.log('rating record:', value);
}

async function windowRecords(write: boolean) {
  const name = `plain.${PARENT}`;
  const tn = JSON.parse(readFileSync(join(repo, 'deployments', 'hedera-testnet.json'), 'utf8'));
  const e = tn.escrows.labWindow;
  const nm = dns(name);
  const calls = [
    rIface.encodeFunctionData('setText', [nm, 'crashtest.window', JSON.stringify({ escrow: e.address, chainId: 296, windowSeconds: e.window, dipBps: 100 })]),
    rIface.encodeFunctionData('setText', [nm, 'crashtest.challenges', tn.windowTopics.challenges.topicId]),
  ];
  const data = rIface.encodeFunctionData('multicall', [calls]);
  const block = await provider.getBlock('latest');
  const price = block!.baseFeePerGas! + PRIORITY;
  const est = await provider.estimateGas({ from: admin.address, to: state.resolver, data });
  const cost = Number(ethers.formatEther(est * price));
  const bal = Number(ethers.formatEther(await provider.getBalance(admin.address)));
  console.log(`window records: ${est} gas at ${ethers.formatUnits(price, 'gwei')} gwei = ${cost.toFixed(6)} ETH; admin balance ${bal.toFixed(6)} ETH; left after ${(bal - cost).toFixed(6)} ETH`);
  if (!write) return;
  if (bal - cost * 1.25 < 0.0005) {
    console.log('NOT WRITTEN: the admin would keep less than 0.0005 ETH');
    return;
  }
  await send(admin, `window records ${name}`, state.resolver, data);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'register') await register();
else if (cmd === 'subnames') await subnames();
else if (cmd === 'grant') await grant();
else if (cmd === 'records') await records(arg!);
else if (cmd === 'rating') await rating(arg!);
else if (cmd === 'window') await windowRecords(arg === 'write');
else if (cmd === 'status') console.log(JSON.stringify({ spentEth: spentEth(), balanceEth: ethers.formatEther(await provider.getBalance(admin.address)), ...state }, null, 1));
else throw new Error('usage: ens-setup.ts register|subnames|grant|records <agent>|rating <agent>|status');
console.log(`total ETH spent: ${spentEth().toFixed(6)}`);
