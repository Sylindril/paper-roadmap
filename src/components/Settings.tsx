import { useEffect, useState } from 'react';
import backendScript from '../../backend/Code.gs?raw';
import { call, connectLink, getConn, setConn } from '../lib/api';
import { connectionChanged, getData, importEntries, syncNow, toast, useSync } from '../lib/store';
import { Close } from './icons';

export const EXPECTED_BACKEND = Number(/BACKEND_VERSION = (\d+)/.exec(backendScript)?.[1] ?? 1);

interface PingResult {
  doc?: { url: string };
  alphaxiv?: boolean;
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
      if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(c.url)) throw new Error('That doesn’t look like an Apps Script web-app URL (https://script.google.com/macros/s/…/exec).');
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
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://script.google.com/macros/s/…/exec" spellCheck={false} />
          </label>
          <label>
            Token
            <input value={token} onChange={(e) => setToken(e.target.value)} placeholder="from the setup() log" spellCheck={false} type="password" />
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
              {ping && <li className={ping.alphaxiv ? 'ok' : 'warn'}>{ping.alphaxiv ? 'alphaXiv API key set' : 'alphaXiv key missing — set ALPHAXIV_API_KEY and re-run setup()'}</li>}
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
          <h3>Data</h3>
          <div className="row wrap">
            <button
              disabled={!conn || !!busy}
              onClick={() =>
                run('import', async () => {
                  const r = await call<{ entries: { url: string; title: string; kind: 'paper' | 'blog' | null }[] }>('importDoc');
                  const n = importEntries(r.entries);
                  toast(n ? `Imported ${n} already-read entr${n === 1 ? 'y' : 'ies'} into Completed` : 'Everything in your doc is already here', 'ok');
                })
              }
            >
              {busy === 'import' ? 'Importing…' : 'Import already-read entries from doc'}
            </button>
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
