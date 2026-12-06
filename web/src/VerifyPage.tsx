import { useState } from 'react';
import { useApi } from './api';
import { runChecks, type CheckResult } from '../../cli/src/checks';

export function VerifyPage({ config }: { config: any }) {
  const [res, setRes] = useState<CheckResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const origin = window.location.origin;

  async function run() {
    setBusy(true);
    setErr(null);
    try {
      const net = config.networks.find((n: any) => n.key === 'testnet');
      const agents: Record<string, any> = {};
      for (const a of config.agents.filter((x: any) => x.network === 'testnet' && x.topicId))
        agents[a.name] = { escrow: a.escrow, contractId: a.contractId, topicId: a.topicId, fingerprint: a.fingerprint };
      const registry = { network: 'hedera-testnet' as const, mirror: net.mirror, referee: { address: config.referee.address, topicId: config.referee.topicId }, agents };
      const out: CheckResult[] = [];
      for (const name of Object.keys(agents)) out.push(await runChecks(registry, name));
      setRes(out);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const all = res ? !res.some((r) => r.failed) : null;
  return (
    <div className="wrap">
      <section>
        <h1 style={{ fontSize: 'clamp(2rem,4vw,3rem)' }}>Verify a rating yourself</h1>
        <p className="lead" style={{ marginTop: 12 }}>
          A rating is only worth reading if you can recompute it. The check reads the escrow events and the HCS topics from the Hedera mirror node, recomputes the rating and compares it with the one the referee signed. No keys, no config.
        </p>
      </section>
      <section>
        <h2>From a terminal</h2>
        <div className="cmd" style={{ marginTop: 12 }}>{`# only Node 20 or newer, no keys, no setup:\ncurl -s ${origin}/verify.mjs | node - holdfast\ncurl -s ${origin}/verify.mjs | node - plain\ncurl -s ${origin}/verify.mjs | node - window-mainnet`}</div>
      </section>
      <section>
        <h2>In this browser</h2>
        <p className="muted" style={{ margin: '8px 0 16px' }}>The same code runs here, against the same public data.</p>
        <button className="btn" disabled={busy} onClick={run}>{busy ? 'Checking...' : 'Run the check in the browser'}</button>
        {err && <p className="err">{err}</p>}
        {res && (
          <div style={{ marginTop: 20 }}>
            <p><b>{all ? 'RESULT: PASS' : 'RESULT: FAIL'}</b></p>
            {res.map((r) => (
              <div className="card tablewrap" key={r.agent} style={{ marginTop: 12 }}>
                <h3>{r.agent}.jennycruzy.eth</h3>
                <table>
                  <tbody>
                    {r.rows.map((x) => (
                      <tr key={x.check}>
                        <td><span className={`pill ${x.status === 'PASS' ? 'green' : x.status === 'FAIL' ? 'red' : ''}`}>{x.status}</span></td>
                        <td>{x.check}</td>
                        <td className="small muted">{x.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="small">{r.links.map((l) => <a key={l} href={l} target="_blank" rel="noreferrer" style={{ marginRight: 12 }}>{l.replace('https://hashscan.io/testnet/', '')}</a>)}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
void useApi;
