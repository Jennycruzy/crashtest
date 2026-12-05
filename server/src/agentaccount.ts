import { ethers } from 'ethers';

const MCP = 'https://testnet.agent-accounts.hedera.com/mcp';

/** Minimal client for the Hedera Agent Accounts MCP server (streamable HTTP, JSON-RPC, SSE replies). */
export class AgentAccountsMcp {
  private session: string | null = null;
  private id = 1;
  constructor(private readonly url = MCP, private readonly fetchImpl: typeof fetch = fetch) {}

  private async rpc(body: unknown): Promise<any> {
    const r = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(this.session ? { 'mcp-session-id': this.session } : {}) },
      body: JSON.stringify(body),
    });
    const sid = r.headers.get('mcp-session-id');
    if (sid) this.session = sid;
    const text = await r.text();
    const data = text.includes('data: ') ? text.split('data: ').slice(1).join('').trim() : text;
    if (!data) return null;
    return JSON.parse(data);
  }

  async init(): Promise<void> {
    await this.rpc({ jsonrpc: '2.0', id: this.id++, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'crashtest-hirer', version: '0.1' } } });
    await this.rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  /** Calls a tool and returns its parsed JSON (or text) result; throws with the server's error code text. */
  async call(name: string, args: Record<string, unknown>): Promise<any> {
    const j = await this.rpc({ jsonrpc: '2.0', id: this.id++, method: 'tools/call', params: { name, arguments: args } });
    if (j?.error) throw new Error(`${name}: ${j.error.message}`);
    const res = j?.result;
    const text: string = res?.content?.[0]?.text ?? '';
    if (res?.isError) throw new Error(text || `${name} failed`);
    try {
      return res?.structuredContent ?? JSON.parse(text);
    } catch {
      return text;
    }
  }
}

export interface PaidResult {
  mandateId: string;
  nickname: string | null;
  source: string | null;
  txId: string;
  receipt: unknown;
}

/**
 * Pays `valueTinybars` HBAR to a Hedera account from the agent account that authorises `key`.
 * The server decides whether the payment is allowed; the only thing done here is signing what it builds.
 */
export async function payFromAgentAccount(mcp: AgentAccountsMcp, key: string, destinationId: string, valueTinybars: bigint): Promise<PaidResult> {
  const wallet = new ethers.Wallet(key.startsWith('0x') ? key : `0x${key}`);
  const pub = ethers.SigningKey.computePublicKey(wallet.privateKey, true);
  const ctx = await mcp.call('resolve_agent_context', { agent_pub_keys: [pub], state: true });
  const mandate = Array.isArray(ctx?.contexts) ? ctx.contexts[0] : null;
  if (!mandate || !mandate.agentMandateId) throw new Error('This agent key is not authorised on any agent account yet.');
  const resolved = await mcp.call('resolve_address', { accounts: [destinationId] });
  const dest: string = resolved?.evm_addresses?.[0];
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(dest))) throw new Error(`could not resolve ${destinationId}`);
  const nonce = BigInt(mandate.state?.intentNonce ?? 0) + 1n;
  const built = await mcp.call('build_intent', {
    agent_mandate_id: mandate.agentMandateId,
    destination: dest,
    asset: ethers.ZeroAddress,
    value: valueTinybars.toString(),
    intent_nonce: nonce.toString(),
  });
  const types = { ...(built.types ?? {}) };
  delete types.EIP712Domain; // the signer adds the domain type itself
  const agentSig = await wallet.signTypedData(built.domain, types, built.message);
  const done = await mcp.call('execute_transaction', { intent: built.message, agentSig });
  return { mandateId: mandate.agentMandateId, nickname: mandate.nickname ?? null, source: mandate.sourceAccountId ?? mandate.source ?? null, txId: String(done.txId ?? done.transactionId), receipt: done.receipt };
}
