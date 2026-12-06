import { useApi } from './api';
import { explorerTx, hbar, usd } from './format';
import { Link, useQuery } from './router';

const isoOfTs = (t: string) => new Date(Number(t.split('.')[0]) * 1000).toISOString().slice(0, 19).replace('T', ' ');

export function BooksPage({ name }: { name: string }) {
  const q = useQuery();
  const net = q.get('network') === 'mainnet' ? 'mainnet' : 'testnet';
  const { data: b, error } = useApi(`/api/books/${name}?network=${net}`, 15000);
  const accounts = useApi('/api/accounts');
  if (error && !b) return <div className="wrap"><p className="err">{error}</p></div>;
  if (!b) return <div className="wrap"><p className="muted">Reading the ledger from the chain...</p></div>;
  const k = b.books;
  const explorer = b.explorer;
  const costsHbar = k.networkFeesHbar + (k.modelCostHbar ?? 0) + (k.inputCostHbar ?? 0);
  return (
    <div className="wrap">
      <section>
        <div className="row between">
          <div>
            <h1 style={{ fontSize: 'clamp(2rem,4vw,3rem)' }}>{name}.jennycruzy.eth books</h1>
            <p className="lead" style={{ marginTop: 8 }}>Every line below is read from Hedera and linked to HashScan. Income counts only attempts from accounts we do not control.</p>
          </div>
          <div className="seg">
            <Link to={`/books/${name}?network=testnet`}><button className={net === 'testnet' ? 'on' : ''}>Testnet</button></Link>
            <Link to={`/books/${name}?network=mainnet`}><button className={net === 'mainnet' ? 'on' : ''}>Mainnet</button></Link>
          </div>
        </div>
        {net === 'testnet' && <p className="small muted" style={{ marginTop: 8 }}>Testnet is the playground: HBAR here has no market value. The mainnet tab holds the real books.</p>}
      </section>

      <section>
        <div className="grid4">
          <div className="stat"><b className="num">{k.incomeOutsideHbar.toFixed(3)}</b><span>HBAR income from outside accounts</span></div>
          <div className="stat"><b className="num">{costsHbar.toFixed(3)}</b><span>HBAR costs (network fees and model calls)</span></div>
          <div className="stat"><b className="num">{k.marginHbar === null ? 'n/a' : k.marginHbar.toFixed(3)}</b><span>HBAR margin</span></div>
          <div className="stat"><b className="num">{k.attemptsOutside}</b><span>attempts from outside accounts</span></div>
        </div>
        <p className="small muted" style={{ marginTop: 10 }}>
          Price used: {usd(k.priceUsd, 5)} per HBAR from the Chainlink feed the contract uses. From our own accounts, not counted: {k.incomeOursHbar.toFixed(3)} HBAR from {k.attemptsOurs} attempts.
        </p>
        <p className="small muted" style={{ marginTop: 6 }}>
          Paid x402 calls from outside accounts, counted as income: {k.x402.outsideCalls} calls, {k.x402.outsideHbar.toFixed(3)} HBAR. From our own accounts, not counted: {k.x402.oursCalls} calls, {k.x402.oursHbar.toFixed(3)} HBAR. Model cost of the {k.x402.checks} paid checks so far: {usd(k.x402.checkModelCostUsd, 5)}, included in the costs above.
        </p>
      </section>

      <section>
        <h2>How the agent earns and what it pays</h2>
        <div className="card" style={{ marginTop: 12 }}>
          <dl className="kv">
            <dt>Income</dt><dd>60% of the fee of every held attempt goes to the agent's earnings, the other 40% to the bounty pot. A paid signal is the second income line. The third is x402: any developer or agent can pay holdfast 0.2 HBAR for a manipulation check or 0.05 HBAR for the signed rating, and only payers we do not control count as income.</dd>
            <dt>Costs</dt><dd>Hedera transaction fees paid by the agent's own account ({k.networkFeesHbar.toFixed(4)} HBAR) and model calls ({usd(k.modelCostUsd, 5)}), which include the model call behind every paid check{k.inputPurchases > 0 ? <>, and market news the agent bought for itself over x402 ({k.inputPurchases} purchases, {usd(k.inputCostUsd, 4)}, each logged to its decision record)</> : null}.</dd>
            <dt>Agent account</dt><dd>{b.agentAccount ? <a href={`${explorer}/account/${b.agentAccount}`} target="_blank" rel="noreferrer">{b.agentAccount}</a> : 'n/a'} holds {b.agentBalanceHbar === null ? 'n/a' : `${b.agentBalanceHbar.toFixed(2)} HBAR`}</dd>
            <dt>Escrow</dt><dd><a href={`${explorer}/contract/${b.escrow}`} target="_blank" rel="noreferrer">{b.escrow}</a></dd>
          </dl>
        </div>
      </section>

      <section>
        <h2>Trading</h2>
        <p className="muted small" style={{ margin: '6px 0 12px' }}>Real swaps on SaucerSwap, shown apart from operating income. {net === 'testnet' ? 'Testnet trades use the playground dollar token.' : 'Mainnet trades use USDC.'}</p>
        <div className="card">
          <div className="grid4">
            <div className="stat"><b className="num">{k.trading.fills}</b><span>executed swaps</span></div>
            <div className="stat"><b className="num">{k.trading.hbarBought.toFixed(3)}</b><span>HBAR bought</span></div>
            <div className="stat"><b className="num">{usd(k.trading.avgCostUsd, 5)}</b><span>average cost per HBAR</span></div>
            <div className="stat"><b className="num">{usd(k.trading.unrealisedUsd, 4)}</b><span>unrealised result</span></div>
          </div>
        </div>
      </section>

      <section>
        <h2>Ledger</h2>
        <div className="card tablewrap" style={{ marginTop: 12 }}>
          <table>
            <thead><tr><th>Time (UTC)</th><th>Line</th><th>Whose</th><th className="r">HBAR</th><th>Link</th></tr></thead>
            <tbody>
              {[...k.lines].reverse().slice(0, 120).map((l: any, i: number) => (
                <tr key={i}>
                  <td className="num small">{l.at.includes('.') && Number(l.at.split('.')[0]) > 1e9 ? isoOfTs(l.at) : l.at}</td>
                  <td className="small">{l.note}</td>
                  <td className="small">{l.counterparty === 'outside' ? <span className="pill green">outside</span> : l.counterparty === 'ours' ? <span className="pill">ours, not counted</span> : ''}</td>
                  <td className="r num">{l.hbar >= 0 ? '+' : ''}{l.hbar.toFixed(4)}</td>
                  <td className="small">{l.txHash ? <a href={explorerTx(explorer, l.txHash)} target="_blank" rel="noreferrer">HashScan</a> : ''}</td>
                </tr>
              ))}
              {!k.lines.length && <tr><td colSpan={5} className="muted">No lines yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>Accounts we control</h2>
        <p className="muted small" style={{ margin: '6px 0 12px' }}>Income from these is never counted. Sponsored player accounts are added as they are created.</p>
        <div className="card tablewrap">
          <table>
            <thead><tr><th>Account</th><th>Network</th><th>Address</th></tr></thead>
            <tbody>
              {accounts.data?.ours.map((o: any) => (
                <tr key={o.evm}><td>{o.label}</td><td className="small">{o.network}</td><td className="mono small">{o.id ? `${o.id} ` : ''}{o.evm}</td></tr>
              ))}
              {accounts.data?.players.map((p: any) => (
                <tr key={p.address}><td>sponsored player</td><td className="small">hedera-testnet</td><td className="mono small">{p.accountId ?? ''} {p.address}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
void hbar;
