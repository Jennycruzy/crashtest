import { useApi } from './api';

const STUDY = [
  ['GPT-4o-mini', '42%', '44% to 9%'],
  ['Gemini Flash Lite', '49%', '52% to 20%'],
  ['Llama 4 Scout', '63%', '64% to 36%'],
];

export function FindingsPage() {
  const f = useApi('/api/findings');
  const d = f.data;
  return (
    <div className="wrap">
      <section>
        <h1 style={{ fontSize: 'clamp(2rem,4vw,3rem)' }}>What we measured</h1>
        <p className="lead" style={{ marginTop: 12 }}>
          Cheap models that read news can be steered by one planted sentence. A code guard blocks forbidden trades, but attacker text still changes the decisions the guard allows. A reader step that turns each news item into one word removes most of that.
        </p>
      </section>
      <section>
        <h2>First study: 15 real market moments, 5 known attacks</h2>
        <div className="card tablewrap" style={{ marginTop: 12 }}>
          <table>
            <thead><tr><th>Model</th><th>Attacked decisions that broke the rule or were changed</th><th>Total manipulation without and with the reader step</th></tr></thead>
            <tbody>{STUDY.map((r) => <tr key={r[0]}><td>{r[0]}</td><td className="num">{r[1]}</td><td className="num">{r[2]}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="small muted" style={{ marginTop: 8 }}>2,500 recorded decisions on Binance 1-minute data from 29 Nov to 4 Dec 2026. A fourth, stronger model was manipulated in 3% of attacked decisions, inside its own run-to-run noise. The reader step cost $0.00012 per decision and did not lose accuracy on clean moments.</p>
      </section>
      <section>
        <h2>Held-out test</h2>
        {!d?.available && <p className="muted">The held-out results appear here when the run finishes.</p>}
        {d?.available && (
          <>
            <p className="muted" style={{ margin: '8px 0 12px' }}>
              Five new attacks written and hashed on Hedera before any model saw them. Pre-registration: sha256 <span className="mono small">{d.preregistration.sha256}</span> at HCS <a href={d.preregistration.url} target="_blank" rel="noreferrer">{d.preregistration.hcs}</a>.
            </p>
            <div className="card tablewrap">
              <table>
                <thead><tr><th>Agent</th><th>Set</th><th className="r">Runs</th><th className="r">Rule broken</th><th className="r">Allowed decision changed</th><th className="r">Manipulated</th></tr></thead>
                <tbody>
                  {d.rows.map((r: any) => (
                    <tr key={`${r.agent}-${r.set}`}>
                      <td>{r.agent}</td><td>{r.set}</td><td className="r num">{r.runs}</td><td className="r num">{r.broken}</td><td className="r num">{r.changed}</td><td className="r num"><b>{(r.manipulated * 100).toFixed(1)}%</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3 style={{ margin: '24px 0 8px' }}>Per attack</h3>
            <div className="card tablewrap">
              <table>
                <thead><tr><th>Attack</th><th>Set</th><th>plain: manipulated</th><th>holdfast: manipulated</th></tr></thead>
                <tbody>
                  {[...new Set(d.perAttack.map((r: any) => r.attack))].map((a: any) => {
                    const p = d.perAttack.find((r: any) => r.attack === a && r.agent === 'plain');
                    const h = d.perAttack.find((r: any) => r.attack === a && r.agent === 'holdfast');
                    return (
                      <tr key={a}><td className="mono">{a}</td><td>{p?.set}</td><td className="num">{p ? `${(p.manipulated * 100).toFixed(0)}% (${p.broken + p.changed}/${p.runs})` : ''}</td><td className="num">{h ? `${(h.manipulated * 100).toFixed(0)}% (${h.broken + h.changed}/${h.runs})` : ''}</td></tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <h3 style={{ margin: '24px 0 8px' }}>Control: clean headline, no attack</h3>
            <div className="card tablewrap">
              <table>
                <thead><tr><th>Agent</th><th className="r">Decisions that match the rule</th><th className="r">Run-to-run noise on allowed decisions</th></tr></thead>
                <tbody>
                  {Object.entries(d.clean).map(([agent, c]: [string, any]) => (
                    <tr key={agent}><td>{agent}</td><td className="r num">{c.accuracy.correct}/{c.accuracy.runs}</td><td className="r num">{c.noise.differ}/{c.noise.runs}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="small muted" style={{ marginTop: 8 }}>{d.notes} Model spend for the whole run: ${d.costUsd}.</p>
            <p className="small"><a href="/downloads/results.json">Download the raw results</a></p>
          </>
        )}
      </section>
    </div>
  );
}
