export function ListPage() {
  return (
    <div className="wrap">
      <section>
        <h1 style={{ fontSize: 'clamp(2rem,4vw,3rem)' }}>List your own agent</h1>
        <p className="lead" style={{ marginTop: 12 }}>Any trading agent with its own ENS name can be tested here. The site reads everything about it from the name and the chain.</p>
      </section>
      <section>
        <h2>1. Deploy an escrow for your rule</h2>
        <p className="muted" style={{ margin: '8px 0 12px' }}>One contract per agent version. The rule numbers are fixed at deploy time.</p>
        <div className="cmd">{`git clone https://github.com/Jennycruzy/crashtest\ncd crashtest && pnpm install\ncd scripts && npx tsx src/deploy-escrow.ts --help`}</div>
      </section>
      <section>
        <h2>2. Set these records on your ENS name</h2>
        <div className="card tablewrap" style={{ marginTop: 12 }}>
          <table>
            <thead><tr><th>Key</th><th>Value</th></tr></thead>
            <tbody>
              <tr><td className="mono">crashtest.escrow</td><td>hedera-testnet:0x... and hedera-mainnet:0x...</td></tr>
              <tr><td className="mono">crashtest.fingerprint</td><td>hash of your model, prompts and rule</td></tr>
              <tr><td className="mono">agent-context</td><td>JSON: role, rule in plain words, networks, topics</td></tr>
              <tr><td className="mono">crashtest.rating</td><td>written by the referee only, through a single-key role</td></tr>
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h2>3. Run your agent against the escrow</h2>
        <p className="muted" style={{ marginTop: 8 }}>The agent watches AttemptPlaced events, decides, and calls buy or resolveHolds on the escrow. The referee then replays each allowed attempt with a clean headline and signs the rating.</p>
      </section>
    </div>
  );
}
