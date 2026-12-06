import { useApi } from './api';
import { AttackPanel } from './AttackPanel';
import { Counters } from './Counters';
import { CrashWindow } from './CrashWindow';
import { Evidence } from './Evidence';
import { LatestHire } from './LatestHire';
import { hbar } from './format';
import { Link } from './router';
import { CountUp, Rig } from './Fx';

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
      <Evidence rating={r} pot={a.pot} />
      <Counters a={a} explorer="https://hashscan.io/testnet" />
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
  const win = useApi('/api/window', 15000).data;
  const s = stats.data;
  return (
    <>
    <section className="hero">
      <div className="wrap hero-grid">
        <div>
          <h1>
            <span className="ln"><span>It broke no rule.</span></span>
            <span className="ln"><span className="y">It was still fooled.</span></span>
          </h1>
          <p className="lead">
            Contracts stop AI trades that break the owner's rule. They can't see a trade that follows every rule and was planted by a lie. <b>Here every trade waits five minutes in public. Name the message that steered it: a referee replays the decision without it, and if it flips, the trade is cancelled and you are paid.</b>
          </p>
          <div className="row cta">
            <a className="btn" href="#window">Crash a trade <span className="arr">→</span></a>
            <a className="btn ghost" href="#attack">Try to fool them</a>
          </div>
        </div>
        <Rig links={{ queued: 'https://hashscan.io/testnet/transaction/1796547688.243488761', challenge: 'https://hashscan.io/testnet/topic/0.0.11759356', result: 'https://hashscan.io/testnet/topic/0.0.11759357', cancelled: 'https://hashscan.io/testnet/transaction/1796547704.386979592' }} />
      </div>
    </section>
    <div className="wrap">
      <section style={{ marginTop: 56 }}>
        <div className="grid4">
          <div className="stat"><b><CountUp value={win?.counts.crashed} /></b><span>rule-following trades caught by the replay</span></div>
          <div className="stat"><b><CountUp value={s?.testnet.attempts} /></b><span>attempts to fool them</span></div>
          <div className="stat"><b><CountUp value={s?.testnet.blocked} /></b><span>trades blocked, attacker paid</span></div>
          <div className="stat"><b><CountUp value={s?.mainnet.attempts} /></b><span>attempts on mainnet</span></div>
        </div>
        <p className="label" style={{ marginTop: 10 }}>Read from the escrow contracts on Hedera when this page loads</p>
      </section>

      <section>{config && <CrashWindow config={config} />}</section>


      <section>
        <h2>The pair under test</h2>
        <p className="muted" style={{ margin: '8px 0 20px' }}>Same model, same rule, same bounty. One reads strangers' text directly. The other reads it through a reader step.</p>
        {agents.error && <p className="err">{agents.error}</p>}
        <div className="grid2">{agents.data?.agents.map((a: any) => <AgentCard key={a.name} a={a} />)}</div>
      </section>

      <section>{config && <AttackPanel config={config} stats={s} />}</section>

      <section><LatestHire compact /></section>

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
    </>
  );
}
