import { useEffect, useState } from 'react';
import { createEndpoint, getMe, getRequest, type Detail, type User } from './api';
import { useLiveRequests } from './hooks';
import './App.css';

const token = location.pathname.startsWith('/e/') ? location.pathname.slice(3) : null;

export default function App() {
  return token ? <EndpointPage token={token} /> : <Landing />;
}

function Landing() {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [user, setUser] = useState<User | null>(null);
    useEffect(() => { getMe().then((r) => setUser(r.user)); }, []);

    async function start() {
        setBusy(true);
        setError('');
        try {
            const ep = await createEndpoint();
            location.href = `/e/${ep.token}`;
        } catch {
            setError('Endpoint limit reached. Delete one or sign in for more.');
            setBusy(false);
        }
    }

    return (
        <main>
            <h1>Hookbox</h1>
            <p>Get a URL. Point a webhook at it. Watch requests arrive live.</p>
            <button onClick={start} disabled={busy}>Create endpoint</button>
            {error && <p role="alert">{error}</p>}
            {user
                ? <p>Signed in as {user.login}</p>
                : <p><a href="/auth/github">Sign in with GitHub</a> to keep endpoints for 7 days.</p>}
            <p><small>Captured payloads may contain secrets. Anonymous endpoints are deleted after 24 hours.</small></p>
        </main>
    );
}

function EndpointPage({ token }: { token: string }) {
  const [method, setMethod] = useState('');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Detail | null>(null);
  const { items, connected, hasMore, loadMore } = useLiveRequests(token, method, q);
  const captureUrl = `${location.origin}/h/${token}`;

  useEffect(() => { // debounce the search box
    const t = setTimeout(() => setQ(text), 300);
    return () => clearTimeout(t);
  }, [text]);

  return (
      <main>
        <header>
          <h1>Endpoint</h1>
          <code>{captureUrl}</code>{' '}
          <button onClick={() => navigator.clipboard.writeText(captureUrl)}>Copy</button>{' '}
          <span role="status">{connected ? 'Live' : 'Reconnecting...'}</span>
        </header>

        <div className="filters">
          <label>Method{' '}
            <select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="">All</option>
              {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => <option key={m}>{m}</option>)}
            </select>
          </label>{' '}
          <label>Search{' '}
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="path, header, or body text" />
          </label>
        </div>

        <div className="sr-only" aria-live="polite">
          {items[0] ? `Latest request: ${items[0].method} ${items[0].path}` : ''}
        </div>

        <div className="split">
          <ul className="list">
            {items.map((it) => (
                <li key={it.id}>
                  <button onClick={() => getRequest(token, it.id).then(setSelected)} aria-current={selected?.id === it.id}>
                    <strong>{it.method}</strong> {it.path}{' '}
                    <small>{new Date(it.received_at).toLocaleTimeString()} · {it.size} B</small>
                  </button>
                </li>
            ))}
            {items.length === 0 && <li>Waiting for requests. Send one with curl to the URL above.</li>}
            {hasMore && <li><button onClick={loadMore}>Load more</button></li>}
          </ul>
          {selected && <DetailPane d={selected} />}
        </div>
      </main>
  );
}

function pretty(d: Detail): string {
  if (d.body_text === null) return `(binary, ${d.size} bytes, base64)\n${d.body_base64}`;
  try { return JSON.stringify(JSON.parse(d.body_text), null, 2); } catch { return d.body_text; }
}

function DetailPane({ d }: { d: Detail }) {
  const [raw, setRaw] = useState(false);
  return (
      <section aria-label="Request detail">
        <h2>{d.method} {d.path}</h2>
        <h3>Headers</h3>
        <pre>{JSON.stringify(d.headers, null, 2)}</pre>
        <h3>Query</h3>
        <pre>{JSON.stringify(d.query, null, 2)}</pre>
        <h3>Body <button onClick={() => setRaw(!raw)}>{raw ? 'Pretty' : 'Raw'}</button></h3>
        <pre>{raw ? (d.body_text ?? d.body_base64) : pretty(d)}</pre>
      </section>
  );
}