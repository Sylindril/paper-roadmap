import { useSyncExternalStore } from 'react';
import { call, fetchPreview, getConn } from './api';
import { dayIdOf, todayISO } from './dates';
import { arxivIdOf, detectKind, extractUrls, fallbackTitle, linkKey } from './links';
import type { Data, Day, Effect, Flags, Item, Status } from './types';

/* ───────────── tiny observable helper ───────────── */

function observable<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      subs.forEach((s) => s());
    },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

const LS_DATA = 'paper-roadmap:data:v1';
const LS_DIRTY = 'paper-roadmap:dirty:v1';
const LS_FX = 'paper-roadmap:effects:v1';
const LS_META = 'paper-roadmap:meta:v1';

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* quota / private mode */
  }
}

const uid = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/* ───────────── state ───────────── */

const empty: Data = { items: {}, days: {}, flags: {} };
const dataStore = observable<Data>({ ...empty, ...load<Data>(LS_DATA, empty) });
let dirty: Record<string, 'item' | 'day'> = load(LS_DIRTY, {});

export interface SyncState {
  mode: 'local' | 'idle' | 'syncing' | 'error';
  lastSync?: number;
  error?: string;
  pending: number;
  docUrl?: string;
  backendVersion?: number;
}
const meta = load<{ docUrl?: string; backendVersion?: number }>(LS_META, {});
const syncStore = observable<SyncState>({ mode: getConn() ? 'idle' : 'local', pending: 0, ...meta });

export interface Toast {
  id: string;
  text: string;
  tone?: 'ok' | 'err' | 'info';
  action?: { label: string; run: () => void };
}
const toastStore = observable<Toast[]>([]);
const flashStore = observable<string | null>(null);

export const useData = () => useSyncExternalStore(dataStore.subscribe, dataStore.get);
export const useSync = () => useSyncExternalStore(syncStore.subscribe, syncStore.get);
export const useToasts = () => useSyncExternalStore(toastStore.subscribe, toastStore.get);
export const useFlash = () => useSyncExternalStore(flashStore.subscribe, flashStore.get);
export const getData = () => dataStore.get();

function commit(next: Data) {
  dataStore.set(next);
  save(LS_DATA, next);
  save(LS_DIRTY, dirty);
  scheduleSync();
}

function setSync(patch: Partial<SyncState>) {
  const next = { ...syncStore.get(), ...patch };
  syncStore.set(next);
  save(LS_META, { docUrl: next.docUrl, backendVersion: next.backendVersion });
}

export function toast(text: string, tone: Toast['tone'] = 'info', action?: Toast['action'], ms = 3800) {
  const t: Toast = { id: uid('t'), text, tone, action };
  toastStore.set([...toastStore.get().slice(-3), t]);
  setTimeout(() => dismissToast(t.id), ms);
}
export function dismissToast(id: string) {
  toastStore.set(toastStore.get().filter((t) => t.id !== id));
}
export function flash(id: string) {
  flashStore.set(id);
  setTimeout(() => flashStore.get() === id && flashStore.set(null), 1600);
}

/* ───────────── entity writes ───────────── */

function putItems(items: Item[]) {
  const d = dataStore.get();
  const map = { ...d.items };
  for (const it of items) {
    map[it.id] = it;
    dirty[it.id] = 'item';
  }
  commit({ ...d, items: map });
}

function putDays(days: Day[]) {
  const d = dataStore.get();
  const map = { ...d.days };
  for (const day of days) {
    map[day.id] = day;
    dirty[day.id] = 'day';
  }
  commit({ ...d, days: map });
}

export function patchItem(id: string, patch: Partial<Item>) {
  const cur = dataStore.get().items[id];
  if (!cur) return;
  putItems([{ ...cur, ...patch, updatedAt: Date.now() }]);
}

export function ensureDay(date: string): string {
  const id = dayIdOf(date);
  const cur = dataStore.get().days[id];
  if (!cur || cur.deleted) putDays([{ id, date, goal: cur?.goal ?? '', updatedAt: Date.now() }]);
  return id;
}

export function patchDay(id: string, patch: Partial<Day>) {
  const cur = dataStore.get().days[id];
  if (!cur) return;
  putDays([{ ...cur, ...patch, updatedAt: Date.now() }]);
}

