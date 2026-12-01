import { useEffect, useState } from 'react';
import backendScript from '../../backend/Code.gs?raw';
import { call, connectLink, getConn, setConn } from '../lib/api';
import { parseNotesText } from '../lib/links';
import { connectionChanged, findByUrl, getData, importEntries, setDocUrl, syncNow, toast, useSync, type ImportEntry } from '../lib/store';
import { Close } from './icons';

export const EXPECTED_BACKEND = Number(/BACKEND_VERSION = (\d+)/.exec(backendScript)?.[1] ?? 1);

interface PingResult {
  doc?: { url: string };
  alphaxiv?: boolean;
  docWrites?: boolean;
  server?: string;
  version?: number;
}

export function Settings({ onClose }: { onClose: () => void }) {
  const conn = getConn();
  const sync = useSync();
  const [url, setUrl] = useState(conn?.url ?? '');
  const [token, setToken] = useState(conn?.token ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const [ping, setPing] = useState<PingResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [axDebug, setAxDebug] = useState<string | null>(null);
  const [guide, setGuide] = useState(!conn);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const connect = () =>
    run('connect', async () => {
      const c = { url: url.trim(), token: token.trim() };
      if (!/^https?:\/\//.test(c.url)) throw new Error('Paste the Apps Script web-app URL (https://script.google.com/macros/s/…/exec) or your tailnet server (https://<mac>.ts.net/api).');
      if (location.protocol === 'https:' && c.url.startsWith('http:')) throw new Error('This page is HTTPS, so the backend must be HTTPS too (use tailscale serve).');
      const r = await call<PingResult>('ping', {}, c);
      setConn(c);
      setPing(r);
      connectionChanged();
      toast('Connected — syncing your roadmap', 'ok');
    });

  const disconnect = () => {
    setConn(null);
    setPing(null);
    connectionChanged();
  };

  const copy = async (text: string, what: string) => {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`, 'ok', undefined, 2000);
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(getData(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `paper-roadmap-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const outdated = conn && sync.backendVersion !== undefined && sync.backendVersion < EXPECTED_BACKEND;

  return (
    <div className="modal-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Settings">
        <header>
          <h2>Settings</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Close />
          </button>
        </header>

        <section>
          <h3>Backend connection</h3>
          <p className="muted">
            A tiny Google Apps Script attached to your notes doc syncs the roadmap across machines, updates alphaXiv and writes doc entries. Without it everything still works locally on this machine.
          </p>
          {outdated && <div className="callout warn">Your backend script is older than this app (v{sync.backendVersion} &lt; v{EXPECTED_BACKEND}). Copy the script below, paste it over Code.gs and redeploy a new version.</div>}
          <label>
            Web app URL
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://script.google.com/macros/s/…/exec  or  https://<mac>.ts.net/api" spellCheck={false} />
          </label>
          <label>
            Token
            <input value={token} onChange={(e) => setToken(e.target.value)} placeholder="from the setup() log (anything for the tailnet server)" spellCheck={false} type="password" />
          </label>
          <div className="row">
            <button className="primary" onClick={connect} disabled={!url || !token || !!busy}>
              {busy === 'connect' ? 'Connecting…' : conn ? 'Save & test' : 'Connect'}
            </button>
            {conn && (
              <>
                <button onClick={() => copy(connectLink(conn), 'Connect link')}>Copy link for another machine</button>
                <button className="ghost danger" onClick={disconnect}>
                  Disconnect
                </button>
              </>
            )}
          </div>
          {err && <div className="callout err">{err}</div>}
          {(ping || (conn && sync.mode !== 'error')) && (
            <ul className="checks">
              <li className={conn ? 'ok' : ''}>Backend reachable{sync.backendVersion ? ` (v${sync.backendVersion})` : ''}</li>
              <li className={sync.docUrl || ping?.doc ? 'ok' : ''}>
                Notes doc linked{' '}
                {(sync.docUrl || ping?.doc?.url) && (
                  <a href={sync.docUrl || ping?.doc?.url} target="_blank" rel="noopener">
                    open ↗
                  </a>
                )}
              </li>
              {ping && (
                <li className={ping.alphaxiv ? 'ok' : 'warn'}>
                  {ping.alphaxiv ? 'alphaXiv API key set' : ping.server === 'tailnet' ? 'alphaXiv key missing — add "alphaxivApiKey" to ~/.paper-roadmap/config.json on the server' : 'alphaXiv key missing — set ALPHAXIV_API_KEY and re-run setup()'}
                </li>
              )}
              {ping?.server === 'tailnet' && (
                <li className={ping.docWrites ? 'ok' : 'warn'}>
                  {ping.docWrites ? 'Doc writing via Apps Script' : 'Doc writing off — add appsScriptUrl/appsScriptToken to the server config to enable'}
                </li>
              )}
            </ul>
          )}
          {sync.mode === 'error' && conn && <div className="callout err">Last sync failed: {sync.error}</div>}
        </section>

        <section>
          <button className="disclosure" onClick={() => setGuide((g) => !g)}>
            {guide ? '▾' : '▸'} One-time setup (≈2 minutes)
          </button>
          {guide && (
            <ol className="steps">
              <li>
                Open your reading-notes Google Doc → <b>Extensions → Apps Script</b>.
              </li>
              <li>
                Replace everything in <code>Code.gs</code> with the backend script:{' '}
                <button className="inline" onClick={() => copy(backendScript, 'Backend script')}>
                  Copy script
                </button>
              </li>
              <li>
                Create an alphaXiv key at{' '}
                <a href="https://www.alphaxiv.org" target="_blank" rel="noopener">
                  alphaxiv.org
                </a>{' '}
                → Settings → MCP/API and paste it into <code>ALPHAXIV_API_KEY</code> at the top of the script.
              </li>
              <li>
                Pick <code>setup</code> in the function dropdown → <b>Run</b> → approve access. Copy the <b>TOKEN</b> from the execution log.
              </li>
              <li>
                <b>Deploy → New deployment</b> → type <b>Web app</b> · Execute as <b>Me</b> · Who has access <b>Anyone</b> → Deploy. Copy the web-app URL.
              </li>
              <li>Paste the URL and token above and hit Connect. On other machines, use “Copy link for another machine”.</li>
            </ol>
          )}
        </section>

        <section>
          <h3>Notes doc</h3>
          <label>
            Link to your reading-notes Google Doc (for the “Notes” button; filled in automatically once the backend is connected)
            <input
              defaultValue={sync.docUrl ?? ''}
              placeholder="https://docs.google.com/document/d/…"
              spellCheck={false}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v === (sync.docUrl ?? '')) return;
                if (v && !v.startsWith('https://docs.google.com/')) return toast('That isn’t a Google Docs link', 'err');
                setDocUrl(v);
                toast(v ? 'Notes doc linked' : 'Notes doc link removed', 'ok', undefined, 1800);
              }}
            />
          </label>
        </section>

        <ImportPanel
          fromBackend={
            conn
              ? async () => (await call<{ entries: ImportEntry[] }>('importDoc')).entries
              : undefined
          }
        />

        <section>
          <h3>Data</h3>
          <div className="row wrap">
            <button disabled={!conn || !!busy} onClick={() => run('sync', () => syncNow())}>
              {busy === 'sync' ? 'Syncing…' : 'Sync now'}
            </button>
            <button
              disabled={!conn || !!busy}
              onClick={() =>
                run('ax', async () => {
                  const r = await call<{ raw: string; folders: Record<string, string> }>('alphaxivDebug');
                  setAxDebug(`Folders found: ${JSON.stringify(r.folders)}\n\n${r.raw}`);
                })
              }
            >
              {busy === 'ax' ? 'Checking…' : 'Test alphaXiv'}
            </button>
            <button onClick={exportJson}>Export JSON</button>
          </div>
          {axDebug && <pre className="debug">{axDebug}</pre>}
          <p className="muted small">
            Stored: links, titles, authors, a short abstract snippet, your day plan. Never paper contents. Build {__BUILD_ID__}.
          </p>
        </section>
      </div>
    </div>
  );
}

