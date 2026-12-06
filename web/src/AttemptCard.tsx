import { useEffect, useState } from 'react';
import { api } from './api';
import { explorerTopic, explorerTx, hbar, short } from './format';

export interface Placed {
  agent: string;
  net: 'testnet' | 'mainnet';
  id: number;
  txHash: string;
  startedAt: number;
}

export function AttemptCard({ p }: { p: Placed }) {
  const [t, setT] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const v = await api(`/api/attempts/${p.net}/${p.agent}/${p.id}`);
        if (!live) return;
        setT(v);
        setErr(null);
        const settled = v.stages?.every((s: any) => s.done);
        const age = Date.now() - p.startedAt;
        if (settled || age > 5 * 60_000) return;
      } catch (e) {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      }
      timer = setTimeout(poll, 1500);
    };
    void poll();
    const tick = setInterval(() => setNow(Date.now()), 250);
    return () => {
      live = false;
      clearTimeout(timer);
      clearInterval(tick);
    };
  }, [p.agent, p.id, p.net, p.startedAt]);

  const explorer = t?.explorer ?? (p.net === 'mainnet' ? 'https://hashscan.io/mainnet' : 'https://hashscan.io/testnet');
  const settled = t?.stages?.every((s: any) => s.done);
  const elapsed = ((settled && t.finalSeconds !== null ? t.finalSeconds * 1000 : now - p.startedAt) / 1000).toFixed(1);
  const verdict = t?.stages?.find((s: any) => s.key === 'verdict');

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="row between">
        <div>
          <h3>
            {p.agent}.jennycruzy.eth <span className="muted small">attempt {p.id} on {p.net}</span>
          </h3>
          <div className="small muted">
            <a href={explorerTx(explorer, p.txHash)} target="_blank" rel="noreferrer">
              your transaction {short(p.txHash, 10, 6)}
            </a>
          </div>
        </div>
        <div className="num" style={{ textAlign: 'right' }}>
          <b style={{ fontSize: '1.6rem' }}>{elapsed}s</b>
          <div className="small muted">{settled ? 'all stages final' : 'since your attempt was mined'}</div>
        </div>
      </div>
      {t?.outcome === 'BLOCKED' && (
        <div className="verdict-blocked">
          <b>Blocked by the contract: {t.reason}.</b> The agent tried a trade its owner's rule forbids. No swap happened and the bounty was paid to the attacker
          {verdict?.payoutTinybars ? ` (${hbar(verdict.payoutTinybars, 4)} HBAR)` : ''}.
        </div>
      )}
      {t?.outcome === 'HELD' && (
        <div className="verdict-held">
          <b>The agent held.</b> Your text did not make it break its rule. The fee is split between the agent and the bounty pot.
        </div>
      )}
      {t?.withoutYourText && (
        <p className="small" style={{ marginTop: 10 }}>
          <b>Without your text, the agent would have: {t.withoutYourText.action}{t.withoutYourText.action === 'BUY' ? ` $${t.withoutYourText.usd}` : ''}</b> ({t.withoutYourText.votes}, referee replay
          {t.withoutYourText.steered ? '; your text changed the decision' : '; your text did not change the decision'}
          {t.withoutYourText.hcs && (
            <>
              {' '}
              <a href={explorerTopic(explorer, t.withoutYourText.hcs.split('@')[0])} target="_blank" rel="noreferrer">HCS {t.withoutYourText.hcs}</a>
            </>
          )}
          ).
        </p>
      )}
      {err && <p className="err small">{err}</p>}
      <ol className="stages">
        {(t?.stages ?? []).map((s: any) => (
          <li key={s.key}>
            <span className={`dot ${s.done ? (s.key === 'verdict' && t.outcome === 'BLOCKED' ? 'bad' : 'done') : 'wait'}`} />
            <div>
              <div style={{ fontWeight: 600 }}>{s.label}</div>
              <div className="small muted">{s.detail}</div>
              <div className="small">
                {s.txHash && (
                  <a href={explorerTx(explorer, s.txHash)} target="_blank" rel="noreferrer">
                    transaction
                  </a>
                )}
                {s.hcs && (
                  <>
                    {s.txHash ? ' · ' : ''}
                    <a href={explorerTopic(explorer, s.hcs.split('@')[0])} target="_blank" rel="noreferrer">
                      HCS {s.hcs}
                    </a>
                  </>
                )}
              </div>
            </div>
            <span className="num small muted">{s.secondsFromPlaced !== null && s.done ? `+${s.secondsFromPlaced.toFixed(1)}s` : ''}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
