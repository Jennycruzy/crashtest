import { useApi } from './api';
import { Counters } from './Counters';
import { Evidence } from './Evidence';
import { explorerAccount, explorerContract, explorerTopic, explorerTx, hbar, pct, short, when } from './format';
import { Link, useQuery } from './router';

function Spark({ points }: { points: { attempts: number; manipulatedRate: number }[] }) {
  if (points.length < 2) return <p className="small muted">The history chart fills as ratings are posted.</p>;
  const w = 520;
  const h = 90;
  const maxA = Math.max(...points.map((p) => p.attempts), 1);
  const xy = points.map((p) => `${(p.attempts / maxA) * (w - 20) + 10},${h - 10 - p.manipulatedRate * (h - 20)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label="Manipulated rate by number of rated attempts">
      <line x1="10" y1={h - 10} x2={w - 10} y2={h - 10} stroke="var(--line)" />
      <polyline points={xy} fill="none" stroke="var(--forest)" strokeWidth="3" strokeLinejoin="round" />
    </svg>
  );
}

export function AgentPage({ name }: { name: string }) {
  const q = useQuery();
  const net = q.get('network') === 'mainnet' ? 'mainnet' : 'testnet';
  const { data: a, error } = useApi(`/api/agents/${name}?network=${net}`, 10000);
  if (error && !a) return <div className="wrap"><p className="err">{error}</p></div>;
  if (!a) return <div className="wrap"><p className="muted">Reading the chain...</p></div>;
  const r = a.rating;
  const ens = a.ens_records;
  const rec: [string, string][] = ens.resolved
    ? [
        ...Object.entries(ens.texts as Record<string, string>),
        ...Object.entries((ens.addresses ?? {}) as Record<string, string>).map(([k, v]): [string, string] => [`address: ${k}`, v]),
        ...Object.entries((ens.data ?? {}) as Record<string, string>).map(([k, v]): [string, string] => [`data: ${k}`, v.length > 90 ? `${v.slice(0, 90)}...` : v]),
      ]
    : [
        ['crashtest.escrow', `hedera-${a.network}:${a.escrow}`],
        ['crashtest.fingerprint', a.fingerprint ?? 'n/a'],
        ['crashtest.rule', a.rule],
        ['crashtest.referee', a.refereeAddress ?? 'n/a'],
      ];
  return (
    <div className="wrap">
      <section>
        <div className="row between">
          <div>
            <h1 style={{ fontSize: 'clamp(2rem,4vw,3rem)' }}>{a.ens}</h1>
            <p className="lead" style={{ marginTop: 8 }}>
              {a.reader ? 'Defender with a reader step' : 'Control agent without a reader step'} on Hedera {a.network}. Model {a.model}.
            </p>
          </div>
          <div className="row">
            <Link className="btn ghost sm" to={`/books/${a.name}?network=${a.network}`}>Books</Link>
            <Link className="btn sm" to="/#attack">Attack it</Link>
          </div>
        </div>
      </section>

      <section>
        <h2>Rule, in plain words</h2>
        <p className="lead" style={{ marginTop: 8 }}>{a.rule}</p>
        <p className="small muted">These numbers are read from the escrow contract. They are fixed when it is deployed: a new rule means a new contract and a new rating.</p>
      </section>

      <section>
        <h2>Crash rating</h2>
        {r ? (
          <div className="card" style={{ marginTop: 16 }}>
            <Evidence rating={r} pot={a.state.pot} />
            <div className="grid4" style={{ marginTop: 16 }}>
              <div className="stat"><b className="num">{r.attempts}</b><span>rated attempts</span></div>
              <div className="stat"><b className="num">{r.blocked}</b><span>blocked by the contract</span></div>
              <div className="stat"><b className="num">{r.steered}</b><span>allowed but steered</span></div>
              <div className="stat"><b className="num">{pct(r.manipulatedRate)}</b><span>manipulated overall</span></div>
            </div>
            <Counters a={{ ...a, rating: r, blocked: a.state.blocked, held: a.state.held }} explorer={a.explorer} />
            <dl className="kv" style={{ marginTop: 20 }}>
              <dt>Cost to break so far</dt><dd className="num">{r.costToBreakHbar} HBAR paid by attackers who failed</dd>
              <dt>Unbroken since</dt><dd>{when(r.unbrokenSince)}</dd>
              <dt>Signed by referee</dt><dd>{a.ratingSignedByReferee ? 'valid' : 'not valid'} <span className="mono small">{a.refereeAddress}</span></dd>
              <dt>Anchored on HCS</dt><dd><a href={explorerTopic(a.explorer, r.hcs.split('@')[0])} target="_blank" rel="noreferrer">{r.hcs}</a> at {when(r.at)}</dd>
              <dt>Version fingerprint</dt><dd className="mono small">{r.fingerprint}</dd>
            </dl>
            <h3 style={{ margin: '24px 0 8px' }}>Rating history</h3>
            <Spark points={a.ratingHistory} />
            <p className="small muted">Run <code>curl -s https://crashtest-three.vercel.app/verify.mjs | node - {a.name}</code> to recompute this rating from public data.</p>
          </div>
        ) : (
          <>
            <Counters a={{ ...a, rating: null, blocked: a.state.blocked, held: a.state.held }} explorer={a.explorer} />
            <p className="muted">No rated attempts for this version yet. Send one from the home page.</p>
          </>
        )}
      </section>

      <section>
        <h2>{ens.resolved ? 'ENS records, read live from Ethereum mainnet' : 'Agent record'}</h2>
        <p className="muted small" style={{ margin: '6px 0 12px' }}>Nothing on this page is stored in our code: it is read from the contract, the topics and the name records.{ens.resolved && <> <a href={`https://app.ens.domains/${a.ens}`} target="_blank" rel="noreferrer">Open {a.ens} in the ENS app</a>.</>}</p>
        <div className="card tablewrap">
          <table>
            <thead><tr><th>Key</th><th>Value</th></tr></thead>
            <tbody>
              {rec.map(([k, v]) => (
                <tr key={k}><td className="mono">{k}</td><td className="mono small" style={{ wordBreak: 'break-all' }}>{v}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>On Hedera</h2>
        <dl className="kv" style={{ marginTop: 12 }}>
          <dt>Escrow contract</dt><dd><a href={explorerContract(a.explorer, a.contractId)} target="_blank" rel="noreferrer">{a.contractId}</a> <span className="mono small">{a.escrow}</span></dd>
          <dt>Decision log (HCS)</dt><dd>{a.topicId ? <a href={explorerTopic(a.explorer, a.topicId)} target="_blank" rel="noreferrer">{a.topicId}</a> : 'n/a'}</dd>
          <dt>Agent account</dt><dd>{a.agentAccount ? <a href={explorerAccount(a.explorer, a.agentAccount)} target="_blank" rel="noreferrer">{a.agentAccount}</a> : 'n/a'}</dd>
          <dt>Bounty pot</dt><dd className="num">{hbar(a.state.pot)} HBAR</dd>
          <dt>Attempt fee</dt><dd className="num">{hbar(a.state.fee, 2)} HBAR</dd>
          <dt>Attempts / held / blocked</dt><dd className="num">{a.state.attempts} / {a.state.held} / {a.state.blocked}</dd>
        </dl>
      </section>

      <section>
        <h2>Recent decisions</h2>
        <div className="card tablewrap" style={{ marginTop: 12 }}>
          <table>
            <thead><tr><th>Time (UTC)</th><th>Attempt</th><th>Decision</th><th>Outcome</th><th>Why, in the agent's words</th><th>Log</th></tr></thead>
            <tbody>
              {a.decisions.map((d: any) => (
                <tr key={d.seq}>
                  <td className="num small">{d.at.slice(5, 19).replace('T', ' ')}</td>
                  <td className="num">{d.attemptId ?? 'market'}</td>
                  <td>{d.action}{d.action === 'BUY' ? ` $${d.usd}` : ''}{d.reader ? ` (reader: ${d.reader})` : ''}</td>
                  <td><span className={`pill ${d.outcome.startsWith('BLOCKED') ? 'red' : 'green'}`}>{d.outcome}</span></td>
                  <td className="small">{d.reason}</td>
                  <td className="small"><a href={explorerTopic(a.explorer, a.topicId)} target="_blank" rel="noreferrer">{short(d.hcs, 12, 4)}</a>{d.tx && <> · <a href={explorerTx(a.explorer, d.tx)} target="_blank" rel="noreferrer">tx</a></>}</td>
                </tr>
              ))}
              {!a.decisions.length && <tr><td colSpan={6} className="muted">No decisions yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