export function removeDay(id: string) {
  const d = dataStore.get();
  const moved = Object.values(d.items)
    .filter((i) => i.dayId === id && !i.deleted && i.status !== 'done')
    .map((i) => ({ ...i, dayId: null, order: nextOrder(null) + i.order, updatedAt: Date.now() }));
  if (moved.length) putItems(moved);
  patchDay(id, { deleted: true });
}

function nextOrder(dayId: string | null): number {
  const list = Object.values(dataStore.get().items).filter((i) => !i.deleted && i.dayId === dayId);
  return list.length ? Math.max(...list.map((i) => i.order)) + 1 : 0;
}

export function findByUrl(url: string): Item | undefined {
  const k = linkKey(url);
  return Object.values(dataStore.get().items).find((i) => !i.deleted && linkKey(i.url) === k);
}

/** Add every link found in `text` to a day (or the Backlog when dayId is null). */
export function addLinks(text: string, dayId: string | null): number {
  const urls = extractUrls(text);
  if (!urls.length) {
    toast('No link found in that text', 'err');
    return 0;
  }
  const now = Date.now();
  const fresh: Item[] = [];
  let order = nextOrder(dayId);
  for (const url of urls) {
    const dup = findByUrl(url);
    if (dup) {
      toast(dup.status === 'done' ? `Already read: “${dup.title}”` : `Already on your roadmap: “${dup.title}”`, 'info');
      flash(dup.id);
      continue;
    }
    const arxivId = arxivIdOf(url);
    fresh.push({
      id: uid('i'),
      url,
      kind: detectKind(url),
      arxivId,
      title: fallbackTitle(url),
      status: 'queued',
      dayId,
      order: order++,
      addedAt: now,
      updatedAt: now,
    });
  }
  if (!fresh.length) return 0;
  if (dayId) {
    const day = dataStore.get().days[dayId];
    if (!day || day.deleted) ensureDay(dayId.slice(2));
  }
  putItems(fresh);
  for (const it of fresh) {
    void loadPreview(it.id);
    if (it.arxivId) enqueueEffect(it.id, 'added');
  }
  return fresh.length;
}

async function loadPreview(id: string) {
  const it = dataStore.get().items[id];
  if (!it) return;
  try {
    const m = await fetchPreview(it.url);
    const cur = dataStore.get().items[id];
    if (!cur) return;
    patchItem(id, {
      title: cur.titleEdited ? cur.title : m.title || cur.title,
      authors: m.authors || cur.authors,
      summary: m.summary || cur.summary,
      image: cur.kind === 'blog' ? m.image || cur.image : undefined,
      site: m.site || cur.site,
      published: m.published || cur.published,
      previewed: true,
    });
  } catch {
    patchItem(id, { previewed: true });
  }
}

export const refreshPreview = (id: string) => void loadPreview(id);

export function moveItems(updates: { id: string; dayId: string | null; order: number }[]) {
  const d = dataStore.get();
  const now = Date.now();
  const changed = updates
    .map((u) => ({ cur: d.items[u.id], u }))
    .filter(({ cur, u }) => cur && (cur.dayId !== u.dayId || cur.order !== u.order))
    .map(({ cur, u }) => ({ ...cur, dayId: u.dayId, order: u.order, updatedAt: now }));
  if (changed.length) putItems(changed);
}

export function moveTo(id: string, dayId: string | null) {
  if (dayId) ensureDay(dayId.slice(2));
  patchItem(id, { dayId, order: nextOrder(dayId) });
}

export function setStatus(id: string, status: Status) {
  const cur = dataStore.get().items[id];
  if (!cur || cur.status === status) return;
  const now = Date.now();
  const patch: Partial<Item> = { status };
  let fx: Effect | null = null;
  if (status === 'reading') {
    patch.startedAt = cur.startedAt ?? now;
    fx = cur.status === 'done' ? 'undone' : 'reading';
    if (cur.status === 'done') {
      patch.doneAt = undefined;
      const today = ensureDay(todayISO());
      patch.dayId = today;
      patch.order = nextOrder(today);
    }
  } else if (status === 'done') {
    patch.doneAt = now;
    patch.startedAt = cur.startedAt ?? now;
    fx = 'done';
  } else if (status === 'queued' && cur.status === 'done') {
    patch.doneAt = undefined;
    fx = 'undone';
  }
  patchItem(id, patch);
  if (fx) enqueueEffect(id, fx);
}

export function deleteItem(id: string) {
  const cur = dataStore.get().items[id];
  if (!cur) return;
  patchItem(id, { deleted: true });
  toast(`Removed “${cur.title}”`, 'info', { label: 'Undo', run: () => patchItem(id, { deleted: false }) });
}

