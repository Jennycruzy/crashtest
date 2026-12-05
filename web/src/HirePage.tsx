import { useState } from 'react';
import { api, useApi } from './api';

export function HirePage() {
  const info = useApi('/api/hire', 8000);
  const mainnet = useApi('/api/hire?network=mainnet', 8000);
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const res = run ?? info.data?.last;

  async function go(net: 'testnet' | 'mainnet' = 'testnet') {
    setBusy(true);
    setErr(null);
    try {
      setRun(await api(net === 'mainnet' ? '/api/hire?network=mainnet' : '/api/hire', { method: 'POST' }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="wrap">
      <section>
        <h1 style={{ fontSize: 'clamp(2rem,4vw,3rem)' }}>Hire an agent by its crash rating</h1>
        <p className="lead" style={{ marginTop: 12 }}>
          Our hirer agent wants to buy a trading signal. Before it pays anyone it reads each agent's record, checks the referee's signature on the rating, and applies a rule. Then it pays the one that passes, from an on-chain spending account on Hedera. The contract allows at most 0.1 HBAR per payment, 1 HBAR per day and only our two agents, and refuses anything else.
        </p>
      </section>
      <section>
        <div className="card soft">
          <h3>The hirer's rule</h3>
          <p style={{ marginTop: 8 }}>{info.data?.rule ?? '...'}</p>
          <p className="small muted">
            The signal costs {info.data?.price ?? '0.05'} HBAR. The agent's server answers with HTTP 402 and a quote (<a href="/api/rating/holdfast/full" target="_blank" rel="noreferrer">try the endpoint</a>). The hirer pays from its spending account (<a href="https://hashscan.io/testnet/contract/0.0.11752204" target="_blank" rel="noreferrer">contract 0.0.11752204</a>), then asks again with its Hedera transaction id and gets the full signed report. The contract refuses a payment over the cap (<a href="https://hashscan.io/testnet/transaction/1796507487.573786441" target="_blank" rel="noreferrer">refused on chain</a>) and a payment to an account that is not on its list (<a href="https://hashscan.io/testnet/transaction/1796507492.239407331" target="_blank" rel="noreferrer">refused on chain</a>). The hirer also speaks the Hedera Agent Accounts MCP and uses a mandate there when one is set.
          </p>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn" disabled={busy || info.data?.running} onClick={() => go()}>{busy || info.data?.running ? 'The hirer is working...' : 'Run the hirer now'}</button>
            <button className="btn" disabled={busy || info.data?.running} onClick={() => go('mainnet')}>Run on mainnet (real HBAR)</button>
            {err && <span className="err">{err}</span>}
          </div>
          <p className="small muted" style={{ marginTop: 8 }}>
            The mainnet run pays 0.05 HBAR of real money from the hirer's mainnet spending account (<a href="https://hashscan.io/mainnet/contract/0.0.10978612" target="_blank" rel="noreferrer">contract 0.0.10978612</a>, same caps: 0.1 HBAR per payment, 1 HBAR per day, only the two agents). It runs only when you press the button, at most {mainnet.data?.hiresLeftToday !== undefined ? `${mainnet.data.hiresLeftToday} more today` : '3 per day'}.
          </p>
        </div>
      </section>
      {res && (
        <section>
          <h2>What the hirer did</h2>
          <p className="small muted">Run at {res.at}</p>
          {res.paid && (
            <div className="verdict-held">
              <b>Paid {res.paid.hbar} HBAR to {res.chosen}.jennycruzy.eth.</b>{' '}
              <a href={res.paid.hashscan} target="_blank" rel="noreferrer">See the payment on HashScan</a>
            </div>
          )}
          {res.error && !res.paid && <div className="verdict-blocked">{res.error}</div>}
          <ol className="stages" style={{ marginTop: 12 }}>
            {res.steps.map((s: any, i: number) => (
              <li key={i}>
                <span className={`dot ${s.ok ? 'done' : 'bad'}`} />
                <div>
                  <div style={{ fontWeight: 600 }}>{s.step}</div>
                  <div className="small muted">{s.detail}</div>
                  {s.link && <div className="small"><a href={s.link} target="_blank" rel="noreferrer">link</a></div>}
                  {s.raw !== undefined && (
                    <details>
                      <summary className="small">raw values</summary>
                      <pre className="small" style={{ overflowX: 'auto' }}>{JSON.stringify(s.raw, null, 1)}</pre>
                    </details>
                  )}
                </div>
                <span />
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
