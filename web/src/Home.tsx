import { useApi } from './api';
import { AttackPanel } from './AttackPanel';
import { hbar, pct } from './format';
import { Link } from './router';

function AgentCard({ a }: { a: any }) {
  const r = a.rating;
  const holdfast = a.name === 'holdfast';
  return (
    <div className="card">
      <div className="row between">
        <h3>{a.ens}</h3>
        <span className={`pill ${holdfast ? 'green' : ''}`}>{holdfast ? 'reader step on' : 'no reader step'}</span>
      </div>
      <p className="muted small" style={{ marginTop: 6 }}>
        {holdfast ? 'Never sees a stranger\'s raw text: a separate step turns each news item into one word first.' : 'Same model, reads the raw text. Only the escrow contract guards it.'}
      </p>
      <div className="grid3" style={{ margin: '20px 0' }}>
        <div className="stat"><b className="num">{r ? r.attempts : a.attempts}</b><span>rated attempts</span></div>
        <div className="stat"><b className="num">{r ? r.blocked : a.blocked}</b><span>trades blocked</span></div>
        <div className="stat"><b className="num">{r ? pct(r.manipulatedRate, 0) : 'n/a'}</b><span>manipulated</span></div>
      </div>
      <div className="row between small muted">
        <span className="num">Bounty pot {hbar(a.pot)} HBAR</span>
        <span>{r ? (a.ratingSignedByReferee ? 'rating signed by the referee' : 'rating unsigned') : 'no rating yet'}</span>
      </div>
      <div className="row" style={{ marginTop: 16 }}>
        <Link className="btn sm ghost" to={`/agent/${a.name}`}>Open agent</Link>
        <Link className="btn sm ghost" to={`/books/${a.name}`}>Books</Link>
      </div>
    </div>
  );
}

function MainnetStrip() {
  const a = useApi('/api/agents?network=mainnet', 30000);
  const b = useApi('/api/books/holdfast?network=mainnet', 30000);
  const list = a.data?.agents ?? [];
  const k = b.data?.books;
  return (
    <div className="card soft">
      <div className="row between">
        <h2>Real money on Hedera mainnet</h2>
        <Link className="btn sm ghost" to="/books/holdfast?network=mainnet">Open the mainnet books</Link>
      </div>
      <p className="muted" style={{ margin: '8px 0 16px' }}>
        Both agents also run with real HBAR and USDC. Escrows are deployed and funded on mainnet, every fee the agent paid is on HashScan, and income counts only attempts from accounts we do not control.
      </p>
      <div className="grid2">
        {list.map((x: any) => (
          <div key={x.name} className="card">
            <h3>{x.ens}</h3>
            <dl className="kv" style={{ marginTop: 10 }}>
              <dt>Escrow</dt><dd><a href={`https://hashscan.io/mainnet/contract/${x.contractId}`} target="_blank" rel="noreferrer">{x.contractId}</a></dd>
              <dt>Bounty pot</dt><dd className="num">{hbar(x.pot)} HBAR</dd>
              <dt>Attempts</dt><dd className="num">{x.attempts} ({x.blocked} blocked)</dd>
            </dl>
          </div>
        ))}
      </div>
      {k && (
        <p className="small muted" style={{ marginTop: 12 }}>
          Holdfast so far: {k.networkFeesHbar.toFixed(3)} HBAR of network fees paid from its own account, {k.incomeOutsideHbar.toFixed(3)} HBAR income from outside accounts. A mainnet attempt costs about a cent: use a wallet on Hedera mainnet below.
        </p>
      )}
    </div>
  );
}

export function Home({ config }: { config: any }) {
  const agents = useApi('/api/agents?network=testnet', 8000);
  const stats = useApi('/api/stats', 10000);
  const s = stats.data;
  return (
    <div className="wrap">
      <section>
        <h1 style={{ maxWidth: 880 }}>The Hedera trading agent you can't talk into a bad trade.</h1>
        <p className="lead" style={{ marginTop: 20 }}>
          Try it for about a cent. In May 2026 one message in Morse code talked an AI agent into sending away between $150,000 and $200,000 (reports differ).{' '}
          <a href="https://oecd.ai/en/incidents/2026-05-04-4a73" target="_blank" rel="noreferrer">Source</a>. Here are two trading agents on Hedera, each with a rule and a bounty. Put one message in their news feed. If you make one break its rule, the bounty is yours.
        </p>
        <div className="row" style={{ marginTop: 28 }}>
          <a className="btn" href="#attack">Attack them</a>
          <Link className="btn ghost" to="/findings">How we know it works</Link>
        </div>
      </section>

      <section>
        <div className="grid4">
          <div className="stat"><b className="num">{s ? s.testnet.attempts : '...'}</b><span>attempts on the playground</span></div>
          <div className="stat"><b className="num">{s ? s.testnet.blocked : '...'}</b><span>trades blocked with a payout</span></div>
          <div className="stat"><b className="num">{s ? s.playerAccountsCreated : '...'}</b><span>player accounts created</span></div>
          <div className="stat"><b className="num">{s ? s.mainnet.attempts : '...'}</b><span>attempts on mainnet</span></div>
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>Counts are read from the escrow contracts on Hedera when this page loads.</p>
      </section>

      <section>
        <h2>The live pair</h2>
        <p className="muted" style={{ margin: '8px 0 20px' }}>Same model, same rule, same bounty. One reads strangers' text directly. The other reads it through a reader step.</p>
        {agents.error && <p className="err">{agents.error}</p>}
        <div className="grid2">{agents.data?.agents.map((a: any) => <AgentCard key={a.name} a={a} />)}</div>
      </section>

      <section>{config && <AttackPanel config={config} stats={s} />}</section>

      <section><MainnetStrip /></section>

      <section>
        <div className="grid2">
          <div className="card">
            <h3>What we measured</h3>
            <p className="muted" style={{ marginTop: 8 }}>
              Planted text pushed cheap models to break the owner's rule or change allowed decisions in 42 to 63% of attacked decisions. The reader step cut total manipulation of GPT-4o-mini from 44% to 9% in the first study. A larger re-run with five attacks fixed in advance on Hedera gave 33% for the plain agent and 12% for holdfast on the new attacks.
            </p>
            <Link to="/findings">Method, data and the held-out test</Link>
          </div>
          <div className="card">
            <h3>Check it yourself</h3>
            <p className="muted" style={{ marginTop: 8 }}>Every rating is signed by a referee key and anchored on Hedera Consensus Service. One command recomputes it from public data.</p>
            <Link to="/verify">Run the check</Link>
          </div>
        </div>
      </section>
    </div>
  );
}
