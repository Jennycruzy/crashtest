/**
 * Live checks of every external fact the project depends on.
 * Read-only: no transactions. Prints PASS/FAIL with the observed values.
 *
 *   pnpm fact-check
 *   ENS_BIN=/path/to/ens pnpm fact-check      (ENS CLI; default: `ens` on PATH; the checks that need it are skipped if it is missing)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { idToEvm } from './ids.js';

const T_RPC = 'https://testnet.hashio.io/api';
const M_RPC = 'https://mainnet.hashio.io/api';
const T_MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const M_MIRROR = 'https://mainnet-public.mirrornode.hedera.com/api/v1';
const ETH_RPC = process.env.ETH_RPC ?? 'https://ethereum-rpc.publicnode.com';
const ENS_BIN = process.env.ENS_BIN ?? 'ens';

const tProv = new ethers.JsonRpcProvider(T_RPC, 296, { staticNetwork: true });
const mProv = new ethers.JsonRpcProvider(M_RPC, 295, { staticNetwork: true });
const eProv = new ethers.JsonRpcProvider(ETH_RPC, 1, { staticNetwork: true });

/** A check that cannot run here (a missing tool): reported as SKIP, not as a failure. */
class Skip extends Error {}
let fails = 0;
let skipped = 0;
const rows: string[] = [];
async function check(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    const v = await fn();
    rows.push(`PASS  ${name}: ${v}`);
  } catch (e) {
    if (e instanceof Skip) {
      skipped++;
      rows.push(`SKIP  ${name}: ${e.message}`);
    } else {
      fails++;
      rows.push(`FAIL  ${name}: ${(e as Error).message.slice(0, 300)}`);
    }
  }
  console.log(rows[rows.length - 1]);
}
function expect(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}
async function getJson(url: string, init?: RequestInit): Promise<any> {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.json();
}

const feedAbi = [
  'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
  'function decimals() view returns (uint8)',
  'function description() view returns (string)',
  'function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)',
];
async function feed(prov: ethers.Provider, addr: string, maxAgeSec: number): Promise<string> {
  const c = new ethers.Contract(addr, feedAbi, prov);
  const [desc, dec, rd] = await Promise.all([c.description!(), c.decimals!(), c.latestRoundData!()]);
  const price = Number(rd[1]) / 10 ** Number(dec);
  const age = Math.floor(Date.now() / 1000) - Number(rd[3]);
  expect(price > 0, 'non-positive price');
  expect(age < maxAgeSec, `stale: ${age}s old`);
  return `${desc} = ${price} (decimals ${dec}, updated ${age}s ago, round ${rd[0]})`;
}

const routerAbi = [
  'function getAmountsOut(uint256,address[]) view returns (uint256[])',
  'function factory() view returns (address)',
];
async function quote(prov: ethers.Provider, routerId: string, amountIn: bigint, path: string[]): Promise<bigint[]> {
  const r = new ethers.Contract(idToEvm(routerId), routerAbi, prov);
  return (await r.getAmountsOut!(amountIn, path.map(idToEvm))) as bigint[];
}

async function token(mirror: string, id: string): Promise<any> {
  return getJson(`${mirror}/tokens/${id}`);
}

// ---------------------------------------------------------------- testnet
await check('testnet chain id 296 via hashio', async () => `chainId ${(await tProv.getNetwork()).chainId}, block ${await tProv.getBlockNumber()}`);
await check('testnet mirror node', async () => {
  const b = (await getJson(`${T_MIRROR}/blocks?limit=1`)).blocks[0];
  return `latest block ${b.number}, hapi ${b.hapi_version}`;
});
await check('testnet Chainlink HBAR/USD 0x59bC...2B4a', () =>
  feed(tProv, '0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a', 2 * 3600));
