#!/usr/bin/env node
/**
 * Paper Roadmap — tailnet server.
 *
 * Serves the built app and the same /api the Apps Script backend offers, so every device on your
 * tailnet shares one roadmap. Zero dependencies (Node ≥ 20).
 *
 *   state   ~/.paper-roadmap/state.json         (links + light metadata, daily backups in backups/)
 *   config  ~/.paper-roadmap/config.json        (all optional):
 *     {
 *       "alphaxivApiKey": "…",                  // enables Want to read → Reading → Completed sync
 *       "docUrl": "https://docs.google.com/…",  // the Notes button
 *       "appsScriptUrl": "https://script.google.com/macros/s/…/exec",  // enables writing to the doc
 *       "appsScriptToken": "…",
 *       "token": "…",                           // require a token on /api (tailnet is the boundary by default)
 *       "autoUpdate": true                      // pull latest main + rebuild every 5 min
 *     }
 *
 * Run behind `tailscale serve` so it's HTTPS and only reachable on your tailnet:
 *   node server/server.mjs           (listens on 127.0.0.1:4317)
 *   tailscale serve --bg 4317
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const DATA_DIR = process.env.PAPER_ROADMAP_DATA || join(os.homedir(), '.paper-roadmap');
const STATE = join(DATA_DIR, 'state.json');
const CONFIG = join(DATA_DIR, 'config.json');
const PORT = Number(process.env.PORT || 4317);
const HOST = process.env.HOST || '127.0.0.1';
const VERSION = Number(/BACKEND_VERSION = (\d+)/.exec(readFileSync(join(ROOT, 'backend/Code.gs'), 'utf8'))?.[1] ?? 1);
const MCP_URL = 'https://api.alphaxiv.org/mcp/v1';

const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ───────────── config & state ───────────── */

function config() {
  try {
    return JSON.parse(readFileSync(CONFIG, 'utf8'));
  } catch {
    return {};
  }
}

let lock = Promise.resolve();
/** Serialises read-modify-write of the state file. */
function withState(fn) {
  const run = lock.then(async () => {
    const s = await readState();
    const out = await fn(s);
    return out;
  });
  lock = run.catch(() => undefined);
  return run;
}

async function readState() {
  try {
    const s = JSON.parse(await readFile(STATE, 'utf8'));
    return { items: s.items || {}, days: s.days || {}, flags: s.flags || {} };
  } catch {
    return { items: {}, days: {}, flags: {} };
  }
}

async function writeState(s) {
  await mkdir(join(DATA_DIR, 'backups'), { recursive: true });
  s.savedAt = Date.now();
  const tmp = `${STATE}.tmp`;
  await writeFile(tmp, JSON.stringify(s));
  await rename(tmp, STATE);
  const backup = join(DATA_DIR, 'backups', `state-${new Date().toISOString().slice(0, 10)}.json`);
  if (!existsSync(backup)) await copyFile(STATE, backup).catch(() => undefined);
}

function mergeInto(map, list) {
  for (const e of list || []) {
    if (!e || !e.id) continue;
    const cur = map[e.id];
    if (!cur || (e.updatedAt || 0) >= (cur.updatedAt || 0)) map[e.id] = e;
  }
}

/* ───────────── actions (same contract as backend/Code.gs) ───────────── */

const docInfo = () => {
  const c = config();
  return c.docUrl ? { url: c.docUrl } : null;
};

const ACTIONS = {
  ping: async () => {
    const c = config();
    return { doc: docInfo(), alphaxiv: !!c.alphaxivApiKey, docWrites: !!c.appsScriptUrl, server: 'tailnet' };
  },

  sync: async (req) => {
    const state = await withState(async (s) => {
      mergeInto(s.items, req.items);
      mergeInto(s.days, req.days);
      if (req.items?.length || req.days?.length) await writeState(s);
      return s;
    });
    return { state, doc: docInfo() };
  },

  preview: async (req) => ({ meta: await preview(String(req.url || '')) }),

  effect: async (req) => {
    const item = req.item;
    if (!item?.id) throw new Error('Missing item');
    await withState(async (s) => {
      mergeInto(s.items, [item]);
      await writeState(s);
    });
    const flags = await runEffect(item, req.effect);
    await withState(async (s) => {
      s.flags[item.id] = { ...(s.flags[item.id] || {}), ...flags, at: Date.now() };
      await writeState(s);
    });
    return { flags };
  },

  importDoc: async () => {
    const r = await appsScript('importDoc', {});
    return { entries: r.entries || [] };
  },

  alphaxivDebug: async () => {
    folderCache = null;
    const r = await axTool('list_library', {});
    return { raw: r.text.slice(0, 3000), folders: await axFolders() };
  },
};

