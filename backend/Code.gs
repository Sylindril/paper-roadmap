/**
 * Paper Roadmap — backend (Google Apps Script, bound to your reading-notes Google Doc)
 *
 * What it does
 *   • stores the roadmap (links + small metadata only — never paper contents) as one JSON file in your Drive
 *   • fetches link previews (arXiv API / OpenGraph tags)
 *   • talks to the alphaXiv MCP server (Want to read → Reading → Completed)
 *   • adds "<link> - <title>" entries to your notes doc and ticks them ✅ when you finish
 *
 * Setup (≈2 min) — also shown in the app under ⚙ Settings
 *   1. Open your notes doc → Extensions → Apps Script. Paste this whole file into Code.gs.
 *   2. Put your alphaXiv API key (alphaxiv.org → Settings → MCP/API) in ALPHAXIV_API_KEY below.
 *   3. Select `setup` in the toolbar → Run → approve permissions. Copy the TOKEN from the log.
 *      (You can blank the key afterwards; it is kept in Script Properties.)
 *   4. Deploy → New deployment → type "Web app" → Execute as: Me, Who has access: Anyone → Deploy.
 *   5. In the app: ⚙ Settings → paste the Web app URL + TOKEN.
 *   Updating later: paste the new file, then Deploy → Manage deployments → ✎ → Version: New version.
 */

const ALPHAXIV_API_KEY = ''; // ← paste, run setup(), then you may clear it again

const BACKEND_VERSION = 1;
const MCP_URL = 'https://api.alphaxiv.org/mcp/v1';
const STATE_FILE_NAME = 'paper-roadmap-state.json';

/* ───────────────────────────── setup & entry points ───────────────────────────── */

function setup() {
  const p = props_();
  const doc = DocumentApp.getActiveDocument();
  if (doc) p.setProperty('DOC_ID', doc.getId());
  if (!p.getProperty('DOC_ID')) throw new Error('Run setup() from the Apps Script project bound to your notes doc.');
  if (!p.getProperty('TOKEN')) p.setProperty('TOKEN', Utilities.getUuid().replace(/-/g, ''));
  if (ALPHAXIV_API_KEY) p.setProperty('ALPHAXIV_API_KEY', ALPHAXIV_API_KEY.trim());
  p.deleteProperty('AX_FOLDERS');
  stateFile_();
  Logger.log('✅ Setup complete.');
  Logger.log('TOKEN (paste into the app): ' + p.getProperty('TOKEN'));
  Logger.log('Notes doc: ' + DocumentApp.openById(p.getProperty('DOC_ID')).getName());
  Logger.log('alphaXiv key: ' + (p.getProperty('ALPHAXIV_API_KEY') ? 'set' : 'NOT set (alphaXiv sync disabled)'));
  if (p.getProperty('ALPHAXIV_API_KEY')) {
    try { Logger.log('alphaXiv folders: ' + JSON.stringify(axFolders_())); } catch (e) { Logger.log('alphaXiv check failed: ' + e.message); }
  }
  Logger.log('Next: Deploy → New deployment → Web app (Execute as: Me, Access: Anyone).');
}

/** Run from the editor to see what alphaXiv's library listing looks like. */
function testAlphaxiv() {
  props_().deleteProperty('AX_FOLDERS');
  const r = axTool_('list_library', {});
  Logger.log(r.text.slice(0, 4000));
  Logger.log('Parsed folders: ' + JSON.stringify(axFolders_()));
}

function doGet() {
  return json_({ ok: true, app: 'paper-roadmap', version: BACKEND_VERSION, hint: 'POST only. Open the Paper Roadmap app and paste this URL into Settings.' });
}

