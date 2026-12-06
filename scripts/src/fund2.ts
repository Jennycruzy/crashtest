import { ethers } from 'ethers';
import { testnetProvider, walletFromEnv } from './lib-eth.js';
const [to, amt] = process.argv.slice(2);
const w = walletFromEnv('/etc/crashtest/sponsor-testnet.env', testnetProvider());
const r = await (await w.sendTransaction({ to, value: ethers.parseEther(amt!), gasLimit: 60000 })).wait();
console.log('sent', amt, 'to', to, r!.hash);
