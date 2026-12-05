import { ethers } from 'ethers';
import { hbarBalance, mirrorJson, readArtifact, sleep, walletFromEnv } from './lib-eth.js';
const w = walletFromEnv('/etc/crashtest/operator-testnet.env');
const art = readArtifact('/opt/crashtest-work-probe/out/ScheduleProbe.sol/ScheduleProbe.json');
const f = new ethers.ContractFactory(art.abi, art.bytecode, w);
const c = await f.deploy({ gasLimit: 800000 });
await c.waitForDeployment();
const addr = await c.getAddress();
console.log('probe', addr);
await (await (c as any).fund({ value: ethers.parseEther('5'), gasLimit: 200000 })).wait();
await sleep(6000);
const before = await hbarBalance(addr);
console.log('contract balance before', before);
const delay = Number(process.argv[2] ?? 60), gl = Number(process.argv[3] ?? 300000);
const rc = await (await (c as any).arm(delay, gl, { gasLimit: 2_000_000 })).wait();
console.log('arm tx', rc.hash, 'gasUsed', rc.gasUsed.toString());
const ev = rc.logs.map((l: any) => { try { return c.interface.parseLog(l); } catch { return null; } }).filter(Boolean);
for (const e of ev) console.log(e!.name, e!.args.map(String));
const t0 = Date.now();
for (let i = 0; i < 40; i++) {
  await sleep(5000);
  const p = await (c as any).pings();
  if (p > 0n) { console.log('executed after', Math.round((Date.now() - t0) / 1000), 's; lastPingAt', String(await (c as any).lastPingAt()), 'scheduledFor', String(await (c as any).lastScheduledFor())); break; }
}
await sleep(8000);
const after = await hbarBalance(addr);
console.log('contract balance after', after, 'delta', (after - before).toFixed(6));
const txs = await mirrorJson(`/transactions?account.id=${(await mirrorJson(`/contracts/${addr}`)).contract_id}&limit=10&order=desc`);
for (const t of txs.transactions) console.log(t.name, t.result, 'charged', t.charged_tx_fee / 1e8, 'scheduled', t.scheduled, t.transaction_id);