function doPost(e) {
  let req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json_({ ok: false, error: 'Bad JSON' }); }
  const token = props_().getProperty('TOKEN');
  if (!token || req.token !== token) return json_({ ok: false, error: 'Unauthorized — check the token in Settings.' });
  try {
    const handler = ACTIONS[req.action];
    if (!handler) return json_({ ok: false, error: 'Unknown action: ' + req.action });
    const out = handler(req) || {};
    out.ok = true;
    out.version = BACKEND_VERSION;
    return json_(out);
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

const ACTIONS = {
  ping: () => ({ doc: docInfo_(), alphaxiv: !!props_().getProperty('ALPHAXIV_API_KEY') }),

  sync: (req) => {
    const state = withLock_(() => {
      const s = readState_();
      mergeInto_(s.items, req.items);
      mergeInto_(s.days, req.days);
      if ((req.items && req.items.length) || (req.days && req.days.length)) writeState_(s);
      return s;
    });
    return { state, doc: docInfo_() };
  },

  preview: (req) => ({ meta: preview_(req.url) }),

  effect: (req) => {
    const item = req.item;
    if (!item || !item.id) throw new Error('Missing item');
    withLock_(() => { const s = readState_(); mergeInto_(s.items, [item]); writeState_(s); });
    const flags = runEffect_(item, req.effect);
    withLock_(() => {
      const s = readState_();
      s.flags[item.id] = Object.assign({}, s.flags[item.id] || {}, flags, { at: Date.now() });
      writeState_(s);
    });
    return { flags };
  },

  importDoc: () => ({ entries: importDoc_() }),

  /** Doc-only effect — used when the tailnet server owns sync/alphaXiv and only needs the doc edited. */
  docEffect: (req) => {
    try { return { doc: docEffect_(req.item, req.effect), docError: '' }; }
    catch (e) { return { doc: 'error', docError: String(e.message).slice(0, 240) }; }
  },

  alphaxivDebug: () => {
    props_().deleteProperty('AX_FOLDERS');
    const r = axTool_('list_library', {});
    return { raw: r.text.slice(0, 3000), folders: axFolders_() };
  },
};

/* ───────────────────────────── state (one small JSON file) ───────────────────────────── */

function props_() { return PropertiesService.getScriptProperties(); }

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function stateFile_() {
  const p = props_();
  const id = p.getProperty('STATE_FILE_ID');
  if (id) { try { const f = DriveApp.getFileById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  const f = DriveApp.createFile(STATE_FILE_NAME, JSON.stringify({ items: {}, days: {}, flags: {} }), 'application/json');
  p.setProperty('STATE_FILE_ID', f.getId());
  return f;
}

function readState_() {
  let s;
  try { s = JSON.parse(stateFile_().getBlob().getDataAsString()); } catch (e) { s = {}; }
  s.items = s.items || {}; s.days = s.days || {}; s.flags = s.flags || {};
  return s;
}

function writeState_(s) { s.savedAt = Date.now(); stateFile_().setContent(JSON.stringify(s)); }

/** Last-writer-wins per entity, by updatedAt. */
function mergeInto_(map, list) {
  (list || []).forEach((e) => {
    if (!e || !e.id) return;
    const cur = map[e.id];
    if (!cur || (e.updatedAt || 0) >= (cur.updatedAt || 0)) map[e.id] = e;
  });
}

/* ───────────────────────────── effects ───────────────────────────── */

function runEffect_(item, effect) {
  const flags = {};
  const axId = item.kind === 'paper' && item.arxivId;
  if (axId && props_().getProperty('ALPHAXIV_API_KEY')) {
    try { flags.alphaxiv = axEffect_(item.arxivId, effect); flags.alphaxivError = ''; }
    catch (e) { flags.alphaxiv = 'error'; flags.alphaxivError = String(e.message).slice(0, 240); }
  } else if (item.kind === 'paper' && !axId) {
    flags.alphaxiv = 'n/a';
  }
  if (effect === 'reading' || effect === 'done' || effect === 'undone') {
    try { flags.doc = docEffect_(item, effect); flags.docError = ''; }
    catch (e) { flags.doc = 'error'; flags.docError = String(e.message).slice(0, 240); }
  }
  return flags;
}

/* ───────────────────────────── alphaXiv MCP ───────────────────────────── */

function mcp_(method, params) {
  const key = props_().getProperty('ALPHAXIV_API_KEY');
  if (!key) throw new Error('alphaXiv API key not set — run setup()');
  const res = UrlFetchApp.fetch(MCP_URL, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: {
      Authorization: 'Bearer ' + key,
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
    },
    payload: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: method, params: params || {} }),
  });
  const code = res.getResponseCode();
  const body = res.getContentText();
  if (code >= 400) throw new Error('alphaXiv HTTP ' + code + ': ' + body.slice(0, 200));
  let msg = null;
  const t = body.trim();
  if (t.charAt(0) === '{') {
    msg = JSON.parse(t);
  } else {
    body.split(/\r?\n/).forEach((line) => {
      if (line.indexOf('data:') !== 0) return;
      try { const m = JSON.parse(line.slice(5).trim()); if (m && (m.result || m.error)) msg = m; } catch (e) {}
    });
  }
  if (!msg) throw new Error('alphaXiv: unreadable response');
  if (msg.error) throw new Error('alphaXiv: ' + (msg.error.message || JSON.stringify(msg.error)));
  return msg.result;
}