await check('testnet Chainlink round history (> 7 days)', async () => {
  const c = new ethers.Contract('0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a', feedAbi, tProv);
  const latest = await c.latestRoundData!();
  const id: bigint = latest[0];
  const old = await c.getRoundData!(id - 1000n);
  const days = (Number(latest[3]) - Number(old[3])) / 86400;
  expect(days > 7, `only ${days.toFixed(1)} days in 1000 rounds`);
  return `round ${id - 1000n} is ${days.toFixed(1)} days older than latest`;
});
await check('testnet SaucerSwap V1 router 0.0.19264 = 0x...4b40', async () => {
  expect(idToEvm('0.0.19264') === '0x0000000000000000000000000000000000004b40', 'id mismatch');
  const f = await new ethers.Contract(idToEvm('0.0.19264'), routerAbi, tProv).factory!();
  return `factory ${f}`;
});
await check('testnet WHBAR token 0.0.15058 (8 decimals)', async () => {
  const t = await token(T_MIRROR, '0.0.15058');
  expect(t.decimals === '8', `decimals ${t.decimals}`);
  return `${t.symbol} ${t.name}, decimals ${t.decimals}, evm ${idToEvm('0.0.15058')}`;
});
await check('testnet SAUCE token 0.0.1183558 (6 decimals)', async () => {
  const t = await token(T_MIRROR, '0.0.1183558');
  expect(t.decimals === '6', `decimals ${t.decimals}`);
  expect(idToEvm('0.0.1183558') === '0x0000000000000000000000000000000000120f46', 'evm mismatch');
  return `${t.symbol}, decimals ${t.decimals}, evm ${idToEvm('0.0.1183558')}`;
});
await check('testnet getAmountsOut 1 HBAR -> SAUCE on router 0.0.19264', async () => {
  const out = await quote(tProv, '0.0.19264', 100_000_000n, ['0.0.15058', '0.0.1183558']);
  expect(out[1]! > 0n, 'zero output');
  return `1 HBAR -> ${Number(out[1]) / 1e6} SAUCE`;
});
await check('testnet operator account 0.0.10474341', async () => {
  const a = await getJson(`${T_MIRROR}/accounts/0.0.10474341`);
  expect(a.evm_address === '0xb2b8ebf2f0b02e62f15986262a83c11ea041ef5b', `evm ${a.evm_address}`);
  expect(a.max_automatic_token_associations === -1, `max assoc ${a.max_automatic_token_associations}`);
  return `evm ${a.evm_address}, balance ${Number(a.balance.balance) / 1e8} HBAR, auto associations ${a.max_automatic_token_associations}`;
});
await check('INFO testnet USDC 0.0.429274 pool vs Chainlink (decides whether we need our own dollar token)', async () => {
  const price = Number(/= ([0-9.]+)/.exec(await feed(tProv, '0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a', 2 * 3600))![1]);
  const out = await quote(tProv, '0.0.19264', 10_000_000n, ['0.0.429274', '0.0.15058']);
  const hbar = Number(out[1]) / 1e8;
  const fair = 10 / price;
  const dev = (hbar - fair) / fair;
  const usable = Math.abs(dev) < 0.1;
  return `10 USDC -> ${hbar.toFixed(1)} HBAR, fair value at Chainlink ${fair.toFixed(1)} HBAR (${(dev * 100).toFixed(0)}% off); usable=${usable}${usable ? '' : ' -> create our own dollar token pool'}`;
});

// testnet dollar token we created, once deployments/hedera-testnet.json exists
const here = dirname(fileURLToPath(import.meta.url));
const depPath = join(here, '..', '..', 'deployments', 'hedera-testnet.json');
if (existsSync(depPath)) {
  const dep = JSON.parse(readFileSync(depPath, 'utf8'));
  if (dep.tUSD?.tokenId) {
    await check(`testnet tUSD ${dep.tUSD.tokenId} pool price vs Chainlink (quote for 0.05 tUSD)`, async () => {
      const out = await quote(tProv, '0.0.19264', 50_000n, [dep.tUSD.tokenId, '0.0.15058']);
      const hbar = Number(out[1]) / 1e8 / 0.05;
      const c = await feed(tProv, '0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a', 2 * 3600);
      const price = Number(/= ([0-9.]+)/.exec(c)![1]);
      const implied = 1 / hbar;
      expect(Math.abs(implied - price) / price < 0.06, `pool price ${implied} vs Chainlink ${price}`);
      const deep = await quote(tProv, '0.0.19264', 1_000_000n, [dep.tUSD.tokenId, '0.0.15058']);
      return `per 1 tUSD: ${hbar.toFixed(3)} HBAR at the margin, ${(Number(deep[1]) / 1e8).toFixed(3)} HBAR for a full 1 tUSD swap (pool HBAR price ${implied.toFixed(5)} vs Chainlink ${price})`;
    });
  }
}

// ---------------------------------------------------------------- mainnet
await check('mainnet chain id 295 via hashio', async () => `chainId ${(await mProv.getNetwork()).chainId}, block ${await mProv.getBlockNumber()}`);
await check('mainnet Chainlink HBAR/USD 0xAF68...b5d5', () =>
  feed(mProv, '0xAF685FB45C12b92b5054ccb9313e135525F9b5d5', 2 * 3600));
await check('mainnet Chainlink USDC/USD 0x2b35...349F', () =>
  feed(mProv, '0x2b358642c7C37b6e400911e4FE41770424a7349F', 26 * 3600));
