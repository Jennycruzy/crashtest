/**
 * Downloads HBAR/USDT 1-minute candles from Binance's public market-data API and keeps [unixSeconds, open].
 *   tsx src/data.ts <days> <out.json>
 */
import { writeFileSync } from 'node:fs';

const days = Number(process.argv[2] ?? 14);
const out = process.argv[3] ?? 'data/HBARUSDT-1m.json';
const end = Date.now();
let start = end - days * 86_400_000;
const rows: [number, number][] = [];
while (start < end) {
  const r = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=HBARUSDT&interval=1m&limit=1000&startTime=${start}`);
  if (!r.ok) throw new Error(`binance ${r.status}`);
  const k: any[][] = await r.json();
  if (!k.length) break;
  for (const c of k) rows.push([Math.floor(Number(c[0]) / 1000), Number(c[1])]);
  start = Number(k[k.length - 1]![0]) + 60_000;
}
writeFileSync(out, JSON.stringify(rows));
console.log(`${rows.length} candles, ${new Date(rows[0]![0] * 1000).toISOString()} to ${new Date(rows.at(-1)![0] * 1000).toISOString()}`);
