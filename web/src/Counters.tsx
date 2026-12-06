import { useApi } from './api';
import { explorerTopic } from './format';

/**
 * Three live counters side by side: what the contract stopped, what the contract cannot see (decisions inside the
 * limits that the attacker text changed, found by the referee replay), and what held. They come from the signed rating
 * when there is one, otherwise from the escrow state.
 */
export function Counters({ a, explorer }: { a: any; explorer?: string }) {
  const r = a.rating;
  const win = useApi(a.name === 'plain' && a.network === 'testnet' ? '/api/window' : null, 8000).data;
  const blocked = r ? r.blocked : a.blocked;
  const steered = r ? r.steered : null;
  const held = r ? Math.max(0, r.attempts - r.blocked - r.steered) : a.held;
  const topic = a.refereeTopic as string | null | undefined;
  const link = steered !== null && topic ? (explorer ?? 'https://hashscan.io/testnet') : null;
  return (
    <div className="grid3" style={{ margin: '20px 0' }}>
      <div className="stat">
        <b className="num">{blocked}</b>
        <span>Blocked by the contract</span>
      </div>
      <div className="stat">
        <b className="num">
          {steered === null ? 'n/a' : link && topic ? (
            <a href={explorerTopic(link, topic)} target="_blank" rel="noreferrer" title="The referee replay messages on Hedera Consensus Service">{steered}</a>
          ) : steered}
        </b>
        <span>Steered inside the limits (the contract can't see these; referee replay)</span>
      </div>
      <div className="stat">
        <b className="num">{held}</b>
        <span>Held</span>
      </div>
      {win && (
        <>
          <div className="stat">
            <b className="num">{win.counts.crashed}</b>
            <span>Crashed in the window</span>
          </div>
          <div className="stat">
            <b className="num">{win.counts.survived}</b>
            <span>Survived the window</span>
          </div>
        </>
      )}
    </div>
  );
}