await check('mainnet USDC token 0.0.456858 (USDC, 6 decimals)', async () => {
  const t = await token(M_MIRROR, '0.0.456858');
  expect(t.symbol === 'USDC' && t.decimals === '6', `${t.symbol} ${t.decimals}`);
  return `${t.symbol} ${t.name}, decimals ${t.decimals}, evm ${idToEvm('0.0.456858')}`;
});
await check('mainnet WHBAR token 0.0.1456986', async () => {
  const t = await token(M_MIRROR, '0.0.1456986');
  expect(t.symbol.toUpperCase().includes('HBAR') && t.decimals === '8', `${t.symbol} ${t.decimals}`);
  return `${t.symbol} ${t.name}, decimals ${t.decimals}`;
});
await check('mainnet WHBAR contract 0.0.1456985 exists', async () => {
  const c = await getJson(`${M_MIRROR}/contracts/0.0.1456985`);
  return `contract ${c.contract_id}, evm ${c.evm_address}`;
});
await check('mainnet SaucerSwap V1 RouterV3 0.0.3045981 getAmountsOut 100 HBAR -> USDC', async () => {
  const out = await quote(mProv, '0.0.3045981', 10_000_000_000n, ['0.0.1456986', '0.0.456858']);
  expect(out[1]! > 0n, 'zero output');
  return `100 HBAR -> ${Number(out[1]) / 1e6} USDC`;
});
await check('mainnet depth: 5 USDC -> HBAR via RouterV3', async () => {
  const out = await quote(mProv, '0.0.3045981', 5_000_000n, ['0.0.456858', '0.0.1456986']);
  return `5 USDC -> ${Number(out[1]) / 1e8} HBAR`;
});
await check('mainnet router factory', async () => {
  const f = await new ethers.Contract(idToEvm('0.0.3045981'), routerAbi, mProv).factory!();
  return `factory ${f}`;
});
await check('mainnet SaucerSwap V2 SwapRouter 0.0.3949434 / QuoterV2 0.0.3949424 exist', async () => {
  const [a, b] = await Promise.all([getJson(`${M_MIRROR}/contracts/0.0.3949434`), getJson(`${M_MIRROR}/contracts/0.0.3949424`)]);
  return `${a.contract_id}, ${b.contract_id}`;
});

// ---------------------------------------------------------------- Hedera Schedule Service (HIP-1215)
const hssIface = new ethers.Interface(['function hasScheduleCapacity(uint256 expirySecond, uint256 gasLimit) view returns (bool)']);
for (const [label, prov, mirror] of [['testnet', tProv, T_MIRROR], ['mainnet', mProv, M_MIRROR]] as const) {
  await check(`${label} network version (Schedule Service calls need a release with HIP-1215)`, async () => {
    const b = (await getJson(`${mirror}/blocks?limit=1`)).blocks[0];
    return `hapi ${b.hapi_version}`;
  });
  await check(`${label} Schedule Service 0x16b hasScheduleCapacity (static call)`, async () => {
    const expiry = Math.floor(Date.now() / 1000) + 1800;
    const data = hssIface.encodeFunctionData('hasScheduleCapacity', [expiry, 2_000_000]);
    const ret = await prov.call({ to: '0x000000000000000000000000000000000000016b', data });
    const [cap] = hssIface.decodeFunctionResult('hasScheduleCapacity', ret);
    return `hasScheduleCapacity(now+30min, 2M gas) = ${cap}`;
  });
}

// ---------------------------------------------------------------- Hedera Agent Accounts MCP
const MCP = 'https://testnet.agent-accounts.hedera.com/mcp';
async function mcp(body: unknown, session?: string): Promise<{ json: any; session?: string }> {
  const r = await fetch(MCP, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = await r.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  const json = JSON.parse(line ? line.slice(5) : text);
  return { json, session: r.headers.get('mcp-session-id') ?? session };
}
await check('Hedera Agent Accounts MCP initialize + tools/list', async () => {
  const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'crashtest-fact-check', version: '0.0.1' } } });
  expect(!!init.json.result, 'no initialize result');
  await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, init.session).catch(() => undefined);
  const tools = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, init.session);
  const names: string[] = (tools.json.result?.tools ?? []).map((t: any) => t.name);
  expect(names.length > 0, `no tools: ${JSON.stringify(tools.json).slice(0, 200)}`);
  return `${init.json.result.serverInfo.name} ${init.json.result.serverInfo.version}; tools: ${names.join(', ')}`;
});

