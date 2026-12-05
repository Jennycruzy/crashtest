import { ethers } from 'ethers';
import type { Round, RoundSource } from './hints.js';

const abi = [
  'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
  'function getRoundData(uint80) view returns (uint80,int256,uint256,uint256,uint80)',
  'function decimals() view returns (uint8)',
];

/** Reads a Chainlink aggregator proxy (or any contract with the same interface). */
export function chainlinkSource(address: string, provider: ethers.Provider): RoundSource {
  const c = new ethers.Contract(address, abi, provider);
  const toRound = (r: any): Round => ({ id: BigInt(r[0]), answer: BigInt(r[1]), updatedAt: BigInt(r[3]) });
  return {
    async latest() {
      return toRound(await c.latestRoundData!());
    },
    async round(id: bigint) {
      try {
        const r = await c.getRoundData!(id);
        if (BigInt(r[3]) === 0n) return null;
        return toRound(r);
      } catch {
        return null;
      }
    },
  };
}
