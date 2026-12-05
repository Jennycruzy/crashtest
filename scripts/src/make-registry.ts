/** Writes cli/src/registry.json from the deployment record: public addresses, topics and fingerprints only. */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registryFromDeployments } from '../../referee/src/registry.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dep = JSON.parse(readFileSync(join(root, 'deployments', 'hedera-testnet.json'), 'utf8'));
const reg = registryFromDeployments(dep, 'https://testnet.mirrornode.hedera.com/api/v1');
writeFileSync(join(root, 'cli', 'src', 'registry.json'), JSON.stringify(reg, null, 2) + '\n');
console.log('registry written for', Object.keys(reg.agents).join(', '));
