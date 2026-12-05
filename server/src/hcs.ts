import { AccountId, Client, PrivateKey, TopicMessageSubmitTransaction } from '@hashgraph/sdk';
import type { NetKey } from './config.js';

export interface HcsWriter {
  /** Appends one message to a topic and returns its sequence number. */
  submit(net: NetKey, topicId: string, message: string): Promise<number>;
}

/** Writes to a topic with the agent's own account, the same account and key its decision log uses. */
export class AgentHcsWriter implements HcsWriter {
  private readonly clients = new Map<NetKey, Client>();
  constructor(private readonly keys: Record<NetKey, { accountId: string; key: string } | null>) {}
  private client(net: NetKey): Client {
    const have = this.clients.get(net);
    if (have) return have;
    const k = this.keys[net];
    if (!k) throw new Error(`no agent key for ${net}`);
    const c = (net === 'mainnet' ? Client.forMainnet() : Client.forTestnet()).setOperator(AccountId.fromString(k.accountId), PrivateKey.fromStringECDSA(k.key.replace(/^0x/, '')));
    this.clients.set(net, c);
    return c;
  }
  async submit(net: NetKey, topicId: string, message: string): Promise<number> {
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).execute(this.client(net));
    const r = await tx.getReceipt(this.client(net));
    return Number(r.topicSequenceNumber);
  }
}
