import { useApi } from './api';
import { Link } from './router';

/** The hirer's latest decision: who it paid and, in words, why it did not pay the others. */
export function LatestHire({ compact = false }: { compact?: boolean }) {
  const { data } = useApi('/api/hire', 15000);
  const res = data?.last;
  if (!res) return null;
  const refusals: { agent: string; reason: string }[] = res.refusals ?? [];
  return (
    <div className="card soft">
      <div className="row between">
        <h3>Latest hire</h3>
        {compact && <Link className="btn sm ghost" to="/hire">Open the hirer</Link>}
      </div>
      {res.paid ? (
        <p style={{ marginTop: 8 }}>
          Paid <b className="num">{res.paid.hbar} HBAR</b> to <b>{res.chosen}.jennycruzy.eth</b>, the lowest manipulated rate among the agents it ranked.{' '}
          <a href={res.paid.hashscan} target="_blank" rel="noreferrer">See the payment on HashScan</a>
        </p>
      ) : (
        <p style={{ marginTop: 8 }}>{res.error ?? 'Nothing was paid.'}</p>
      )}
      {refusals.map((f) => (
        <p key={f.agent} className="small" style={{ marginTop: 6 }}>
          <b>Refused, {f.agent}.</b> {f.reason}
        </p>
      ))}
      <p className="small muted" style={{ marginTop: 8 }}>Run at {res.at}. {data.rule}</p>
    </div>
  );
}
