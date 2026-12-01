import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useEffect, useMemo, useRef, useState } from 'react';
import { addDays, dayLabel, todayISO } from '../lib/dates';
import { addLinks, ensureDay, moveItems, patchDay, removeDay, rescheduleDay, rollover, toast, useData, useSync } from '../lib/store';
import type { Data, Day, Item } from '../lib/types';
import { Card, SortableCard } from './Card';
import { DatePick } from './DatePick';
import { Arrow, Close, Plus } from './icons';

const BACKLOG = 'backlog';

interface Column {
  id: string;
  day?: Day;
  items: Item[];
  done: number;
}

function buildColumns(data: Data, today: string): Column[] {
  const days = Object.values(data.days)
    .filter((d) => !d.deleted)
    .sort((a, b) => a.date.localeCompare(b.date));
  const liveDays = new Set(days.map((d) => d.id));
  const byCol: Record<string, Item[]> = { [BACKLOG]: [] };
  const doneBy: Record<string, number> = {};
  for (const it of Object.values(data.items)) {
    if (it.deleted) continue;
    const col = it.dayId && liveDays.has(it.dayId) ? it.dayId : BACKLOG;
    if (it.status === 'done') {
      doneBy[col] = (doneBy[col] ?? 0) + 1;
      continue;
    }
    (byCol[col] ??= []).push(it);
  }
  Object.values(byCol).forEach((l) => l.sort((a, b) => a.order - b.order || a.addedAt - b.addedAt));
  const cols: Column[] = [{ id: BACKLOG, items: byCol[BACKLOG], done: 0 }];
  for (const d of days) {
    const items = byCol[d.id] ?? [];
    if (d.date < today && !items.length) continue; // finished past days live in Completed
    cols.push({ id: d.id, day: d, items, done: doneBy[d.id] ?? 0 });
  }
  return cols;
}