async function runEffect(item, effect) {
  const c = config();
  const flags = {};
  if (item.kind === 'paper' && item.arxivId) {
    if (c.alphaxivApiKey) {
      try {
        flags.alphaxiv = await axEffect(item.arxivId, effect);
        flags.alphaxivError = '';
      } catch (e) {
        flags.alphaxiv = 'error';
        flags.alphaxivError = String(e.message).slice(0, 240);
      }
    } else flags.alphaxiv = 'off';
  } else if (item.kind === 'paper') flags.alphaxiv = 'n/a';

  if (effect === 'reading' || effect === 'done' || effect === 'undone') {
    if (c.appsScriptUrl) {
      try {
        const r = await appsScript('docEffect', { item, effect });
        flags.doc = r.doc;
        flags.docError = r.docError || '';
      } catch (e) {
        flags.doc = 'error';
        flags.docError = String(e.message).slice(0, 240);
      }
    } else flags.doc = 'off';
  }
  return flags;
}

/** Forwards doc work to the Apps Script backend (the only thing that can edit your Google Doc). */
async function appsScript(action, payload) {
  const c = config();
  if (!c.appsScriptUrl) throw new Error('Doc writing not set up (appsScriptUrl in ~/.paper-roadmap/config.json)');
  const res = await fetch(c.appsScriptUrl, { method: 'POST', body: JSON.stringify({ token: c.appsScriptToken, action, ...payload }) });
  const j = await res.json();
  if (!j.ok) throw new Error(j.error || 'Apps Script error');
  return j;
}

/* ───────────── alphaXiv MCP ───────────── */

async function mcp(method, params) {
  const key = config().alphaxivApiKey;
  if (!key) throw new Error('alphaXiv API key not set');
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params: params || {} }),
  });
  const body = await res.text();
  if (res.status >= 400) throw new Error(`alphaXiv HTTP ${res.status}: ${body.slice(0, 200)}`);
  let msg = null;
  const t = body.trim();
  if (t.startsWith('{')) msg = JSON.parse(t);
  else
    for (const line of body.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      try {
        const m = JSON.parse(line.slice(5).trim());
        if (m && (m.result || m.error)) msg = m;
      } catch {
        /* keep scanning */
      }
    }
  if (!msg) throw new Error('alphaXiv: unreadable response');
  if (msg.error) throw new Error(`alphaXiv: ${msg.error.message || JSON.stringify(msg.error)}`);
  return msg.result;
}

async function axTool(name, args) {
  const r = await mcp('tools/call', { name, arguments: args || {} });
  const text = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  if (r.isError) throw new Error((text || 'tool error').slice(0, 300));
  let data = r.structuredContent || null;
  if (!data) {
    try {
      data = JSON.parse(text);
    } catch {
      /* text output */
    }
  }
  return { text, data };
}

let folderCache = null;
async function axFolders() {
  if (folderCache) return folderCache;
  const r = await axTool('list_library', {});
  const found = {};
  const names = { want: /^want to read$/i, reading: /^reading$/i, completed: /^completed$/i };
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(walk);
    const name = o.name || o.folder_name || o.title;
    const id = o.folder_id || o.folderId || o.id;
    if (typeof name === 'string' && id)
      for (const k of Object.keys(names)) if (!found[k] && names[k].test(name.trim())) found[k] = String(id);
    Object.values(o).forEach(walk);
  };
  walk(r.data);
  const labels = { want: /Want to read/i, reading: /(^|[^\w])Reading([^\w]|$)/, completed: /(^|[^\w])Completed([^\w]|$)/ };
  for (const k of Object.keys(labels)) {
    if (found[k]) continue;
    const m = labels[k].exec(r.text);
    if (!m) continue;
    const idm = /(?:folder_id|folderId|\bid)["'`\s]*[:=]\s*["'`]?([A-Za-z0-9_-]{6,})/.exec(r.text.slice(m.index, m.index + 400));
    if (idm) found[k] = idm[1];
  }
  if (found.reading && found.completed) folderCache = found;
  return found;
}

