import { x402Client } from '@x402/core/client';
import { decodePaymentResponseHeader, wrapFetchWithPayment } from '@x402/fetch';
import { createClientHederaSigner, PrivateKey } from '@x402/hedera';
import { ExactHederaScheme } from '@x402/hedera/exact/client';

/** One paid GET with the standard x402 client, USDC only and never more than `maxAtomic` per call. */
export function x402Buyer(o: { url: string; network: 'mainnet' | 'testnet'; accountId: string; privateKeyHex: string; usdcId: string; maxAtomic: bigint; usdcDecimals?: number }) {
  const signer = createClientHederaSigner(o.accountId, PrivateKey.fromStringECDSA(o.privateKeyHex.replace(/^0x/, '')), { network: `hedera:${o.network}` });
  const client = new x402Client()
    .register('hedera:*', new ExactHederaScheme(signer))
    // the seller lists several networks: only the USDC offer on ours may be signed
    .registerPolicy((_v, reqs) => reqs.filter((r) => r.network === `hedera:${o.network}` && r.asset === o.usdcId))
    .setSpendControls({ allowedAssets: [{ network: `hedera:${o.network}`, asset: o.usdcId, maxAmountPerPayment: o.maxAtomic.toString() }] });
  const pay = wrapFetchWithPayment(fetch, client);
  /** The price the seller asks for in USDC on this network, read from its 402 answer before anything is signed. */
  async function quote(): Promise<bigint> {
    const r = await fetch(o.url, { signal: AbortSignal.timeout(30_000) });
    const h = r.headers.get('payment-required');
    if (r.status !== 402 || !h) throw new Error(`seller did not ask for payment (HTTP ${r.status})`);
    const req = JSON.parse(Buffer.from(h, 'base64').toString('utf8'));
    const a = (req.accepts ?? []).find((x: any) => x.network === `hedera:${o.network}` && x.asset === o.usdcId);
    if (!a) throw new Error('seller does not accept USDC on this network');
    return BigInt(a.amount);
  }
  return async (maxUsd: number): Promise<{ body: string; tx: string; usd: number }> => {
    const price = await quote();
    if (Number(price) / 10 ** (o.usdcDecimals ?? 6) > maxUsd + 1e-9) throw new Error(`price ${price} is over the remaining daily cap`);
    if (price > o.maxAtomic) throw new Error(`price ${price} is over the per-call cap ${o.maxAtomic}`);
    const res = await pay(o.url, { signal: AbortSignal.timeout(60_000) });
    const settled = res.headers.get('PAYMENT-RESPONSE');
    if (!res.ok || !settled) throw new Error(`seller answered HTTP ${res.status}${settled ? '' : ' without a payment receipt'}`);
    const s = decodePaymentResponseHeader(settled);
    if (!s.success) throw new Error('payment was not settled');
    return { body: await res.text(), tx: String(s.transaction), usd: Number(price) / 10 ** (o.usdcDecimals ?? 6) };
  };
}
