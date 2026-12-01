import { useMemo, useState } from 'react';
import { iso, relDay, todayISO, addDays } from '../lib/dates';
import { DatePick } from './DatePick';
import { faviconOf, hostOf, readUrl } from '../lib/links';
import { finishedItems, setDoneDate, setStatus, useData, useSync } from '../lib/store';
import type { Item } from '../lib/types';
import { Check, Doc, Search, Undo } from './icons';

type Filter = 'all' | 'paper' | 'blog';

export function Completed() {
  const data = useData();
  const sync = useSync();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');

  const done = useMemo(
    () =>
      finishedItems(data.items).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)),
    [data.items],
  );

  const stats = useMemo(() => {
    const t = todayISO();
    const weekAgo = Date.now() - 7 * 864e5;
    const days = new Set(done.filter((i) => !i.imported && i.doneAt).map((i) => iso(new Date(i.doneAt!))));
    let streak = 0;
    let cur = days.has(t) ? t : addDays(t, -1);
    while (days.has(cur)) {
      streak++;
      cur = addDays(cur, -1);
    }
    return {
      total: done.length,
      papers: done.filter((i) => i.kind === 'paper').length,
      blogs: done.filter((i) => i.kind === 'blog').length,
      week: done.filter((i) => !i.imported && (i.doneAt ?? 0) > weekAgo).length,
      streak,
    };
  }, [done]);

  const shown = done.filter(
    (i) =>
      (filter === 'all' || i.kind === filter) &&
      (!q || `${i.title} ${i.authors ?? ''} ${i.site ?? ''} ${i.url}`.toLowerCase().includes(q.toLowerCase())),
  );

  const groups = useMemo(() => {
    const g: { label: string; items: Item[] }[] = [];
    for (const it of shown) {
      const label = it.imported ? 'From your notes — set the date you read it' : relDay(it.doneAt ?? it.updatedAt);
      const last = g.at(-1);
      if (last?.label === label) last.items.push(it);
      else g.push({ label, items: [it] });
    }
    return g;
  }, [shown]);

  return (
    <div className="completed">
      <div className="stats">
        <Stat n={stats.total} label="read in total" />
        <Stat n={stats.week} label="this week" />
        <Stat n={stats.streak} label={`day streak${stats.streak ? ' 🔥' : ''}`} />
        <Stat n={stats.papers} label="papers" tone="paper" />
        <Stat n={stats.blogs} label="blogs" tone="blog" />
      </div>

      <div className="completed-tools">
        <div className="search">
          <Search width={15} height={15} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search what you’ve read…" />
        </div>
        <div className="seg">
          {(['all', 'paper', 'blog'] as Filter[]).map((f) => (
            <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All' : f === 'paper' ? 'Papers' : 'Blogs'}
            </button>
          ))}
        </div>
      </div>

      {!done.length && (
        <div className="completed-empty">
          <div className="big-check">
            <Check width={28} height={28} strokeWidth={2.5} />
          </div>
          <p>Nothing finished yet. Tick a card on the roadmap and it lands here.</p>
        </div>
      )}

      {groups.map((g) => (
        <section key={g.label} className="done-group">
          <h4>{g.label}</h4>
          <div className="done-list">
            {g.items.map((it) => (
              <div key={it.id} className={`done-row kind-${it.kind}`} onClick={() => window.open(readUrl(it), '_blank', 'noopener')} title={it.summary || it.url}>
                <span className="done-check">
                  <Check width={12} height={12} strokeWidth={3} />
                </span>
                <span className="chip">{it.kind === 'paper' ? 'Paper' : 'Blog'}</span>
                {it.kind === 'blog' && <img className="favicon" src={faviconOf(it.url)} alt="" loading="lazy" />}
                <span className="done-title">{it.title}</span>
                <span className="done-meta">{it.authors || it.site || hostOf(it.url)}</span>
                <DatePick
                  className={`done-date ${it.imported ? 'unset' : ''}`}
                  value={iso(new Date(it.doneAt ?? Date.now()))}
                  onChange={(d) => setDoneDate(it.id, d)}
                  title="Change the date you finished this"
                >
                  {it.imported ? 'Set date' : new Date(it.doneAt ?? Date.now()).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </DatePick>
                {sync.docUrl && (
                  <span
                    className="row-btn"
                    title="Open your notes"
                    onClick={(e) => {
                      e.stopPropagation();
                      window.open(sync.docUrl, '_blank', 'noopener');
                    }}
                  >
                    <Doc width={14} height={14} />
                  </span>
                )}
                <span
                  className="row-btn"
                  title="Not done after all — move back to today as Reading"
                  onClick={(e) => {
                    e.stopPropagation();
                    setStatus(it.id, 'reading');
                  }}
                >
                  <Undo width={14} height={14} />
                </span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function Stat({ n, label, tone }: { n: number; label: string; tone?: string }) {
  return (
    <div className={`stat ${tone ?? ''}`}>
      <b>{n}</b>
      <span>{label}</span>
    </div>
  );
}