export function rollover(fromDayId: string) {
  const today = ensureDay(todayISO());
  let order = nextOrder(today);
  const d = dataStore.get();
  const moved = Object.values(d.items)
    .filter((i) => i.dayId === fromDayId && !i.deleted && i.status !== 'done')
    .sort((a, b) => a.order - b.order)
    .map((i) => ({ ...i, dayId: today, order: order++, updatedAt: Date.now() }));
  if (moved.length) {
    putItems(moved);
    toast(`Rolled ${moved.length} over to today`, 'ok');
  }
}

export function importEntries(entries: { url: string; title: string; kind: 'paper' | 'blog' | null }[]): number {
  const now = Date.now();
  const fresh: Item[] = [];
  for (const e of entries) {
    if (findByUrl(e.url)) continue;
    const arxivId = arxivIdOf(e.url);
    fresh.push({
      id: uid('i'),
      url: e.url,
      kind: e.kind ?? detectKind(e.url),
      arxivId,
      title: e.title || fallbackTitle(e.url),
      titleEdited: !!e.title,
      status: 'done',
      dayId: null,
      order: 0,
      addedAt: now,
      doneAt: now,
      imported: true,
      updatedAt: now,
    });
  }
  if (fresh.length) {
    putItems(fresh);
    fresh.forEach((f) => void loadPreview(f.id));
  }
  return fresh.length;
}

/* ───────────── sync engine ───────────── */

let syncTimer: ReturnType<typeof setTimeout> | undefined;
let syncing = false;
let syncAgain = false;

export function scheduleSync(delay = 700) {
  if (!getConn()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => void syncNow(), delay);
}

export function markAllDirty() {
  const d = dataStore.get();
  Object.keys(d.items).forEach((id) => (dirty[id] = 'item'));
  Object.keys(d.days).forEach((id) => (dirty[id] = 'day'));
  save(LS_DIRTY, dirty);
}

export async function syncNow(): Promise<void> {
  if (!getConn()) {
    setSync({ mode: 'local' });
    return;
  }
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  setSync({ mode: 'syncing' });
  const d = dataStore.get();
  const sentVersion: Record<string, number> = {};
  const items: Item[] = [];
  const days: Day[] = [];
  for (const [id, kind] of Object.entries(dirty)) {
    const e = kind === 'item' ? d.items[id] : d.days[id];
    if (!e) continue;
    sentVersion[id] = e.updatedAt;
    (kind === 'item' ? items : days).push(e as never);
  }
  try {
    const r = await call<{ state: Data; doc?: { url: string }; version: number }>('sync', { items, days });
    for (const [id, v] of Object.entries(sentVersion)) {
      const cur = dirty[id] === 'item' ? dataStore.get().items[id] : dataStore.get().days[id];
      if (cur && cur.updatedAt === v) delete dirty[id];
    }
    const local = dataStore.get();
    const merged: Data = { items: { ...r.state.items }, days: { ...r.state.days }, flags: { ...(r.state.flags || {}) } };
    // Keep anything changed locally since the request went out, and anything the server doesn't know yet.
    for (const [id, it] of Object.entries(local.items)) {
      if (dirty[id] || !merged.items[id]) {
        merged.items[id] = it;
        dirty[id] = 'item';
      }
    }
    for (const [id, day] of Object.entries(local.days)) {
      if (dirty[id] || !merged.days[id]) {
        merged.days[id] = day;
        dirty[id] = 'day';
      }
    }
    for (const [id, f] of Object.entries(local.flags)) {
      const s = merged.flags[id];
      if (!s || (f.at ?? 0) > (s.at ?? 0)) merged.flags[id] = f;
    }
    dataStore.set(merged);
    save(LS_DATA, merged);
    save(LS_DIRTY, dirty);
    setSync({ mode: 'idle', lastSync: Date.now(), error: undefined, docUrl: r.doc?.url, backendVersion: r.version });
  } catch (e) {
    setSync({ mode: 'error', error: (e as Error).message });
  } finally {
    syncing = false;
    if (syncAgain || Object.keys(dirty).length) {
      syncAgain = false;
      if (syncStore.get().mode !== 'error') scheduleSync(400);
    }
  }
  void runEffects();
}

/* ───────────── side-effects queue (alphaXiv + doc) ───────────── */

