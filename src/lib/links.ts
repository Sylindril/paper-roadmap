import type { Item, Kind } from './types';

const ARXIV_RE =
  /(?:arxiv\.org\/(?:abs|pdf|html)\/|alphaxiv\.org\/(?:abs|overview|pdf)\/|huggingface\.co\/papers\/|arxiv:\s*)(\d{4}\.\d{4,5})/i;
const BARE_ARXIV = /^\s*(\d{4}\.\d{4,5})(v\d+)?\s*$/;
const PAPER_HOSTS =
  /(openreview\.net|aclanthology\.org|proceedings\.|papers\.nips\.cc|neurips\.cc|ieeexplore|dl\.acm\.org|biorxiv\.org|medrxiv\.org|ssrn\.com|semanticscholar\.org|jmlr\.org|pmlr\.press|nature\.com\/articles|science\.org\/doi)/i;

export function arxivIdOf(url: string): string | undefined {
  return ARXIV_RE.exec(url)?.[1];
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function detectKind(url: string): Kind {
  if (arxivIdOf(url)) return 'paper';
  if (PAPER_HOSTS.test(url) || /\.pdf($|[?#])/i.test(url)) return 'paper';
  return 'blog';
}

/** Pulls every link out of pasted text. A bare arXiv id ("2610.24061") counts too. */
export function extractUrls(text: string): string[] {
  const bare = BARE_ARXIV.exec(text);
  if (bare) return [`https://arxiv.org/abs/${bare[1]}`];
  const found = text.match(/https?:\/\/[^\s<>"'`)\]]+/g) ?? [];
  const seen = new Set<string>();
  return found
    .map((u) => u.replace(/[.,;:!?]+$/, ''))
    .filter((u) => {
      const k = linkKey(u);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

export function normalizeUrl(u: string): string {
  return u
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[#?].*$/, '')
    .replace(/\/+$/, '');
}

/** Identity used for de-duplication: arXiv id for papers, normalized URL otherwise. */
export function linkKey(url: string): string {
  const id = arxivIdOf(url);
  return id ? `arxiv:${id}` : normalizeUrl(url);
}

/** Where a click takes you: papers open on alphaXiv, everything else as-is. */
export function readUrl(item: Item): string {
  return item.arxivId ? `https://www.alphaxiv.org/abs/${item.arxivId}` : item.url;
}

export function faviconOf(url: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostOf(url))}&sz=64`;
}

export function fallbackTitle(url: string): string {
  const id = arxivIdOf(url);
  if (id) return `arXiv ${id}`;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    if (/^(x|twitter)\.com$/.test(host)) {
      const user = u.pathname.split('/')[1];
      return `${u.pathname.includes('/article/') ? 'X article' : 'Post'}${user ? ` by @${user}` : ''}`;
    }
    const slug = u.pathname.split('/').filter(Boolean).pop();
    if (slug && slug.length > 3 && !/^\d+$/.test(slug)) {
      const words = decodeURIComponent(slug).replace(/\.[a-z]+$/i, '').replace(/[-_]+/g, ' ').trim();
      return words.charAt(0).toUpperCase() + words.slice(1);
    }
    return host;
  } catch {
    return url;
  }
}
