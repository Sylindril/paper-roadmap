export function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const todayISO = () => iso(new Date());

export function fromISO(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s: string, n: number): string {
  const d = fromISO(s);
  d.setDate(d.getDate() + n);
  return iso(d);
}

export const dayIdOf = (date: string) => `d-${date}`;

export function dayLabel(date: string): { title: string; sub: string } {
  const t = todayISO();
  const d = fromISO(date);
  const sub = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const weekday = d.toLocaleDateString(undefined, { weekday: 'long' });
  if (date === t) return { title: 'Today', sub: `${weekday}, ${sub}` };
  if (date === addDays(t, 1)) return { title: 'Tomorrow', sub: `${weekday}, ${sub}` };
  if (date === addDays(t, -1)) return { title: 'Yesterday', sub: `${weekday}, ${sub}` };
  return { title: weekday, sub };
}

export function relDay(ts: number): string {
  const date = iso(new Date(ts));
  const t = todayISO();
  if (date === t) return 'Today';
  if (date === addDays(t, -1)) return 'Yesterday';
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}
