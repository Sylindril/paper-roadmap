import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { addDays, dayIdOf, todayISO } from '../lib/dates';
import { faviconOf, hostOf, readUrl } from '../lib/links';
import { addPart, deleteItem, mergeParts, moveTo, patchItem, refreshPreview, retryEffect, setStatus, splitItem, toast, useFlash } from '../lib/store';
import type { Flags, Item } from '../lib/types';
import { DatePick } from './DatePick';
import { Arrow, Calendar, Check, External, Merge, More, Pencil, Plus, Refresh, Split, Trash } from './icons';

interface CardProps {
  item: Item;
  /** "Part 2/3" when this paper is split across days */
  partLabel?: string;
  flags?: Flags;
  connected: boolean;
  overlay?: boolean;
  ghost?: boolean;
}

export const Card = memo(function Card({ item, partLabel, flags, connected, overlay, ghost }: CardProps) {
  const [completing, setCompleting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const flashId = useFlash();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (flashId === item.id) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }, [flashId, item.id]);

  const open = () => {
    if (editing) return;
    window.open(readUrl(item), '_blank', 'noopener');
    if (item.status === 'queued') setStatus(item.id, 'reading');
  };

  const complete = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (completing) return;
    setCompleting(true);
    setTimeout(() => {
      setStatus(item.id, 'done');
      toast(partLabel ? `Finished ${partLabel.toLowerCase()} of “${item.title}”` : `Finished “${item.title}” 🎉`, 'ok', { label: 'Undo', run: () => setStatus(item.id, 'reading') });
    }, 520);
  };

  const site = item.kind === 'paper' && item.arxivId ? `arXiv ${item.arxivId}` : item.site || hostOf(item.url);
  const sub = item.authors || item.summary;

  return (
    <div
      ref={ref}
      className={[
        'card',
        `kind-${item.kind}`,
        `st-${item.status}`,
        completing && 'completing',
        flashId === item.id && 'flash',
        overlay && 'overlay',
        ghost && 'ghost',
        !item.previewed && 'loading',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={open}
      title={item.summary || item.title}
    >
      <button
        className="check"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={complete}
        aria-label="Mark as finished"
        title="Mark as finished"
      >
        <Check width={13} height={13} strokeWidth={3} />
      </button>

      <div className="card-body">
        <div className="card-top">
          <span className="chip">{item.kind === 'paper' ? 'Paper' : 'Blog'}</span>
          {item.kind === 'blog' && <img className="favicon" src={faviconOf(item.url)} alt="" loading="lazy" />}
          <span className="site">{site}</span>
          {item.status === 'reading' && <span className="reading-pill">Reading</span>}
        </div>
        {editing ? (
          <input
            className="title-edit"
            autoFocus
            defaultValue={item.title}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation(); // keep Enter/Space from starting a keyboard drag
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setEditing(false);
            }}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== item.title) patchItem(item.id, { title: v, titleEdited: true });
              setEditing(false);
            }}
          />
        ) : (
          <div className="card-title">{item.title}</div>
        )}
        {sub && !partLabel && <div className="card-sub">{sub}</div>}
        {partLabel && (
          <div className="part-row">
            <span className="part-badge">{partLabel}</span>
            <input
              className="part-note"
              placeholder="what this part covers…"
              defaultValue={item.partNote ?? ''}
              key={item.partNote ?? ''}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation(); // keep Enter/Space from starting a keyboard drag
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              onBlur={(e) => e.target.value !== (item.partNote ?? '') && patchItem(item.id, { partNote: e.target.value })}
            />
          </div>
        )}
        {connected && <SyncBadges item={item} flags={flags} />}
      </div>

      {item.image && <img className="thumb" src={item.image} alt="" loading="lazy" onError={(e) => (e.currentTarget.style.display = 'none')} />}

      <button
        className="more"
        aria-label="More actions"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          setMenu((m) => (m ? null : { x: Math.max(8, r.right - 228), y: r.bottom + 6 }));
        }}
      >
        <More />
      </button>
      {menu && createPortal(<CardMenu item={item} split={!!partLabel} pos={menu} onClose={() => setMenu(null)} onRename={() => setEditing(true)} />, document.body)}
    </div>
  );
});

