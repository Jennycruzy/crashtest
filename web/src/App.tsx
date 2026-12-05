import { useApi } from './api';
import { Home } from './Home';
import { AgentPage } from './AgentPage';
import { BooksPage } from './BooksPage';
import { VerifyPage } from './VerifyPage';
import { FindingsPage } from './FindingsPage';
import { ListPage } from './ListPage';
import { HirePage } from './HirePage';
import { Link, usePath } from './router';

const NAV: [string, string][] = [
  ['/', 'Attack'],
  ['/agent/holdfast', 'Agents'],
  ['/books/holdfast', 'Books'],
  ['/hire', 'Hire'],
  ['/verify', 'Verify'],
  ['/findings', 'Findings'],
  ['/list', 'List yours'],
];

export function App() {
  const path = usePath();
  const cfg = useApi('/api/config');
  const config = cfg.data;
  let page;
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'agent' && parts[1]) page = <AgentPage name={parts[1]} />;
  else if (parts[0] === 'books' && parts[1]) page = <BooksPage name={parts[1]} />;
  else if (parts[0] === 'hire') page = <HirePage />;
  else if (parts[0] === 'verify') page = config ? <VerifyPage config={config} /> : null;
  else if (parts[0] === 'findings') page = <FindingsPage />;
  else if (parts[0] === 'list') page = <ListPage />;
  else page = <Home config={config} />;
  const on = (to: string) => (to === '/' ? path === '/' : path.startsWith(`/${to.split('/')[1]}`));
  return (
    <>
      <header className="top">
        <div className="wrap">
          <Link className="brand" to="/"><i />Crash Test</Link>
          <nav className="main" aria-label="Main">
            {NAV.map(([to, label]) => <Link key={to} to={to} className={on(to) ? 'on' : ''}>{label}</Link>)}
          </nav>
        </div>
      </header>
      <main>{cfg.error && !config ? <div className="wrap"><p className="err">{cfg.error}</p></div> : page}</main>
      <footer>
        <div className="wrap">
          <span>Crash Test runs on Hedera with names on ENS.</span>
          <span><a href="https://github.com/Jennycruzy/crashtest" target="_blank" rel="noreferrer">Source</a> · <a href="/api/health">Status</a></span>
        </div>
      </footer>
    </>
  );
}