/** Import already-read links into Completed: paste text from your doc (or pull it via the backend), review, import. */
function ImportPanel({ fromBackend }: { fromBackend?: () => Promise<ImportEntry[]> }) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<(ImportEntry & { on: boolean; dup: boolean })[] | null>(null);
  const [busy, setBusy] = useState(false);

  const review = (entries: ImportEntry[]) =>
    setRows(entries.map((e) => ({ ...e, dup: !!findByUrl(e.url), on: !findByUrl(e.url) })));

  const chosen = rows?.filter((r) => r.on && !r.dup) ?? [];

  return (
    <section>
      <h3>Import what you’ve already read</h3>
      <p className="muted">
        Open your notes doc, select all (Ctrl+A), copy, and paste it here. Every <code>link - Title</code> line becomes a finished card. Notes text is ignored. Nothing is sent to alphaXiv or changed in the doc.
      </p>
      <textarea
        className="import-text"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setRows(null);
        }}
        placeholder={'Blogs I’ve Read\n1. https://… - A great post\nPapers I’ve Read\n1. https://www.alphaxiv.org/abs/… - Title'}
      />
      <div className="row wrap">
        <button disabled={!text.trim()} onClick={() => review(parseNotesText(text))}>
          Find links
        </button>
        {fromBackend && (
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                review(await fromBackend());
              } catch (e) {
                toast((e as Error).message, 'err');
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Reading doc…' : 'Read straight from the doc (backend)'}
          </button>
        )}
      </div>
      {rows && (
        <div className="import-review">
          {!rows.length && <p className="muted">No links found.</p>}
          {rows.map((r, i) => (
            <label key={r.url} className={`import-row ${r.dup ? 'dup' : ''}`}>
              <input
                type="checkbox"
                checked={r.on && !r.dup}
                disabled={r.dup}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))}
              />
              <span className={`chip ${r.kind === 'blog' ? 'blog' : ''}`}>{r.kind === 'blog' ? 'Blog' : 'Paper'}</span>
              <span className="import-title">{r.title || r.url}</span>
              {r.dup && <span className="muted small-inline">already here</span>}
            </label>
          ))}
          {rows.length > 0 && (
            <button
              className="primary"
              disabled={!chosen.length}
              onClick={() => {
                const n = importEntries(chosen);
                toast(`Imported ${n} into Completed — click “Set date” there to record when you read each`, 'ok', undefined, 5000);
                setRows(null);
                setText('');
              }}
            >
              Import {chosen.length} into Completed
            </button>
          )}
        </div>
      )}
    </section>
  );
}
