import { arxivIdOf } from './links';
import type { Meta } from './types';

export interface Conn {
  url: string;
  token: string;
}

const LS_CONN = 'paper-roadmap:conn';

export function getConn(): Conn | null {
  try {
    const c = JSON.parse(localStorage.getItem(LS_CONN) || 'null');
    return c?.url && c?.token ? c : null;
  } catch {
    return null;
  }
}

export function setConn(c: Conn | null) {
  try {
    if (c) localStorage.setItem(LS_CONN, JSON.stringify(c));
    else localStorage.removeItem(LS_CONN);
  } catch {
    /* storage unavailable */
  }
}

/** "#connect=…" links let another machine pick up the backend URL + token in one click. */
export function connectLink(c: Conn): string {
  const enc = btoa(unescape(encodeURIComponent(JSON.stringify(c))));
  return `${location.origin}${location.pathname}#connect=${enc}`;
}

/** Reads (and clears) a base64-JSON payload from the URL hash, e.g. #connect=… or #import=… */
export function readHashPayload<T>(key: string): T | null {
  const m = new RegExp(`#${key}=([^&]+)`).exec(location.hash);
  if (!m) return null;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    return JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(m[1])))));
  } catch {
    return null;
  }
}

export function readConnectHash(): Conn | null {
  const c = readHashPayload<Conn>('connect');
  return c?.url && c?.token ? c : null;
}

export class NotConnected extends Error {
  constructor() {
    super('Backend not connected');
  }
}

/**
 * Apps Script web apps accept a "simple" POST (text/plain, no custom headers), which avoids a CORS
 * preflight; the final redirected response carries Access-Control-Allow-Origin: *.
 */
export async function call<T = Record<string, unknown>>(action: string, payload: Record<string, unknown> = {}, conn = getConn()): Promise<T> {
  if (!conn) throw new NotConnected();
  const res = await fetch(conn.url, {
    method: 'POST',
    body: JSON.stringify({ token: conn.token, action, ...payload }),
  });
  if (!res.ok) throw new Error(`Backend HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'Backend error');
  return data as T;
}

export async function fetchPreview(url: string): Promise<Meta> {
  if (getConn()) {
    try {
      const r = await call<{ meta: Meta }>('preview', { url });
      if (r.meta?.title && !/^arXiv \d/.test(r.meta.title)) return r.meta;
    } catch {
      /* fall through to the public preview service */
    }
  }
  const arxivId = arxivIdOf(url);
  if (arxivId) {
    // Hugging Face's paper index allows browser (CORS) requests; arXiv's own API doesn't.
    try {
      const r = await fetch(`https://huggingface.co/api/papers/${arxivId}`);
      if (r.ok) {
        const p = await r.json();
        const names: string[] = (p.authors ?? []).map((a: { name?: string }) => a.name).filter(Boolean);
        return {
          title: p.title?.replace(/\s+/g, ' ').trim(),
          authors: names.length > 3 ? `${names.slice(0, 3).join(', ')} et al.` : names.join(', '),
          summary: p.summary?.replace(/\s+/g, ' ').trim().slice(0, 320),
          published: p.publishedAt?.slice(0, 10),
          site: 'arXiv',
        };
      }
    } catch {
      /* fall through */
    }
  }
  const res = await fetch(`https://api.microlink.io/?url=${encodeURIComponent(url)}`);
  const j = await res.json();
  if (j.status !== 'success') return {};
  const d = j.data || {};
  return {
    title: d.title || undefined,
    summary: d.description || undefined,
    image: d.image?.url || undefined,
    site: d.publisher || undefined,
    authors: d.author || undefined,
    published: d.date ? String(d.date).slice(0, 10) : undefined,
  };
}