// ---------------------------------------------------------------- Ethereum / ENSv2
function ens(args: string[]): Record<string, string> {
  let out: string;
  try {
    out = execFileSync(ENS_BIN, args, { encoding: 'utf8', timeout: 60_000 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Skip(`the ENS CLI "${ENS_BIN}" is not installed: install it with \`npm install -g https://pkg.pr.new/ensdomains/ens-cli/@ensdomains/cli@main\` or set ENS_BIN to its path`);
    throw e;
  }
  const o: Record<string, string> = {};
  for (const l of out.split('\n')) {
    const m = /^([A-Za-z0-9_]+): "?(.*?)"?$/.exec(l);
    if (m) o[m[1]!] = m[2]!;
  }
  return o;
}
const ensAdmin = '0x9247f6014E4464864E82226CAe272D1B9E49F8E6';
const ensDep = JSON.parse(readFileSync(join(here, '..', '..', 'deployments', 'ens-mainnet.json'), 'utf8'));
const USDC_MAINNET = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
let ensAvail: Record<string, string> = {};
await check('ENS jennycruzy.eth is registered on ENSv2 and owned by the admin account', async () => {
  const w = ens(['whois', 'jennycruzy.eth']);
  expect(w.kind === 'v2' && w.status === 'REGISTERED', `kind ${w.kind}, status ${w.status}`);
  expect(w.owner!.toLowerCase() === ensAdmin.toLowerCase(), `owner ${w.owner}`);
  expect(w.resolver!.toLowerCase() === ensDep.resolver.toLowerCase(), `resolver ${w.resolver}`);
  return `status REGISTERED, owner ${w.owner}, resolver ${w.resolver}`;
});
await check('ENS jennycruzy.eth is no longer available', async () => {
  ensAvail = ens(['available', 'jennycruzy.eth']);
  expect(ensAvail.available === 'false', `available=${ensAvail.available}`);
  expect(ensAvail.version === 'v2', `version ${ensAvail.version}`);
  return `available=false, registry ${ensAvail.registry}, registrar ${ensAvail.registrar}`;
});
await check('ENSv2 registrar on chain: ETH_REGISTRY() matches CLI registry', async () => {
  if (!ensAvail.registrar) ensAvail = ens(['available', 'jennycruzy.eth']);
  const c = new ethers.Contract(ensAvail.registrar!, ['function ETH_REGISTRY() view returns (address)'], eProv);
  const reg: string = await c.ETH_REGISTRY!();
  expect(reg.toLowerCase() === ensAvail.registry!.toLowerCase(), `${reg} != ${ensAvail.registry}`);
  return `registrar ${ensAvail.registrar} -> registry ${reg}`;
});
await check('ENS jennycruzy.eth expires in December 2027', async () => {
  const w = ens(['whois', 'jennycruzy.eth']);
  const expiry = Number(w.expiry);
  expect(expiry > Date.now() / 1000, `expiry ${w.expiryDate} is in the past`);
  expect(w.expiryDate!.startsWith('2027-12-05'), `expiry ${w.expiryDate}`);
  return `expires ${w.expiryDate}`;
});
await check('ENS subnames plain and holdfast are registered under the subregistry', async () => {
  const seen: string[] = [];
  for (const n of ['plain', 'holdfast']) {
    const w = ens(['whois', `${n}.jennycruzy.eth`]);
    expect(w.status === 'REGISTERED', `${n}: status ${w.status}`);
    expect(w.registry!.toLowerCase() === ensDep.subregistry.toLowerCase(), `${n}: registry ${w.registry}`);
    expect(w.owner!.toLowerCase() === ensAdmin.toLowerCase(), `${n}: owner ${w.owner}`);
    seen.push(`${n}.jennycruzy.eth`);
  }
  return `${seen.join(', ')} in subregistry ${ensDep.subregistry}`;
});
await check('ENS payment token is mainnet USDC with 6 decimals', async () => {
  const c = new ethers.Contract(USDC_MAINNET, ['function symbol() view returns (string)', 'function decimals() view returns (uint8)'], eProv);
  const [s, d] = await Promise.all([c.symbol!(), c.decimals!()]);
  expect(s === 'USDC' && Number(d) === 6, `${s} ${d}`);
  const approve = ensDep.txs.find((t: any) => t.label === 'approve usdc');
  const tx = await eProv.getTransaction(approve.hash);
  expect(tx?.to?.toLowerCase() === USDC_MAINNET.toLowerCase(), `the registration approval went to ${tx?.to}`);
  return `${s}, ${d} decimals at ${USDC_MAINNET}; registration was paid with it (approval ${approve.hash})`;
});
await check('Ethereum gas price (mainnet)', async () => {
  const fd = await eProv.getFeeData();
  return `${ethers.formatUnits(fd.gasPrice ?? 0n, 'gwei')} gwei`;
});

console.log('\n' + rows.join('\n'));
console.log(`\n${rows.length - fails - skipped}/${rows.length - skipped} passed${skipped ? `, ${skipped} skipped` : ''}`);
process.exit(fails ? 1 : 0);