async function axEffect(arxivId, effect) {
  const ref = [`https://arxiv.org/abs/${arxivId}`];
  if (effect === 'added') {
    await axTool('save_papers_to_folder', { paper_ids_or_urls: ref });
    return 'want';
  }
  const f = await axFolders();
  const rm = async (fid) => {
    if (fid) await axTool('remove_papers_from_folder', { paper_ids_or_urls: ref, folder_id: fid }).catch(() => undefined);
  };
  if (effect === 'reading' || effect === 'undone') {
    if (!f.reading) throw new Error('Could not find your "Reading" folder');
    await axTool('save_papers_to_folder', { paper_ids_or_urls: ref, folder_id: f.reading });
    await rm(f.want);
    if (effect === 'undone') await rm(f.completed);
    return 'reading';
  }
  if (effect === 'done') {
    if (!f.completed) throw new Error('Could not find your "Completed" folder');
    await axTool('save_papers_to_folder', { paper_ids_or_urls: ref, folder_id: f.completed });
    await rm(f.reading);
    await rm(f.want);
    return 'completed';
  }
  return '';
}

/* ───────────── previews ───────────── */

const UA = 'Mozilla/5.0 (compatible; PaperRoadmap/1.0; +link-preview)';
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const decode = (s) =>
  String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');

function arxivIdOf(url) {
  return /(?:arxiv\.org\/(?:abs|pdf|html)\/|alphaxiv\.org\/(?:abs|overview|pdf)\/|huggingface\.co\/papers\/|arxiv:\s*)(\d{4}\.\d{4,5})/i.exec(url)?.[1];
}

async function preview(url) {
  const id = arxivIdOf(url);
  if (id) {
    try {
      return await arxivMeta(id);
    } catch {
      return { title: `arXiv ${id}`, site: 'arXiv' };
    }
  }
  return htmlMeta(url);
}

async function arxivMeta(id) {
  const xml = await (await fetch(`https://export.arxiv.org/api/query?id_list=${id}`, { signal: AbortSignal.timeout(12000) })).text();
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(xml)?.[1];
  const title = entry && clean(decode(/<title>([\s\S]*?)<\/title>/.exec(entry)?.[1] || ''));
  if (!title || /^error$/i.test(title)) {
    // arXiv API hiccup → Hugging Face's paper index
    const p = await (await fetch(`https://huggingface.co/api/papers/${id}`, { signal: AbortSignal.timeout(8000) })).json();
    if (!p.title) throw new Error('not found');
    const names = (p.authors || []).map((a) => a.name).filter(Boolean);
    return { title: clean(p.title), authors: names.length > 3 ? `${names.slice(0, 3).join(', ')} et al.` : names.join(', '), summary: clean(p.summary).slice(0, 320), published: p.publishedAt?.slice(0, 10), site: 'arXiv' };
  }
  const authors = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => clean(decode(m[1])));
  return {
    title,
    authors: authors.length > 3 ? `${authors.slice(0, 3).join(', ')} et al.` : authors.join(', '),
    summary: clean(decode(/<summary>([\s\S]*?)<\/summary>/.exec(entry)?.[1] || '')).slice(0, 320),
    published: clean(/<published>([\s\S]*?)<\/published>/.exec(entry)?.[1] || '').slice(0, 10),
    site: 'arXiv',
  };
}

function attr(tag, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? m[2] ?? m[3] ?? m[4] : null;
}

async function htmlMeta(url) {
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    /* keep raw */
  }
  const out = { site: host };
  if (/^(x|twitter)\.com$/.test(host)) {
    const user = /^https?:\/\/[^/]+\/([^/?#]+)/.exec(url)?.[1];
    out.title = `${/\/article\//.test(url) ? 'X article' : 'Post'}${user ? ` by @${user}` : ''}`;
    out.site = 'X';
  }
  let html;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(12000) });
    if (!res.ok) return out;
    html = (await res.text()).slice(0, 300000);
  } catch {
    return out;
  }
  const metas = {};
  for (const tag of html.match(/<meta\s[^>]*>/gi) || []) {
    const k = (attr(tag, 'property') || attr(tag, 'name') || '').toLowerCase();
    const v = attr(tag, 'content');
    if (k && v && !metas[k]) metas[k] = decode(v);
  }
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = metas['og:title'] || metas['twitter:title'] || (titleTag && decode(titleTag[1]));
  if (title?.trim()) out.title = clean(title).slice(0, 240);
  const desc = metas['og:description'] || metas['description'] || metas['twitter:description'];
  if (desc) out.summary = clean(desc).slice(0, 320);
  let img = metas['og:image'] || metas['og:image:url'] || metas['twitter:image'] || metas['twitter:image:src'];
  if (img) {
    try {
      img = new URL(img, url).href;
      if (/^https?:/.test(img)) out.image = img;
    } catch {
      /* bad url */
    }
  }
  if (metas['og:site_name']) out.site = metas['og:site_name'];
  const author = metas['author'] || metas['article:author'] || metas['twitter:creator'];
  if (author && !/^https?:/.test(author)) out.authors = author.slice(0, 120);
  const pub = metas['article:published_time'] || metas['date'];
  if (pub) out.published = pub.slice(0, 10);
  return out;
}

