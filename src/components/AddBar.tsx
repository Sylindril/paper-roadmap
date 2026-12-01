import { forwardRef, useMemo, useState } from 'react';
import { addDays, dayIdOf, dayLabel, todayISO } from '../lib/dates';
import { extractUrls } from '../lib/links';
import { addLinks, useData } from '../lib/store';
import { Link, Plus } from './icons';

export type Dest = string | null; // dayId or null (Backlog)

interface Props {
  dest: Dest;
  setDest: (d: Dest) => void;
}

export const AddBar = forwardRef<HTMLInputElement, Props>(function AddBar({ dest, setDest }, ref) {
  const [value, setValue] = useState('');
  const data = useData();
  const t = todayISO();

  const options = useMemo(() => {
    const opts: { id: Dest; label: string }[] = [
      { id: null, label: 'Unsorted pile' },
      { id: dayIdOf(t), label: 'Today' },
      { id: dayIdOf(addDays(t, 1)), label: 'Tomorrow' },
    ];
    Object.values(data.days)
      .filter((d) => !d.deleted && d.date > addDays(t, 1))
      .sort((a, b) => a.date.localeCompare(b.date))
      .forEach((d) => {
        const l = dayLabel(d.date);
        opts.push({ id: d.id, label: `${l.title} · ${l.sub}` });
      });
    return opts;
  }, [data.days, t]);

  const count = value.trim() ? extractUrls(value).length : 0;

  const submit = () => {
    if (!value.trim()) return;
    if (addLinks(value, dest) > 0) setValue('');
  };

  return (
    <div className="addbar">
      <div className={`addbar-field ${value ? 'has' : ''}`}>
        <Link className="addbar-icon" width={18} height={18} />
        <input
          ref={ref}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          placeholder="Paste a paper or blog link — arXiv, alphaXiv, Hugging Face, any blog…"
          spellCheck={false}
        />
        <kbd className="hint">/</kbd>
      </div>
      <div className="dest" role="radiogroup" aria-label="Add to">
        {options.slice(0, 3).map((o) => (
          <button key={String(o.id)} role="radio" aria-checked={dest === o.id} className={dest === o.id ? 'on' : ''} onClick={() => setDest(o.id)}>
            {o.label}
          </button>
        ))}
        {options.length > 3 && (
          <select
            value={options.slice(3).some((o) => o.id === dest) ? String(dest) : ''}
            onChange={(e) => setDest(e.target.value || null)}
            className={options.slice(3).some((o) => o.id === dest) ? 'on' : ''}
          >
            <option value="">Later…</option>
            {options.slice(3).map((o) => (
              <option key={String(o.id)} value={String(o.id)}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </div>
      <button className="primary" onClick={submit} disabled={!count}>
        <Plus width={16} height={16} />
        Add{count > 1 ? ` ${count}` : ''}
      </button>
    </div>
  );
});