function axTool_(name, args) {
  const r = mcp_('tools/call', { name: name, arguments: args || {} });
  const text = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  if (r.isError) throw new Error((text || 'tool error').slice(0, 300));
  return { text: text, data: r.structuredContent || tryJson_(text) };
}

function tryJson_(s) { try { return JSON.parse(s); } catch (e) { return null; } }

/** Finds folder ids for the default status folders: { want, reading, completed }. Cached. */
function axFolders_() {
  const cached = props_().getProperty('AX_FOLDERS');
  if (cached) return JSON.parse(cached);
  const r = axTool_('list_library', {});
  const found = {};
  const names = { want: /^want to read$/i, reading: /^reading$/i, completed: /^completed$/i };
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    const name = o.name || o.folder_name || o.title;
    const id = o.folder_id || o.folderId || o.id;
    if (typeof name === 'string' && id) {
      Object.keys(names).forEach((k) => { if (!found[k] && names[k].test(name.trim())) found[k] = String(id); });
    }
    Object.keys(o).forEach((k) => walk(o[k]));
  };
  walk(r.data);
  // Text fallback: look for an id shortly after each folder name.
  const labels = { want: /Want to read/i, reading: /(^|[^\w])Reading([^\w]|$)/, completed: /(^|[^\w])Completed([^\w]|$)/ };
  Object.keys(labels).forEach((k) => {
    if (found[k]) return;
    const m = labels[k].exec(r.text);
    if (!m) return;
    const tail = r.text.slice(m.index, m.index + 400);
    const idm = /(?:folder_id|folderId|\bid)["'`\s]*[:=]\s*["'`]?([A-Za-z0-9_-]{6,})/.exec(tail);
    if (idm) found[k] = idm[1];
  });
  if (found.reading && found.completed) props_().setProperty('AX_FOLDERS', JSON.stringify(found));
  return found;
}

function axEffect_(arxivId, effect) {
  const ref = ['https://arxiv.org/abs/' + arxivId];
  if (effect === 'added') { axTool_('save_papers_to_folder', { paper_ids_or_urls: ref }); return 'want'; }
  const f = axFolders_();
  const rm = (fid) => { if (fid) { try { axTool_('remove_papers_from_folder', { paper_ids_or_urls: ref, folder_id: fid }); } catch (e) {} } };
  if (effect === 'reading' || effect === 'undone') {
    if (!f.reading) throw new Error('Could not find your "Reading" folder (run testAlphaxiv)');
    axTool_('save_papers_to_folder', { paper_ids_or_urls: ref, folder_id: f.reading });
    rm(f.want);
    if (effect === 'undone') rm(f.completed);
    return 'reading';
  }
  if (effect === 'done') {
    if (!f.completed) throw new Error('Could not find your "Completed" folder (run testAlphaxiv)');
    axTool_('save_papers_to_folder', { paper_ids_or_urls: ref, folder_id: f.completed });
    rm(f.reading);
    rm(f.want);
    return 'completed';
  }
  return '';
}

/* ───────────────────────────── Google Doc ───────────────────────────── */

function openDoc_() {
  const id = props_().getProperty('DOC_ID');
  if (!id) throw new Error('DOC_ID not set — run setup()');
  return DocumentApp.openById(id);
}