/* ───────────── http ───────────── */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS });
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 5e6) throw new Error('Body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function serveStatic(req, res) {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = normalize(join(DIST, path));
  if (!file.startsWith(DIST)) return sendJson(res, 403, { ok: false });
  if (path.endsWith('/')) file = join(file, 'index.html');
  let body;
  try {
    body = await readFile(file);
  } catch {
    file = join(DIST, 'index.html');
    try {
      body = await readFile(file);
    } catch {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      return res.end('Paper Roadmap is building — refresh in a minute.');
    }
  }
  const immutable = file.includes(`${join(DIST, 'assets')}`);
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  try {
    if (pathname.startsWith('/api')) {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS);
        return res.end();
      }
      if (req.method === 'GET') return sendJson(res, 200, { ok: true, app: 'paper-roadmap', server: 'tailnet', version: VERSION });
      const body = JSON.parse((await readBody(req)) || '{}');
      const token = config().token;
      if (token && body.token !== token) return sendJson(res, 200, { ok: false, error: 'Unauthorized — check the token in Settings.' });
      const handler = ACTIONS[body.action];
      if (!handler) return sendJson(res, 200, { ok: false, error: `Unknown action: ${body.action}` });
      const out = (await handler(body)) || {};
      return sendJson(res, 200, { ...out, ok: true, version: VERSION });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false });
    return serveStatic(req, res);
  } catch (e) {
    log('error', req.method, pathname, e.message);
    return sendJson(res, 200, { ok: false, error: String(e.message || e) });
  }
});

/* ───────────── self-update: pull latest main, rebuild ───────────── */

const NPM = join(dirname(process.execPath), 'npm');
const env = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH || ''}` };
let updating = false;

async function build(sha) {
  const out = join(ROOT, 'dist-next');
  await exec(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir'], {
    cwd: ROOT,
    env: { ...env, GITHUB_SHA: sha },
    maxBuffer: 1 << 24,
  });
  await rm(join(ROOT, 'dist-old'), { recursive: true, force: true });
  if (existsSync(DIST)) await rename(DIST, join(ROOT, 'dist-old'));
  await rename(out, DIST);
  await rm(join(ROOT, 'dist-old'), { recursive: true, force: true });
}

async function selfUpdate(force = false) {
  if (updating || config().autoUpdate === false || !existsSync(join(ROOT, '.git'))) return;
  updating = true;
  try {
    const git = (...a) => exec('git', a, { cwd: ROOT, env }).then((r) => r.stdout.trim());
    await git('fetch', '-q', 'origin', 'main');
    const local = await git('rev-parse', 'HEAD');
    const remote = await git('rev-parse', 'origin/main');
    if (local === remote && !force && existsSync(DIST)) return;
    const changed = local === remote ? '' : await git('diff', '--name-only', local, remote);
    if (local !== remote) {
      log(`updating ${local.slice(0, 7)} → ${remote.slice(0, 7)}`);
      await git('merge', '--ff-only', '-q', 'origin/main');
    }
    if (!existsSync(join(ROOT, 'node_modules')) || /package(-lock)?\.json/.test(changed)) {
      await exec(NPM, ['ci', '--no-audit', '--no-fund'], { cwd: ROOT, env, maxBuffer: 1 << 24 });
    }
    await build(remote.slice(0, 7));
    log(`built ${remote.slice(0, 7)}`);
    if (/^server\//m.test(changed)) {
      log('server code changed — restarting');
      process.exit(0); // launchd brings us straight back
    }
  } catch (e) {
    log('update failed:', e.message);
  } finally {
    updating = false;
  }
}

await mkdir(DATA_DIR, { recursive: true });
server.listen(PORT, HOST, () => {
  log(`Paper Roadmap on http://${HOST}:${PORT}  (data: ${DATA_DIR})`);
  setTimeout(() => selfUpdate(!existsSync(DIST)), 3000);
  setInterval(() => selfUpdate(), 5 * 60_000);
});