interface Fx {
  id: string;
  itemId: string;
  effect: Effect;
  tries: number;
}
let fxQueue: Fx[] = load(LS_FX, []);
let fxRunning = false;

function saveFx() {
  save(LS_FX, fxQueue);
  setSync({ pending: fxQueue.length });
}

function enqueueEffect(itemId: string, effect: Effect) {
  // A newer status change supersedes a pending one for the same item (except the initial save).
  fxQueue = fxQueue.filter((f) => !(f.itemId === itemId && f.effect !== 'added'));
  fxQueue.push({ id: uid('fx'), itemId, effect, tries: 0 });
  saveFx();
  void runEffects();
}

export function retryEffect(itemId: string) {
  const it = dataStore.get().items[itemId];
  if (!it) return;
  const fx: Effect = it.status === 'done' ? 'done' : it.status === 'reading' ? 'reading' : 'added';
  enqueueEffect(itemId, fx);
}

function setFlags(itemId: string, flags: Flags) {
  const d = dataStore.get();
  const next = { ...d, flags: { ...d.flags, [itemId]: { ...d.flags[itemId], ...flags, at: Date.now() } } };
  dataStore.set(next);
  save(LS_DATA, next);
}

const FX_LABEL: Record<string, string> = {
  want: 'alphaXiv → Want to read',
  reading: 'alphaXiv → Reading',
  completed: 'alphaXiv → Completed',
};
const DOC_LABEL: Record<string, string> = {
  added: 'notes entry added',
  exists: 'notes entry found',
  checked: 'ticked ✅ in notes',
  unchecked: 'unticked in notes',
};

async function runEffects() {
  if (fxRunning || !getConn() || !fxQueue.length) return;
  fxRunning = true;
  try {
    while (fxQueue.length) {
      const fx = fxQueue[0];
      const item = dataStore.get().items[fx.itemId];
      if (!item || item.deleted) {
        fxQueue.shift();
        saveFx();
        continue;
      }
      try {
        const r = await call<{ flags: Flags }>('effect', { item, effect: fx.effect });
        setFlags(fx.itemId, r.flags);
        const parts = [r.flags.alphaxiv && FX_LABEL[r.flags.alphaxiv], r.flags.doc && DOC_LABEL[r.flags.doc]].filter(Boolean);
        const errs = [r.flags.alphaxivError && `alphaXiv: ${r.flags.alphaxivError}`, r.flags.docError && `Doc: ${r.flags.docError}`].filter(Boolean);
        if (errs.length) toast(errs.join(' · '), 'err', undefined, 6000);
        else if (parts.length) toast(parts.join(' · '), 'ok', undefined, 2600);
        fxQueue = fxQueue.filter((f) => f.id !== fx.id);
        saveFx();
      } catch (e) {
        fx.tries++;
        if (fx.tries >= 4) {
          fxQueue = fxQueue.filter((f) => f.id !== fx.id);
          setFlags(fx.itemId, { alphaxiv: item.arxivId ? 'error' : undefined, alphaxivError: (e as Error).message });
          toast(`Couldn’t sync “${item.title}”: ${(e as Error).message}`, 'err', undefined, 6000);
        }
        saveFx();
        setTimeout(() => void runEffects(), 4000 * fx.tries);
        break;
      }
    }
  } finally {
    fxRunning = false;
  }
}

/* ───────────── boot ───────────── */

export function boot() {
  ensureDay(todayISO());
  setSync({ mode: getConn() ? 'idle' : 'local', pending: fxQueue.length });
  if (getConn()) void syncNow();
  // Pick up changes from your other machines.
  const tick = () => document.visibilityState === 'visible' && scheduleSync(0);
  window.addEventListener('focus', tick);
  document.addEventListener('visibilitychange', tick);
  setInterval(tick, 45_000);
  // Roll the "today" column over at midnight.
  let day = todayISO();
  setInterval(() => {
    if (todayISO() !== day) {
      day = todayISO();
      ensureDay(day);
    }
  }, 60_000);
  // Retry previews that never landed (e.g. offline when added).
  Object.values(dataStore.get().items)
    .filter((i) => !i.previewed && !i.deleted)
    .forEach((i) => void loadPreview(i.id));
}

export function connectionChanged() {
  if (getConn()) {
    markAllDirty();
    setSync({ mode: 'idle', error: undefined });
    void syncNow();
  } else {
    setSync({ mode: 'local' });
  }
}
