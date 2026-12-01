import { useEffect, useMemo, useRef, useState } from 'react';
import { AddBar, type Dest } from './components/AddBar';
import { Completed } from './components/Completed';
import { Check, Doc, External, Gear } from './components/icons';
import { Roadmap } from './components/Roadmap';
import { Settings } from './components/Settings';
import { readConnectHash, readHashPayload, setConn } from './lib/api';
import { addDays, dayIdOf, todayISO } from './lib/dates';
import { readUrl } from './lib/links';
import { addLinks, connectionChanged, finishedItems, dismissToast, importEntries, setDocUrl, setStatus, syncNow, toast, useData, useSync, useToasts, type ImportEntry } from './lib/store';

type Tab = 'roadmap' | 'completed';

export default function App() {
  const [tab, setTab] = useState<Tab>(() => (location.hash === '#completed' ? 'completed' : 'roadmap'));
  const [settings, setSettings] = useState(false);
  // Where new links go; remembered per browser. Default: the unsorted pile.
  const [dest, setDestState] = useState<Dest>(() => {
    try {
      const v = localStorage.getItem('paper-roadmap:dest');
      if (v === 'today') return dayIdOf(todayISO());
      if (v === 'tomorrow') return dayIdOf(addDays(todayISO(), 1));
      return null;
    } catch {
      return null;
    }
  });
  const setDest = (d: Dest) => {
    setDestState(d);
    try {
      const t = todayISO();
      localStorage.setItem('paper-roadmap:dest', d === dayIdOf(t) ? 'today' : d === dayIdOf(addDays(t, 1)) ? 'tomorrow' : 'pile');
    } catch {
      /* ignore */
    }
  };
  const input = useRef<HTMLInputElement>(null);
  const data = useData();
  const sync = useSync();
  const update = useUpdateCheck();

  // One-click connect from another machine: …/#connect=…
  useEffect(() => {
    const c = readConnectHash();
    if (c) {
      setConn(c);
      connectionChanged();
      toast('Connected to your backend', 'ok');
    }
    // One-click import: …/#import=<base64 {entries, docUrl}>
    const imp = readHashPayload<{ entries?: ImportEntry[]; docUrl?: string }>('import');
    if (imp) {
      if (imp.docUrl && imp.docUrl.startsWith('https://docs.google.com/')) setDocUrl(imp.docUrl);
      const n = importEntries(imp.entries ?? []);
      toast(n ? `Imported ${n} finished read${n === 1 ? '' : 's'} into Completed` : 'Everything in that import is already here', 'ok', undefined, 5000);
      if (n) setTab('completed');
    }
  }, []);

  // Paste a link anywhere → it lands in the selected pile. "/" focuses the bar.
  useEffect(() => {
    const isField = (t: EventTarget | null) => t instanceof HTMLElement && (t.closest('input, textarea, select, [contenteditable]') !== null);
    const onPaste = (e: ClipboardEvent) => {
      if (isField(e.target)) return;
      const text = e.clipboardData?.getData('text') ?? '';
      if (/https?:\/\/|^\s*\d{4}\.\d{4,5}/.test(text)) {
        e.preventDefault();
        const n = addLinks(text, dest);
        if (n) toast(`Added ${n} link${n > 1 ? 's' : ''}`, 'ok', undefined, 1800);
        setTab('roadmap');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (isField(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') {
        e.preventDefault();
        input.current?.focus();
      } else if (e.key === '1') setTab('roadmap');
      else if (e.key === '2') setTab('completed');
    };
    document.addEventListener('paste', onPaste);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('keydown', onKey);
    };
  }, [dest]);

  const reading = useMemo(
    () => {
      const seen = new Set<string>();
      return Object.values(data.items)
        .filter((i) => !i.deleted && i.status === 'reading')
        .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
        .filter((i) => {
          const k = i.groupId ?? i.id;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
    },
    [data.items],
  );
  const doneCount = useMemo(() => finishedItems(data.items).length, [data.items]);

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <img src="./icon.svg" alt="" width={26} height={26} />
          <span>Paper Roadmap</span>
        </div>
        <nav className="tabs">
          <button className={tab === 'roadmap' ? 'on' : ''} onClick={() => setTab('roadmap')}>
            Roadmap
          </button>
          <button className={tab === 'completed' ? 'on' : ''} onClick={() => setTab('completed')}>
            Completed <span className="tab-count">{doneCount}</span>
          </button>
        </nav>
        <div className="top-right">
          {update && (
            <button className="pill update" onClick={() => location.reload()}>
              New version — reload
            </button>
          )}
          <SyncPill onClick={() => (sync.mode === 'local' ? setSettings(true) : void syncNow())} />
          {sync.docUrl && (
            <a className="pill" href={sync.docUrl} target="_blank" rel="noopener" title="Your reading notes">
              <Doc width={14} height={14} /> Notes
            </a>
          )}
          <a className="pill" href="https://www.alphaxiv.org" target="_blank" rel="noopener" title="alphaXiv">
            αX <External width={12} height={12} />
          </a>
          <button className="icon-btn" onClick={() => setSettings(true)} aria-label="Settings" title="Settings">
            <Gear />
          </button>
        </div>
      </header>

      <AddBar ref={input} dest={dest} setDest={setDest} />

      {reading.length > 0 && tab === 'roadmap' && (
        <div className="now-reading">
          <span className="now-label">
            <i className="pulse" /> Now reading
          </span>
          {reading.map((r) => (
            <span key={r.id} className={`now-chip kind-${r.kind}`}>
              <a href={readUrl(r)} target="_blank" rel="noopener">
                {r.title}
              </a>
              <button title="Finished" onClick={() => (setStatus(r.id, 'done'), toast(`Finished “${r.title}” 🎉`, 'ok', { label: 'Undo', run: () => setStatus(r.id, 'reading') }))}>
                <Check width={12} height={12} strokeWidth={3} />
              </button>
            </span>
          ))}
        </div>
      )}

      <main key={tab} className="view">
        {tab === 'roadmap' ? <Roadmap /> : <Completed />}
      </main>

      <Toasts />
      {settings && <Settings onClose={() => setSettings(false)} />}
    </div>
  );
}

function SyncPill({ onClick }: { onClick: () => void }) {
  const s = useSync();
  const label =
    s.mode === 'local' ? 'Local only' : s.mode === 'syncing' ? 'Syncing…' : s.mode === 'error' ? 'Sync error' : s.pending ? `Updating ${s.pending}…` : 'Synced';
  return (
    <button className={`pill sync ${s.mode} ${s.pending ? 'pending' : ''}`} onClick={onClick} title={s.error || (s.lastSync ? `Last sync ${new Date(s.lastSync).toLocaleTimeString()}` : '')}>
      <i className="dot" />
      {label}
    </button>
  );
}

function Toasts() {
  const toasts = useToasts();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone ?? 'info'}`}>
          <span>{t.text}</span>
          {t.action && (
            <button
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** Notices when GitHub Pages has a newer build than the one in this tab. */
function useUpdateCheck() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (__BUILD_ID__.startsWith('dev')) return;
    const check = async () => {
      try {
        const r = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
        const j = await r.json();
        if (j.build && j.build !== __BUILD_ID__) setAvailable(true);
      } catch {
        /* offline */
      }
    };
    const id = setInterval(check, 5 * 60_000);
    window.addEventListener('focus', check);
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', check);
    };
  }, []);
  return available;
}