function docInfo_() {
  const id = props_().getProperty('DOC_ID');
  return id ? { id: id, url: 'https://docs.google.com/document/d/' + id + '/edit' } : null;
}

function allTabs_(doc) {
  const out = [];
  const walk = (tabs) => tabs.forEach((t) => { out.push(t); walk(t.getChildTabs()); });
  walk(doc.getTabs());
  return out;
}

function allBodies_(doc) { return allTabs_(doc).map((t) => t.asDocumentTab().getBody()); }

function sectionRe_(kind) { return kind === 'paper' ? /paper/i : /blog|post|article/i; }

/** Picks the tab (by title) or heading section for this kind. Returns { body, start, end }. */
function section_(doc, kind) {
  const re = sectionRe_(kind);
  const tabs = allTabs_(doc);
  let body = null;
  for (let i = 0; i < tabs.length; i++) if (re.test(tabs[i].getTitle())) { body = tabs[i].asDocumentTab().getBody(); break; }
  if (!body) body = tabs.length ? tabs[0].asDocumentTab().getBody() : doc.getBody();
  const n = body.getNumChildren();
  let start = -1, end = n, level = null;
  for (let i = 0; i < n; i++) {
    const el = body.getChild(i);
    if (el.getType() !== DocumentApp.ElementType.PARAGRAPH) continue;
    const h = el.asParagraph().getHeading();
    if (h === DocumentApp.ParagraphHeading.NORMAL) continue;
    if (start < 0) { if (re.test(el.asParagraph().getText())) { start = i; level = h; } }
    else if (headingRank_(h) <= headingRank_(level)) { end = i; break; }
  }
  return { body: body, start: start, end: end };
}

function headingRank_(h) {
  const H = DocumentApp.ParagraphHeading;
  return [H.TITLE, H.SUBTITLE, H.HEADING1, H.HEADING2, H.HEADING3, H.HEADING4, H.HEADING5, H.HEADING6].indexOf(h);
}

function entryUrl_(item) { return item.kind === 'paper' && item.arxivId ? 'https://www.alphaxiv.org/abs/' + item.arxivId : item.url; }