function SyncBadges({ item, flags }: { item: Item; flags?: Flags }) {
  const ax = flags?.alphaxiv;
  const doc = flags?.doc;
  const axTone = !item.arxivId || ax === 'off' ? null : ax === 'error' ? 'err' : ax ? 'ok' : 'wait';
  const docTone = item.status === 'queued' || doc === 'off' ? null : doc === 'error' ? 'err' : doc ? 'ok' : 'wait';
  if (!axTone && !docTone) return null;
  const axText: Record<string, string> = { want: 'Want to read', reading: 'Reading', completed: 'Completed' };
  return (
    <div className="badges">
      {axTone && (
        <span className={`badge ${axTone}`} title={ax === 'error' ? `alphaXiv: ${flags?.alphaxivError}` : `alphaXiv: ${ax ? axText[ax] || ax : 'syncing…'}`}>
          αX{ax && ax !== 'error' ? ` · ${axText[ax] || ax}` : ''}
        </span>
      )}
      {docTone && (
        <span className={`badge ${docTone}`} title={doc === 'error' ? `Doc: ${flags?.docError}` : `Notes doc: ${doc || 'syncing…'}`}>
          Notes{doc === 'checked' ? ' ✓' : ''}
        </span>
      )}
    </div>
  );
}

function CardMenu({ item, split, pos, onClose, onRename }: { item: Item; split: boolean; pos: { x: number; y: number }; onClose: () => void; onRename: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    setTimeout(() => document.addEventListener('mousedown', h));
    document.addEventListener('keydown', k);
    window.addEventListener('wheel', onClose, { passive: true });
    return () => {
      window.removeEventListener('wheel', onClose);
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [onClose]);
  const t = todayISO();
  const act = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
    onClose();
  };
  return (
    <div className="menu" ref={ref} style={{ left: pos.x, top: Math.min(pos.y, window.innerHeight - 380) }} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <button onClick={act(() => window.open(item.url, '_blank', 'noopener'))}>
        <External /> Open original link
      </button>
      {item.arxivId && (
        <button onClick={act(() => window.open(`https://arxiv.org/pdf/${item.arxivId}`, '_blank', 'noopener'))}>
          <External /> Open PDF on arXiv
        </button>
      )}
      <button onClick={act(onRename)}>
        <Pencil /> Rename
      </button>
      <div className="menu-sep" />
      {item.dayId !== dayIdOf(t) && (
        <button onClick={act(() => moveTo(item.id, dayIdOf(t)))}>
          <Arrow /> Move to Today
        </button>
      )}
      {item.dayId !== dayIdOf(addDays(t, 1)) && (
        <button onClick={act(() => moveTo(item.id, dayIdOf(addDays(t, 1))))}>
          <Arrow /> Move to Tomorrow
        </button>
      )}
      <DatePick
        className="menu-date"
        value={item.dayId ? item.dayId.slice(2) : t}
        title="Schedule for a specific date"
        onChange={(d) => {
          moveTo(item.id, dayIdOf(d));
          onClose();
        }}
      >
        <Calendar /> Schedule for a date…
      </DatePick>
      {item.dayId !== null && (
        <button onClick={act(() => moveTo(item.id, null))}>
          <Arrow /> Back to unsorted pile
        </button>
      )}
      <div className="menu-sep" />
      {split ? (
        <>
          <button onClick={act(() => addPart(item.id))}>
            <Plus /> Add another part
          </button>
          <button onClick={act(() => mergeParts(item.id))}>
            <Merge /> Merge parts back into one card
          </button>
        </>
      ) : (
        <div className="menu-split">
          <Split /> Split across
          {[2, 3, 4, 5].map((n) => (
            <button key={n} onClick={act(() => splitItem(item.id, n))} title={`Split into ${n} parts on ${n} consecutive days`}>
              {n}
            </button>
          ))}
          days
        </div>
      )}
      <div className="menu-sep" />
      {item.status === 'queued' ? (
        <button onClick={act(() => setStatus(item.id, 'reading'))}>Mark as reading</button>
      ) : (
        <button onClick={act(() => setStatus(item.id, 'queued'))}>Mark as not started</button>
      )}
      <button onClick={act(() => refreshPreview(item.id))}>
        <Refresh /> Refresh preview
      </button>
      <button onClick={act(() => retryEffect(item.id))}>
        <Refresh /> Re-sync alphaXiv / notes
      </button>
      <div className="menu-sep" />
      <button className="danger" onClick={act(() => deleteItem(item.id))}>
        <Trash /> {split && !item.groupId ? 'Remove (all parts)' : split ? 'Remove this part' : 'Remove from roadmap'}
      </button>
    </div>
  );
}

export function SortableCard(props: CardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.item.id });
  return (
    <div
      ref={setNodeRef}
      className="sortable"
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
    >
      <Card {...props} ghost={isDragging} />
    </div>
  );
}
