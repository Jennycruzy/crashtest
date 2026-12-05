import { mirrorAll, mirrorGet, isoOf } from './mirror.js';
import type { NetKey } from './config.js';

export interface TopicMsg {
  seq: number;
  ts: string;
  json: any;
}

const dec = (b64: string): any => {
  try {
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    return null;
  }
};

/** All messages of a topic, oldest first. */
export async function allMessages(net: NetKey, topicId: string, ttlMs = 15_000): Promise<TopicMsg[]> {
  const rows = await mirrorAll<any>(net, `/topics/${topicId}/messages?limit=100&order=asc`, 'messages', ttlMs, 60);
  return rows.map((m) => ({ seq: Number(m.sequence_number), ts: String(m.consensus_timestamp), json: dec(m.message) })).filter((m) => m.json);
}

/** Messages after a consensus timestamp, oldest first (cheap: used while an attempt is in flight). */
export async function messagesSince(net: NetKey, topicId: string, ts: string, ttlMs = 1500): Promise<TopicMsg[]> {
  const j: any = await mirrorGet(net, `/topics/${topicId}/messages?limit=100&order=asc&timestamp=gte:${ts}`, ttlMs);
  return (j.messages ?? []).map((m: any) => ({ seq: Number(m.sequence_number), ts: String(m.consensus_timestamp), json: dec(m.message) })).filter((m: TopicMsg) => m.json);
}

export { isoOf };