export function Roadmap() {
  const data = useData();
  const sync = useSync();
  const connected = sync.mode !== 'local';
  const today = todayISO();
  const columns = useMemo(() => buildColumns(data, today), [data, today]);
  const baseIds = useMemo(() => Object.fromEntries(columns.map((c) => [c.id, c.items.map((i) => i.id)])), [columns]);

  const [dragIds, setDragIds] = useState<Record<string, string[]> | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const view = dragIds ?? baseIds;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const findCol = (id: string) => (id in view ? id : Object.keys(view).find((k) => view[k].includes(id)));

  const onDragStart = (e: DragStartEvent) => {
    setActiveId(String(e.active.id));
    setDragIds(baseIds);
  };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    const from = findCol(String(active.id));
    const to = findCol(String(over.id));
    if (!from || !to || from === to) return;
    setDragIds((prev) => {
      const p = prev ?? baseIds;
      const toIds = p[to].filter((x) => x !== active.id);
      const overIdx = toIds.indexOf(String(over.id));
      const translated = active.rect.current.translated;
      const below = translated && overIdx >= 0 && translated.top > over.rect.top + over.rect.height / 2;
      const at = overIdx >= 0 ? overIdx + (below ? 1 : 0) : toIds.length;
      toIds.splice(at, 0, String(active.id));
      return { ...p, [from]: p[from].filter((x) => x !== active.id), [to]: toIds };
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const id = String(active.id);
    const cur = dragIds ?? baseIds;
    const col = findCol(id);
    if (over && col) {
      let list = cur[col];
      const overCol = findCol(String(over.id));
      if (overCol === col && over.id !== active.id && list.includes(String(over.id))) {
        list = arrayMove(list, list.indexOf(id), list.indexOf(String(over.id)));
      }
      const dayId = col === BACKLOG ? null : col;
      if (dayId) ensureDay(dayId.slice(2));
      moveItems(list.map((x, i) => ({ id: x, dayId, order: i })));
    }
    setActiveId(null);
    setDragIds(null);
  };

  // "Part 2/3" labels for papers split across days.
  const partLabels = useMemo(() => {
    const groups: Record<string, Item[]> = {};
    for (const it of Object.values(data.items)) {
      if (it.deleted) continue;
      const root = it.groupId ?? it.id;
      if (it.groupId || Object.values(data.items).some((x) => x.groupId === it.id && !x.deleted)) (groups[root] ??= []).push(it);
    }
    const out: Record<string, string> = {};
    for (const g of Object.values(groups)) {
      g.sort((a, b) => (a.groupId ? a.part ?? 0 : 0) - (b.groupId ? b.part ?? 0 : 0));
      g.forEach((it, i) => (out[it.id] = `Part ${i + 1}/${g.length}`));
    }
    return out;
  }, [data.items]);

  const scroller = useRef<HTMLDivElement>(null);
  // Make sure "Today" is on screen on first paint.
  useEffect(() => {
    const sc = scroller.current;
    const el = sc?.querySelector<HTMLElement>('[data-today="true"]');
    if (sc && el) {
      const right = el.offsetLeft + el.offsetWidth + 40;
      if (right > sc.clientWidth) sc.scrollLeft = right - sc.clientWidth;
    }
  }, []);

  // Vertical wheel → horizontal scroll when hovering the canvas background.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const target = e.target as HTMLElement;
      const list = target.closest('.col-list') as HTMLElement | null;
      if (list && list.scrollHeight > list.clientHeight) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const lastDate = columns.filter((c) => c.day).at(-1)?.day?.date ?? today;
  const nextDate = lastDate < today ? today : addDays(lastDate, 1);
  const activeItem = activeId ? data.items[activeId] : null;

  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => (setActiveId(null), setDragIds(null))}>
      <div className="canvas" ref={scroller}>
        <div className="flow">
          {columns.map((c, i) => {
            const items = view[c.id].map((id) => data.items[id]).filter(Boolean);
            return (
              <div className={c.id === BACKLOG ? 'flow-step pinned' : 'flow-step'} key={c.id}>
                {i > 0 && <FlowArrow dashed={i === 1} />}
                <DayColumn col={c} items={items} today={today} connected={connected} flags={data.flags} partLabels={partLabels} />
              </div>
            );
          })}
          <div className="flow-step">
            <FlowArrow dashed />
            <div className="add-day-wrap">
              <button className="add-day" onClick={() => ensureDay(nextDate)}>
                <Plus width={20} height={20} />
                <span>Plan {dayLabel(nextDate).title === 'Today' || dayLabel(nextDate).title === 'Tomorrow' ? dayLabel(nextDate).title.toLowerCase() : dayLabel(nextDate).title}</span>
                <small>{dayLabel(nextDate).sub}</small>
              </button>
              <DatePick
                className="pick-day"
                value={nextDate}
                title="Plan any date"
                onChange={(d) => {
                  ensureDay(d);
                  if (d < today) toast('Past days only show up while they still have unfinished cards', 'info');
                }}
              >
                or pick a date…
              </DatePick>
            </div>
          </div>
        </div>
      </div>
      <DragOverlay dropAnimation={{ duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' }}>
        {activeItem ? <Card item={activeItem} partLabel={partLabels[activeItem.id]} flags={data.flags[activeItem.id]} connected={connected} overlay /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function FlowArrow({ dashed }: { dashed?: boolean }) {
  return (
    <div className="flow-arrow" aria-hidden>
      <svg width="44" height="24" viewBox="0 0 44 24">
        <path className={dashed ? 'flow-line dashed' : 'flow-line'} d="M2 12 H36" />
        <path className="flow-head" d="M32 6 L39 12 L32 18" />
      </svg>
    </div>
  );
}

function DayColumn({ col, items, today, connected, flags, partLabels }: { col: Column; items: Item[]; today: string; connected: boolean; flags: Data['flags']; partLabels: Record<string, string> }) {
  const { setNodeRef, isOver } = useDroppable({ id: col.id });
  const [nativeOver, setNativeOver] = useState(false);
  const [adding, setAdding] = useState(false);
  const day = col.day;
  const isToday = day?.date === today;
  const overdue = !!day && day.date < today;
  const label = day ? dayLabel(day.date) : null;
  const total = items.length + col.done;
  const pct = total ? Math.round((col.done / total) * 100) : 0;
  const dayId = day ? day.id : null;

  return (
    <section
      className={['col', !day && 'backlog', isToday && 'today', overdue && 'overdue', (isOver || nativeOver) && 'over'].filter(Boolean).join(' ')}
      data-today={isToday}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('text/uri-list') || e.dataTransfer.types.includes('text/plain')) {
          e.preventDefault();
          setNativeOver(true);
        }
      }}
      onDragLeave={() => setNativeOver(false)}
      onDrop={(e) => {
        const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
        setNativeOver(false);
        if (text) {
          e.preventDefault();
          addLinks(text, dayId);
        }
      }}
    >
      <header className="col-head">
        <div className="col-title-row">
          {day ? (
            <>
              <h3>{label!.title}</h3>
              <DatePick className="col-date" value={day.date} onChange={(d) => rescheduleDay(day.id, d)} title="Change this day’s date (moves its cards)">
                {label!.sub}
              </DatePick>
            </>
          ) : (
            <>
              <h3>Unsorted pile</h3>
              <span className="col-date">sort later</span>
            </>
          )}
          <span className="col-count">{items.length}</span>
          {day && !isToday && (
            <button className="icon-btn col-x" title="Remove this day (cards go back to the unsorted pile)" onClick={() => removeDay(day.id)}>
              <Close width={14} height={14} />
            </button>
          )}
        </div>
        {day && (
          <input
            className="goal"
            placeholder={isToday ? 'Today’s goal…' : 'Set a goal for this day…'}
            defaultValue={day.goal}
            key={day.goal}
            onBlur={(e) => e.target.value !== day.goal && patchDay(day.id, { goal: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        )}
        {day && total > 0 && (
          <div className="progress" title={`${col.done} of ${total} finished`}>
            <div className="bar">
              <span style={{ width: `${pct}%` }} />
            </div>
            <span className="progress-label">
              {col.done}/{total}
            </span>
          </div>
        )}
        {overdue && (
          <button className="rollover" onClick={() => rollover(day!.id)}>
            <Arrow width={14} height={14} /> Roll over to today
          </button>
        )}
      </header>

      <SortableContext id={col.id} items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <div className="col-list" ref={setNodeRef}>
          {items.map((it) => (
            <SortableCard key={it.id} item={it} partLabel={partLabels[it.id]} flags={flags[it.id]} connected={connected} />
          ))}
          {!items.length && (
            <div className="empty">{day ? 'Drag cards here or drop a link' : 'Throw anything in here — paste links, sort them onto days whenever'}</div>
          )}
        </div>
      </SortableContext>

      {adding ? (
        <input
          className="col-add-input"
          autoFocus
          placeholder="Paste a link and press Enter"
          onKeyDown={(e) => {
            const v = (e.target as HTMLInputElement).value;
            if (e.key === 'Enter' && v.trim()) {
              addLinks(v, dayId);
              (e.target as HTMLInputElement).value = '';
            }
            if (e.key === 'Escape') setAdding(false);
          }}
          onBlur={() => setAdding(false)}
        />
      ) : (
        <button className="col-add" onClick={() => setAdding(true)}>
          <Plus width={14} height={14} /> Add link
        </button>
      )}
    </section>
  );
}
