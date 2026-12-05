/** Hedera entity id (shard.realm.num) to its long-zero EVM address. */
export function idToEvm(id: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(id);
  if (!m) throw new Error(`bad entity id: ${id}`);
  const [, shard, realm, num] = m;
  if (shard !== '0' || realm !== '0') throw new Error(`only shard 0 realm 0 supported: ${id}`);
  return '0x' + BigInt(num as string).toString(16).padStart(40, '0');
}

/** Long-zero EVM address back to a 0.0.N entity id. */
export function evmToId(addr: string): string {
  const h = addr.toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(h)) throw new Error(`bad address: ${addr}`);
  if (!/^0{24}/.test(h)) throw new Error(`not a long-zero address: ${addr}`);
  return `0.0.${BigInt('0x' + h).toString(10)}`;
}
