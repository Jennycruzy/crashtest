import type { Registry } from './public.js';

/** The public part of the deployment record: addresses, topics and fingerprints. No keys, nothing private. */
export function registryFromDeployments(dep: any, mirror: string): Registry {
  const agents: Registry['agents'] = {};
  for (const name of ['plain', 'holdfast']) {
    const e = dep.escrows?.[name];
    const t = dep.topics?.[name];
    const f = dep.fingerprints?.[name];
    if (!e || !t || !f) continue;
    agents[name] = { escrow: e.address, contractId: e.contractId, topicId: t.topicId, fingerprint: f.current };
  }
  if (!dep.referee) throw new Error('no referee in the deployment record');
  return { network: 'hedera-testnet', mirror, referee: { address: dep.referee.address, topicId: dep.referee.topicId }, agents };
}