function normUrl_(u) {
  return String(u || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[#?].*$/, '').replace(/\/+$/, '');
}

function linkUrls_(textEl) {
  const urls = [];
  const idx = textEl.getTextAttributeIndices();
  idx.forEach((i) => { const u = textEl.getLinkUrl(i); if (u) urls.push(u); });
  return urls;
}

/** Finds the doc element (list item / paragraph) that mentions this item. */
function findEntry_(doc, item) {
  const key = item.arxivId ? item.arxivId.toLowerCase() : normUrl_(item.url);
  if (!key) return null;
  let fallback = null;
  const bodies = allBodies_(doc);
  for (let b = 0; b < bodies.length; b++) {
    const body = bodies[b];
    for (let i = 0; i < body.getNumChildren(); i++) {
      const el = body.getChild(i);
      const type = el.getType();
      if (type !== DocumentApp.ElementType.LIST_ITEM && type !== DocumentApp.ElementType.PARAGRAPH) continue;
      const t = el.editAsText();
      const hay = (t.getText() + ' ' + linkUrls_(t).join(' ')).toLowerCase();
      const hit = item.arxivId ? hay.indexOf(key) >= 0 : (normUrl_(hay).indexOf(key) >= 0 || hay.split(/\s+/).some((w) => normUrl_(w) === key));
      if (!hit) continue;
      const top = type === DocumentApp.ElementType.PARAGRAPH || el.asListItem().getNestingLevel() === 0;
      if (top) return el;
      if (!fallback) fallback = el;
    }
  }
  return fallback;
}

function addEntry_(doc, item) {
  const sec = section_(doc, item.kind);
  const body = sec.body;
  let lastIdx = -1, anchor = null;
  const from = sec.start >= 0 ? sec.start + 1 : 0;
  for (let i = from; i < sec.end; i++) {
    const el = body.getChild(i);
    if (el.getType() !== DocumentApp.ElementType.LIST_ITEM) continue;
    lastIdx = i;
    if (!anchor && el.asListItem().getNestingLevel() === 0) anchor = el.asListItem();
  }
  const url = entryUrl_(item);
  const title = (item.title || '').trim();
  const text = title ? url + ' - ' + title : url;
  const at = lastIdx >= 0 ? lastIdx + 1 : (sec.start >= 0 ? sec.start + 1 : body.getNumChildren());
  const li = at < body.getNumChildren() ? body.insertListItem(at, text) : body.appendListItem(text);
  if (anchor) li.setListId(anchor);
  li.setNestingLevel(0);
  li.setGlyphType(anchor ? anchor.getGlyphType() : DocumentApp.GlyphType.NUMBER);
  const t = li.editAsText();
  t.setBold(false).setItalic(false).setStrikethrough(false).setLinkUrl(null);
  t.setLinkUrl(0, url.length - 1, url);
  // An empty nested bullet for your notes.
  const idx = body.getChildIndex(li);
  const sub = idx + 1 < body.getNumChildren() ? body.insertListItem(idx + 1, '') : body.appendListItem('');
  sub.setListId(li);
  sub.setNestingLevel(1);
  return li;
}

function setCheck_(el, on) {
  const t = el.editAsText();
  const s = t.getText();
  const nl = s.search(/[\r\n\u000b]/);
  const endFirst = nl < 0 ? s.length : nl;
  const first = s.slice(0, endFirst);
  const pos = first.indexOf('✅');
  if (on) {
    if (pos >= 0) return false;
    if (endFirst >= s.length) t.appendText(' ✅'); else t.insertText(endFirst, ' ✅');
    t.setLinkUrl(endFirst, endFirst + 1, null);
    t.setBold(endFirst, endFirst + 1, false);
    return true;
  }
  if (pos < 0) return false;
  const startDel = pos > 0 && first.charAt(pos - 1) === ' ' ? pos - 1 : pos;
  t.deleteText(startDel, pos);
  return true;
}

function docEffect_(item, effect) {
  const doc = openDoc_();
  let el = findEntry_(doc, item);
  let res;
  if (effect === 'reading') {
    if (el) res = 'exists';
    else { addEntry_(doc, item); res = 'added'; }
  } else if (effect === 'done') {
    if (!el) el = addEntry_(doc, item);
    setCheck_(el, true);
    res = 'checked';
  } else if (effect === 'undone') {
    if (el) { setCheck_(el, false); res = 'unchecked'; } else res = 'notfound';
  }
  doc.saveAndClose();
  return res;
}

/** Lists the entries already in your doc (so the app can show them under Completed). */
function importDoc_() {
  const doc = openDoc_();
  const out = [];
  const seen = {};
  allTabs_(doc).forEach((tab) => {
    const body = tab.asDocumentTab().getBody();
    let kind = /paper/i.test(tab.getTitle()) ? 'paper' : /blog/i.test(tab.getTitle()) ? 'blog' : null;
    for (let i = 0; i < body.getNumChildren(); i++) {
      const el = body.getChild(i);
      const type = el.getType();
      if (type === DocumentApp.ElementType.PARAGRAPH && el.asParagraph().getHeading() !== DocumentApp.ParagraphHeading.NORMAL) {
        const h = el.asParagraph().getText();
        if (/paper/i.test(h)) kind = 'paper'; else if (/blog/i.test(h)) kind = 'blog';
        continue;
      }
      if (type !== DocumentApp.ElementType.LIST_ITEM || el.asListItem().getNestingLevel() !== 0) continue;
      const t = el.editAsText();
      const text = t.getText();
      const firstLine = text.split(/[\r\n\u000b]/)[0];
      const links = linkUrls_(t);
      const m = /https?:\/\/[^\s<>]+/.exec(firstLine);
      const url = links[0] || (m && m[0]);
      if (!url || seen[normUrl_(url)]) continue;
      seen[normUrl_(url)] = true;
      const title = firstLine.replace(url, '').replace(/[<>]/g, '').replace(/^\s*[-–—:|]\s*/, '').replace(/✅/g, '').trim();
      out.push({ url: url, title: title, kind: kind });
    }
  });
  return out;
}

/* ───────────────────────────── previews ───────────────────────────── */

function arxivIdOf_(url) {
  const m = /(?:arxiv\.org\/(?:abs|pdf|html)\/|alphaxiv\.org\/(?:abs|overview|pdf)\/|huggingface\.co\/papers\/|arxiv:\s*)(\d{4}\.\d{4,5})/i.exec(String(url));
  return m ? m[1] : null;
}

function preview_(url) {
  const id = arxivIdOf_(url);
  if (id) { try { return arxivMeta_(id); } catch (e) { return { title: 'arXiv ' + id, site: 'arXiv' }; } }
  return htmlMeta_(url);
}

function arxivMeta_(id) {
  const res = UrlFetchApp.fetch('https://export.arxiv.org/api/query?id_list=' + id, { muteHttpExceptions: true });
  const root = XmlService.parse(res.getContentText()).getRootElement();
  const ns = XmlService.getNamespace('http://www.w3.org/2005/Atom');
  const entry = root.getChild('entry', ns);
  if (!entry) throw new Error('not found');
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const authors = entry.getChildren('author', ns).map((a) => clean(a.getChildText('name', ns)));
  const title = clean(entry.getChildText('title', ns));
  if (!title || /^error$/i.test(title)) throw new Error('not found');
  return {
    title: title,
    authors: authors.length > 3 ? authors.slice(0, 3).join(', ') + ' et al.' : authors.join(', '),
    summary: clean(entry.getChildText('summary', ns)).slice(0, 320),
    published: clean(entry.getChildText('published', ns)).slice(0, 10),
    site: 'arXiv',
  };
}

function htmlMeta_(url) {
  const host = String(url).replace(/^https?:\/\//, '').split(/[/?#]/)[0].replace(/^www\./, '');
  const out = { site: host };
  if (/^(x|twitter)\.com$/.test(host)) {
    const m = /^https?:\/\/[^/]+\/([^/?#]+)/.exec(url);
    out.title = (/\/article\//.test(url) ? 'X article' : 'Post') + (m ? ' by @' + m[1] : '');
    out.site = 'X';
  }
  let res;
  try {
    res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true, followRedirects: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PaperRoadmap/1.0; +link-preview)', Accept: 'text/html,*/*' },
    });
  } catch (e) { return out; }
  if (res.getResponseCode() >= 400) return out;
  const html = res.getContentText().slice(0, 300000);
  const metas = {};
  (html.match(/<meta\s[^>]*>/gi) || []).forEach((tag) => {
    const k = (attr_(tag, 'property') || attr_(tag, 'name') || '').toLowerCase();
    const v = attr_(tag, 'content');
    if (k && v && !metas[k]) metas[k] = decode_(v);
  });
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = metas['og:title'] || metas['twitter:title'] || (titleTag && decode_(titleTag[1]));
  if (title && title.trim()) out.title = title.replace(/\s+/g, ' ').trim().slice(0, 240);
  const desc = metas['og:description'] || metas['description'] || metas['twitter:description'];
  if (desc) out.summary = desc.replace(/\s+/g, ' ').trim().slice(0, 320);
  let img = metas['og:image'] || metas['og:image:url'] || metas['twitter:image'] || metas['twitter:image:src'];
  if (img) {
    if (img.indexOf('//') === 0) img = 'https:' + img;
    else if (img.charAt(0) === '/') img = 'https://' + String(url).replace(/^https?:\/\//, '').split('/')[0] + img;
    if (/^https?:\/\//.test(img)) out.image = img;
  }
  if (metas['og:site_name']) out.site = metas['og:site_name'];
  const author = metas['author'] || metas['article:author'] || metas['twitter:creator'];
  if (author && !/^https?:/.test(author)) out.authors = author.slice(0, 120);
  const pub = metas['article:published_time'] || metas['date'];
  if (pub) out.published = pub.slice(0, 10);
  return out;
}

function attr_(tag, name) {
  const m = new RegExp('\\b' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag);
  return m ? (m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]) : null;
}

function decode_(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
