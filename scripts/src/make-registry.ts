/** Writes cli/src/registry.json from the deployment record: public addresses, topics and fingerprints only. */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registryFromDeployments } from '../../referee/src/registry.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dep = JSON.parse(readFileSync(join(root, 'deployments', 'hedera-testnet.json'), 'utf8'));
const reg = registryFromDeployments(dep, 'https://testnet.mirrornode.hedera.com/api/v1');
const lab = dep.escrows.labWindow;
const withWindow = lab && dep.windowTopics
  ? { ...reg, window: { escrow: lab.address, contractId: lab.contractId, windowSeconds: lab.window, referee: dep.referee.address, topics: { decisions: dep.windowTopics.decisions.topicId, challenges: dep.windowTopics.challenges.topicId, results: dep.windowTopics.results.topicId } } }
  : reg;
const mdep = JSON.parse(readFileSync(join(root, 'deployments', 'hedera-mainnet.json'), 'utf8'));
const m = mdep.escrows.holdfastWindow;
const windowMainnet = m && mdep.windowTopics
  ? { mirror: 'https://mainnet-public.mirrornode.hedera.com/api/v1', network: 'mainnet', escrow: m.address, contractId: m.contractId, windowSeconds: m.window, referee: mdep.accounts.windowReferee.evm, expect: { dipBps: Number(m.params.dipBps), bountyTinybars: m.challengeBountyTinybars, agent: m.agent }, topics: { decisions: mdep.windowTopics.decisions.topicId, challenges: mdep.windowTopics.challenges.topicId, results: mdep.windowTopics.results.topicId } }
  : undefined;
writeFileSync(join(root, 'cli', 'src', 'registry.json'), JSON.stringify({ ...withWindow, ...(windowMainnet ? { windowMainnet } : {}) }, null, 2) + '\n');
console.log('registry written for', Object.keys(reg.agents).join(', '));
