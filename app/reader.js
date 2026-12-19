'use strict';
// Nachlese – die Lese-Ansicht (Web-App). Grundlage ist extension/reader.js; der Server-Teil steckt in backend.js.

const $ = s => document.querySelector(s);
const SEP = '\u0001';
const DAY = 86400000;
const DEFAULT_SETTINGS = NL_DEFAULTS;
const PAGE = 30;

function send(type, data = {}) { return Backend.call(type, data); }
const MOBILE = window.matchMedia('(max-width: 760px)');

const state = {
  feeds: [], feedMap: new Map(), items: new Map(), settings: { ...DEFAULT_SETTINGS },
  view: { type: 'all' }, list: [], rendered: 0, current: -1, openKey: null,
  els: new Map(), panelItem: null, panelEl: null, keepUnread: new Set(), search: '', pendingNew: 0, hidden: new Set(), hiddenInView: 0,
  prefs: { mode: 'cards', filter: 'unread', sort: 'new', collapsed: [], sidebar: true },
};

const entries = $('#entries');
let wrap = null;

// ---------- Hilfsfunktionen ----------

function loadPrefs() {
  try { Object.assign(state.prefs, JSON.parse(localStorage.getItem('nachlese-prefs') || '{}')); } catch {}
}
function savePrefs() { localStorage.setItem('nachlese-prefs', JSON.stringify(state.prefs)); }

const decoder = document.createElement('textarea');
function plain(html) {
  decoder.innerHTML = String(html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ');
  return decoder.value.replace(/\s+/g, ' ').trim();
}
function searchText(it) {
  if (it._s == null) it._s = (it.title + ' ' + it.author + ' ' + plain(it.content)).toLowerCase();
  return it._s;
}

const fmtTime = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short' });
const fmtYear = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtFull = new Intl.DateTimeFormat('de-DE', { dateStyle: 'full', timeStyle: 'short' });
function shortDate(t) {
  const d = new Date(t), n = new Date();
  if (d.toDateString() === n.toDateString()) return fmtTime.format(d);
  return d.getFullYear() === n.getFullYear() ? fmtDay.format(d) : fmtYear.format(d);
}
function longDate(t) {
  const d = new Date(t), n = new Date();
  const y = new Date(n.getTime() - DAY);
  if (d.toDateString() === n.toDateString()) return 'heute, ' + fmtTime.format(d);
  if (d.toDateString() === y.toDateString()) return 'gestern, ' + fmtTime.format(d);
  return shortDate(t) + ', ' + fmtTime.format(d);
}

function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('data-')) e.setAttribute(k, v);
    else e[k] = v;
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'i ' + cls);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
function iconBtn(name, title, act, extra = '') {
  return el('button', { class: 'icon ' + extra, title, 'data-act': act }, icon(name));
}

// Chrome liefert ein Weltkugel-Symbol, wenn es kein echtes kennt. Das ersetzen wir durch einen Buchstaben.
const favState = new Map();
let defaultSig = null;
function imgSig(img) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 16, 16);
    return g.getImageData(0, 0, 16, 16).data.join(',');
  } catch { return null; }
}
const defaultReady = new Promise(res => {
  const img = new Image();
  img.onload = () => { defaultSig = imgSig(img); res(); };
  img.onerror = () => res();
  img.crossOrigin = 'anonymous';
  img.src = 'https://icons.duckduckgo.com/ip3/nachlese-standard.invalid.ico';
});
const PALETTE = ['#6366f1', '#0ea5e9', '#14b8a6', '#22c55e', '#eab308', '#f97316', '#ef4444', '#ec4899', '#8b5cf6', '#64748b'];
function feedColor(feed) {
  let h = 0;
  for (const ch of (feed?.url || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
function feedInitial(feed) {
  const t = (feed?.title || '?').replace(/^(the|der|die|das)\s+/i, '').trim();
  return (t[0] || '?').toUpperCase();
}
function letterIcon(feed) {
  const span = el('span', { class: 'fav letter', text: feedInitial(feed) });
  span.style.background = feedColor(feed);
  return span;
}
function feedIcon(feed) {
  if (!feed) return el('span', { class: 'fav' });
  if (favState.get(feed.id) === 'letter') return letterIcon(feed);
  const box = el('span', { class: 'fav' });
  const img = el('img', { src: favicon(feed), alt: '', crossOrigin: 'anonymous', referrerPolicy: 'no-referrer' });
  img.onload = async () => {
    if (favState.has(feed.id)) return;
    await defaultReady;
    const isDefault = defaultSig && imgSig(img) === defaultSig;
    favState.set(feed.id, isDefault ? 'letter' : 'img');
    if (isDefault && box.isConnected) box.replaceWith(letterIcon(feed));
  };
  img.onerror = () => { favState.set(feed.id, 'letter'); if (box.isConnected) box.replaceWith(letterIcon(feed)); };
  box.append(img);
  return box;
}

function favicon(feed) {
  let host = '';
  try { host = new URL(feed.siteUrl || feed.url).hostname; } catch {}
  if (/(^|\.)news\.google\.com$/.test(host)) host = 'news.google.com';
  return 'https://icons.duckduckgo.com/ip3/' + encodeURIComponent(host || 'invalid') + '.ico';
}

let toastTimer;
function toast(text, undo) {
  $('#toast-text').textContent = text;
  const b = $('#toast-undo');
  b.hidden = !undo;
  b.onclick = () => { $('#toast').hidden = true; undo && undo(); };
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, undo ? 8000 : 3500);
}

// ---------- Inhalte sicher anzeigen ----------

const KEEP = new Set('a abbr address article aside b bdi bdo blockquote br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark ol p pre q rp rt ruby s samp section small span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var audio video source picture'.split(' '));
const DROP = new Set('script style noscript object embed applet form input button textarea select option link meta base frame frameset svg math template canvas dialog head title'.split(' '));
const ATTRS = new Set(['href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'controls', 'poster', 'datetime', 'cite', 'width', 'height', 'type', 'preload', 'allowfullscreen']);
const IFRAME_OK = /^https:\/\/(www\.)?(youtube\.com|youtube-nocookie\.com|player\.vimeo\.com|w\.soundcloud\.com|open\.spotify\.com)\//i;

function sanitize(html, base) {
  const doc = new DOMParser().parseFromString('<body>' + (html || '') + '</body>', 'text/html');
  for (const node of [...doc.body.querySelectorAll('*')]) {
    const tag = node.localName;
    if (tag === 'iframe') {
      let src = '';
      try { src = new URL(node.getAttribute('src') || '', base).href; } catch {}
      if (!IFRAME_OK.test(src)) { node.remove(); continue; }
      for (const a of [...node.attributes]) node.removeAttribute(a.name);
      node.setAttribute('src', src);
      node.setAttribute('allowfullscreen', '');
      node.setAttribute('loading', 'lazy');
      node.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups');
      continue;
    }
    if (DROP.has(tag)) { node.remove(); continue; }
    if (!KEEP.has(tag)) { node.replaceWith(...node.childNodes); continue; }
    for (const a of [...node.attributes]) {
      const name = a.name.toLowerCase();
      if (!ATTRS.has(name)) { node.removeAttribute(a.name); continue; }
      if (name === 'href' || name === 'src' || name === 'poster' || name === 'cite') {
        let u;
        try { u = new URL(a.value, base); } catch { node.removeAttribute(a.name); continue; }
        const okData = name === 'src' && tag === 'img' && u.protocol === 'data:' && /^data:image\//i.test(a.value);
        if (!['http:', 'https:', 'mailto:'].includes(u.protocol) && !okData) node.removeAttribute(a.name);
        else node.setAttribute(a.name, okData ? a.value : u.href);
      }
    }
    if (tag === 'img') {
      node.setAttribute('loading', 'lazy');
      node.setAttribute('referrerpolicy', 'no-referrer');
      const w = +node.getAttribute('width'), h = +node.getAttribute('height');
      if (w === 1 && h === 1) node.remove(); // Zählpixel
    }
    if (tag === 'a') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); }
  }
  return doc.body.innerHTML;
}

// ---------- Daten ----------

function addItems(feedId, arr) {
  for (const it of arr || []) {
    it._k = feedId + SEP + it.id;
    state.items.set(it._k, it);
  }
}
function setFeeds(feeds) {
  state.feeds = feeds || [];
  state.feedMap = new Map(state.feeds.map(f => [f.id, f]));
}

function inView(it, v = state.view) {
  const f = state.feedMap.get(it.feedId);
  if (!f) return false;
  switch (v.type) {
    case 'all': return true;
    case 'starred': return it.starred;
    case 'feed': return it.feedId === v.id;
    case 'folder': return f.folder === v.id;
  }
  return false;
}
function passesFilter(it) {
  const q = state.search.trim().toLowerCase();
  const unreadOnly = state.prefs.filter === 'unread' && state.view.type !== 'starred' && !q;
  if (unreadOnly && it.read) return false;
  if (q && !searchText(it).includes(q)) return false;
  return true;
}

// Änderungen an gelesen/markiert: sofort anzeigen, im Hintergrund speichern.
function setFlags(items, flags) {
  const updates = [];
  for (const it of items) {
    let changed = false;
    for (const f in flags) if (it[f] !== flags[f]) { it[f] = flags[f]; changed = true; }
    if (changed) { updates.push({ feedId: it.feedId, id: it.id, ...flags }); syncEntry(it); }
  }
  if (updates.length) {
    send('setItems', { updates }).catch(e => toast('Speichern fehlgeschlagen: ' + e.message));
    scheduleSidebar();
  }
  return updates.length;
}
function markRead(it) {
  if (it && !it.read && !state.keepUnread.has(it._k)) setFlags([it], { read: true });
}
function toggleRead(it) {
  if (!it) return;
  if (it.read) { state.keepUnread.add(it._k); setFlags([it], { read: false }); }
  else { state.keepUnread.delete(it._k); setFlags([it], { read: true }); }
}
function toggleStar(it) { if (it) setFlags([it], { starred: !it.starred }); }

// ---------- Seitenleiste ----------

let sidebarTimer = null;
function scheduleSidebar() {
  if (sidebarTimer) return;
  sidebarTimer = setTimeout(() => { sidebarTimer = null; renderSidebar(); }, 80);
}

function countLabel(n) { return n ? (n > 999 ? '999+' : String(n)) : ''; }

function refreshHidden() {
  const live = [];
  for (const it of state.items.values()) if (state.feedMap.has(it.feedId)) live.push(it);
  state.hidden = nlHidden(live, state.settings);
}

function renderSidebar() {
  refreshHidden();
  syncFilterMenu();
  const counts = new Map();
  let total = 0, starred = 0;
  for (const it of state.items.values()) {
    if (!state.feedMap.has(it.feedId)) continue;
    if (it.starred) starred++;
    if (state.hidden.has(it)) continue;
    if (!it.read) { total++; counts.set(it.feedId, (counts.get(it.feedId) || 0) + 1); }
  }
  const v = state.view;
  for (const li of document.querySelectorAll('.nav-main li')) {
    const type = li.dataset.view;
    li.classList.toggle('active', v.type === type);
    const n = type === 'all' ? total : starred;
    li.querySelector('.count').textContent = countLabel(n);
    li.classList.toggle('unread', type === 'all' && n > 0);
  }
  document.title = total ? `Nachlese (${total})` : 'Nachlese';
  // Ungelesene in der aktuellen Ansicht, direkt am Knopf „Ungelesen“ (auf dem Handy ist die Seitenleiste ja versteckt).
  const v0 = state.view;
  let inThis = 0;
  if (v0.type === 'all') inThis = total;
  else if (v0.type === 'feed') inThis = counts.get(v0.id) || 0;
  else for (const it of state.items.values()) if (!it.read && !state.hidden.has(it) && inView(it)) inThis++;
  const un = $('#unread-n');
  un.textContent = countLabel(inThis);
  un.hidden = !inThis;
  // Zahl auf dem App-Symbol (Android, Computer; iPhone nur mit erlaubten Mitteilungen).
  try { if (navigator.setAppBadge) (total ? navigator.setAppBadge(total) : navigator.clearAppBadge()).catch(() => {}); } catch {}

  const folders = new Map();
  const loose = [];
  for (const f of state.feeds) {
    if (f.folder) { if (!folders.has(f.folder)) folders.set(f.folder, []); folders.get(f.folder).push(f); }
    else loose.push(f);
  }
  const byTitle = (a, b) => a.title.localeCompare(b.title, 'de', { sensitivity: 'base' });
  const feedLi = f => {
    const n = counts.get(f.id) || 0;
    const li = el('li', { class: 'feed' + (n ? ' unread' : '') + (v.type === 'feed' && v.id === f.id ? ' active' : '') });
    const row = el('div', { class: 'row', 'data-type': 'feed', 'data-id': f.id, title: f.error ? 'Problem: ' + f.error : f.title },
      feedIcon(f),
      el('span', { class: 'name', text: f.title }),
      f.error ? el('span', { class: 'err', title: f.error }) : null,
      el('span', { class: 'count', text: countLabel(n) }));
    li.append(row);
    return li;
  };
  const ul = $('#subs');
  ul.textContent = '';
  const names = [...folders.keys()].sort((a, b) => a.localeCompare(b, 'de', { sensitivity: 'base' }));
  for (const name of names) {
    const fs = folders.get(name).sort(byTitle);
    const n = fs.reduce((s, f) => s + (counts.get(f.id) || 0), 0);
    const collapsed = state.prefs.collapsed.includes(name);
    const li = el('li', { class: 'folder' + (collapsed ? ' collapsed' : '') + (n ? ' unread' : '') + (v.type === 'folder' && v.id === name ? ' active' : '') });
    li.append(el('div', { class: 'row', 'data-type': 'folder', 'data-id': name },
      el('span', { class: 'chev-wrap', 'data-toggle': name }, icon('chevron', 'chev')),
      el('span', { class: 'name', text: name }),
      el('span', { class: 'count', text: countLabel(n) })));
    const sub = el('ul');
    for (const f of fs) sub.append(feedLi(f));
    li.append(sub);
    ul.append(li);
  }
  for (const f of loose.sort(byTitle)) ul.append(feedLi(f));
  if (!state.feeds.length) ul.append(el('li', { class: 'empty', text: 'Noch keine Abos.' }));

  const dl = $('#folder-list');
  dl.textContent = '';
  for (const n of names) dl.append(el('option', { value: n }));
  if ($('#dlg-settings').open) renderManage();
}

function setView(v, opts = {}) {
  if (state.panelItem) closePanel();
  setDrawer(false);
  state.view = v;
  localStorage.setItem('nachlese-view', JSON.stringify(v));
  if (!opts.keepSearch) { state.search = ''; $('#search').value = ''; }
  renderSidebar();
  rebuild();
}

function viewTitle() {
  const v = state.view;
  if (v.type === 'starred') return 'Markierte Artikel';
  if (v.type === 'feed') return state.feedMap.get(v.id)?.title || '';
  if (v.type === 'folder') return v.id;
  return 'Alle Artikel';
}

function updateHeader() {
  const v = state.view;
  $('#view-title').textContent = state.search ? `Suche: „${state.search}“ in ${viewTitle()}` : viewTitle();
  const f = v.type === 'feed' ? state.feedMap.get(v.id) : null;
  const site = $('#view-site');
  site.hidden = !(f && f.siteUrl);
  $('#seg-filter').hidden = v.type === 'starred';
  if (f && f.siteUrl) site.href = f.siteUrl;
  const err = $('#view-error');
  err.hidden = !(f && f.error);
  if (f && f.error) err.textContent = '⚠ Beim letzten Abholen gab es ein Problem: ' + f.error + ' · Adresse: ' + f.url;
  $('#feed-menu').hidden = !f;
  for (const b of document.querySelectorAll('#feed-menu [data-act^="disp-"]')) b.classList.toggle('checked', !!f && b.dataset.act === 'disp-' + (f.display || ''));
  $('#folder-menu').hidden = v.type !== 'folder';
}

// ---------- Artikelliste ----------

function rebuild() {
  refreshHidden();
  const list = [];
  state.hiddenInView = 0;
  for (const it of state.items.values()) {
    if (!inView(it) || !passesFilter(it)) continue;
    if (state.hidden.has(it)) { state.hiddenInView++; continue; }
    list.push(it);
  }
  const old = state.prefs.sort === 'old';
  list.sort((a, b) => old ? a.date - b.date : b.date - a.date);
  state.list = list;
  state.rendered = 0;
  state.current = -1;
  state.openKey = null;
  state.pendingNew = 0;
  state.els.clear();
  $('#newbar').hidden = true;
  entries.textContent = '';
  entries.className = state.prefs.mode;
  entries.scrollTop = 0;
  updateHeader();
  if (!list.length) { entries.append(emptyView()); return; }
  wrap = el('div', { class: 'items' });
  entries.append(wrap, el('div', { class: 'end', id: 'end' }));
  if (state.prefs.mode === 'expanded') entries.append(el('div', { class: 'spacer' }));
  renderMore();
}

function renderMore() {
  if (state.rendered >= state.list.length) return false;
  const frag = document.createDocumentFragment();
  const to = Math.min(state.list.length, state.rendered + PAGE);
  for (let i = state.rendered; i < to; i++) frag.append(entryEl(state.list[i]));
  wrap.append(frag);
  state.rendered = to;
  const end = $('#end');
  if (end) {
    end.textContent = state.rendered >= state.list.length
      ? (state.list.length === 1 ? 'Das ist der einzige Artikel hier.' : `Das waren alle ${state.list.length} Artikel.`)
      : 'Weitere Artikel werden geladen …';
    // Freiraum unter dem letzten Artikel, damit auch die letzten Artikel oben aus dem Bild gescrollt
    // und so als gelesen markiert werden können (wie beim Google Reader).
    const done = state.rendered >= state.list.length;
    end.style.minHeight = done && state.settings.markOnScroll ? entries.clientHeight + 'px' : '';
    if (state.rendered >= state.list.length && state.hiddenInView) {
      end.append(el('span', { class: 'hid', text: `${state.hiddenInView} weitere ${state.hiddenInView === 1 ? 'ist' : 'sind'} ausgeblendet (Filter oder doppelt).` }));
    }
  }
  return true;
}

function emptyView() {
  const box = el('div', { class: 'empty-view' });
  if (!state.feeds.length) {
    box.append(el('div', { class: 'big', text: '📰' }), el('h2', { text: 'Willkommen bei Nachlese' }),
      el('p', { text: 'Hier liest du die neuesten Artikel all deiner Lieblingsseiten an einem Ort. Füge zuerst eine Seite hinzu, die du verfolgen möchtest, oder übernimm deine Abo-Liste aus Feedly.' }),
      el('button', { class: 'primary', text: 'Erste Seite abonnieren', onclick: () => openSubscribe() }),
      el('button', { text: 'Abo-Liste importieren', onclick: () => openSettings() }));
  } else if (state.search) {
    box.append(el('h2', { text: 'Keine Treffer' }), el('p', { text: `Für „${state.search}“ habe ich hier nichts gefunden.` }));
  } else if (state.view.type === 'starred') {
    box.append(el('h2', { text: 'Noch keine markierten Artikel' }), el('p', { text: 'Klicke bei einem Artikel auf den Stern (oder drücke s), um ihn hier für später aufzuheben.' }));
  } else if (state.prefs.filter === 'unread') {
    box.append(el('div', { class: 'big', text: '☕' }), el('h2', { text: 'Alles gelesen' }), el('p', { text: 'Hier gibt es gerade nichts Neues.' }),
      el('button', { text: 'Auch gelesene Artikel anzeigen', onclick: () => setFilter('all') }));
  } else {
    box.append(el('h2', { text: 'Noch keine Artikel' }), el('p', { text: 'Sobald es hier etwas Neues gibt, erscheint es automatisch.' }));
  }
  return box;
}

function starBtn(it) {
  return iconBtn('star', 'Merken (s)', 'star', 'star-btn' + (it.starred ? ' on' : ''));
}

function metaLine(it, feed) {
  const meta = el('div', { class: 'e-meta' }, feedIcon(feed),
    el('span', { class: 'src', 'data-act': 'gofeed', text: feed ? feed.title : '' }),
    el('span', { class: 'sep' }),
    el('span', { class: 'when', title: fmtFull.format(new Date(it.date)), text: longDate(it.date) }));
  if (it.author) meta.append(el('span', { class: 'sep' }), el('span', { class: 'by', text: it.author }));
  return meta;
}

// ---------- Ganzen Artikel von der Website holen ----------

const fullCache = new Map();
function isShort(it) {
  if (!it.link || /^https?:\/\/news\.google\.com\//.test(it.link)) return false;
  return plain(it.content).length < 500;
}
function decodeBuf(buf, contentType) {
  let enc = /charset=["']?([\w-]+)/i.exec(contentType || '')?.[1];
  if (!enc) {
    const head = new TextDecoder('latin1').decode(buf.slice(0, 4096));
    enc = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try { return new TextDecoder(enc || 'utf-8').decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); }
}
function loadFull(it) {
  if (fullCache.has(it._k)) return fullCache.get(it._k);
  const job = (async () => {
    const r = await Backend.fulltext(it.link, it.title);
    if (!r || !r.html || plain(r.html).length < plain(it.content).length + 150) throw new Error('kein längerer Text');
    return { html: r.html, url: r.url || it.link };
  })();
  fullCache.set(it._k, job);
  job.catch(() => fullCache.delete(it._k));
  return job;
}
function fullTextRow(it, body, auto) {
  const row = el('div', { class: 'ft-row' });
  const start = () => {
    row.textContent = '';
    row.append(el('span', { class: 'spinner' }), el('span', { text: 'Ganzer Artikel wird geladen …' }));
    loadFull(it).then(r => {
      body.innerHTML = sanitize(r.html, r.url);
      row.remove();
    }, () => {
      row.textContent = '';
      row.append(el('span', { text: 'Den ganzen Artikel kann ich hier nicht anzeigen – lies ihn auf der Website weiter.' }),
        el('a', { href: it.link, target: '_blank', rel: 'noopener noreferrer', text: 'Weiterlesen ↗' }));
    });
  };
  if (auto) start();
  else row.append(el('button', { text: 'Ganzen Artikel laden', onclick: start }));
  return row;
}

function buildArticle(it, container, opts = {}) {
  const feed = state.feedMap.get(it.feedId);
  container.append(metaLine(it, feed));
  const title = el('a', { class: 'e-title', href: it.link || '#', target: '_blank', rel: 'noopener noreferrer', text: it.title || '(ohne Titel)' });
  if (!it.link) title.removeAttribute('href');
  container.append(title);
  const body = el('div', { class: 'e-body' });
  body.innerHTML = sanitize(it.content, it.link || feed?.siteUrl || feed?.url);
  container.append(body);
  if (isShort(it)) container.append(fullTextRow(it, body, !!opts.autoFull));
  const share = 'mailto:?subject=' + encodeURIComponent(it.title || '') + '&body=' + encodeURIComponent((it.title || '') + '\n' + (it.link || ''));
  const actions = el('div', { class: 'e-actions' }, starBtn(it));
  if (it.link) {
    actions.append(
      el('a', { class: 'icon', href: it.link, target: '_blank', rel: 'noopener noreferrer', title: 'Original öffnen (v)' }, icon('external')),
      iconBtn('link', 'Link kopieren (c)', 'copy'),
      el('a', { class: 'icon', href: share, title: 'Per E-Mail teilen' }, icon('mail')));
  }
  actions.append(iconBtn('dot', 'Ungelesen lassen', 'keep', 'keep' + (state.keepUnread.has(it._k) ? ' on' : '')));
  container.append(actions);
}

function cardImage(it) {
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(it.content || ''))) {
    const tag = m[0];
    const src = /\ssrc=["']([^"']+)["']/i.exec(tag)?.[1];
    if (!src) continue;
    const w = +(/\swidth=["']?(\d+)/i.exec(tag)?.[1] || 0), h = +(/\sheight=["']?(\d+)/i.exec(tag)?.[1] || 0);
    if ((w && w < 100) || (h && h < 60)) continue;
    if (/feedburner|pixel|tracking|gravatar|emoji|doubleclick|\/stats?\./i.test(src)) continue;
    try {
      const u = new URL(src.replace(/&amp;/g, '&'), it.link || undefined);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch {}
  }
  return '';
}

function lengthFor(it) {
  const f = state.feedMap.get(it.feedId);
  return (f && f.display) || state.settings.length || 'preview';
}

// Einheitliche Vorschau: Bild, die ersten Zeilen, „Weiterlesen“.
function buildPreview(it, art) {
  const feed = state.feedMap.get(it.feedId);
  art.append(metaLine(it, feed));
  const title = el('a', { class: 'e-title', href: it.link || '#', target: '_blank', rel: 'noopener noreferrer', text: it.title || '(ohne Titel)' });
  if (!it.link) title.removeAttribute('href');
  art.append(title);
  const src = cardImage(it);
  if (src) {
    const img = el('img', { class: 'pv-media', src, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', 'data-act': 'expand' });
    img.onerror = () => img.remove();
    art.append(img);
  }
  const text = plain(it.content);
  if (text) art.append(el('p', { class: 'pv-text', text: text.slice(0, 600) }));
  art.append(el('button', { class: 'pv-more', 'data-act': 'expand', text: 'Weiterlesen' }));
  art.dataset.preview = '1';
}
function expandPreview(it) {
  const art = state.els.get(it._k);
  if (!art || !art.dataset.preview) return false;
  art.textContent = '';
  delete art.dataset.preview;
  buildArticle(it, art, { autoFull: true });
  syncEntry(it);
  markRead(it);
  return true;
}

function cardEl(it, art) {
  const feed = state.feedMap.get(it.feedId);
  const media = el('div', { class: 'c-media' });
  const placeholder = () => {
    media.textContent = '';
    media.classList.add('ph');
    media.style.setProperty('--ph', feedColor(feed));
    media.append(el('span', { class: 'ph-letter', text: feedInitial(feed) }));
  };
  const src = cardImage(it);
  if (src) {
    const img = el('img', { src, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
    img.onerror = placeholder;
    img.onload = () => { if (img.naturalWidth < 100) placeholder(); };
    media.append(img);
  } else placeholder();
  const snip = plain(it.content).slice(0, 260);
  art.classList.add('card');
  art.append(media,
    el('div', { class: 'c-body' },
      el('div', { class: 'c-meta' }, feedIcon(feed), el('span', { class: 'c-src', text: feed ? feed.title : '' }),
        el('span', { class: 'c-date', title: fmtFull.format(new Date(it.date)), text: shortDate(it.date) })),
      el('h3', { class: 'c-title', text: it.title || '(ohne Titel)' }),
      snip ? el('p', { class: 'c-snip', text: snip }) : null),
    starBtn(it));
}

function entryEl(it) {
  const art = el('article', { class: 'entry', 'data-k': it._k });
  if (state.prefs.mode === 'cards') {
    cardEl(it, art);
  } else if (state.prefs.mode === 'expanded') {
    if (lengthFor(it) === 'preview') buildPreview(it, art);
    else buildArticle(it, art);
  } else {
    const feed = state.feedMap.get(it.feedId);
    const snip = plain(it.content).slice(0, 200);
    art.append(el('div', { class: 'line', 'data-act': 'toggle' },
      el('span', { class: 'l-src' }, feedIcon(feed), el('span', { text: feed ? feed.title : '' })),
      el('span', { class: 'l-text' }, el('span', { class: 'l-title', text: it.title || '(ohne Titel)' }),
        snip ? el('span', { class: 'l-snip', text: '  ' + snip }) : null),
      starBtn(it),
      el('span', { class: 'l-date', title: fmtFull.format(new Date(it.date)), text: shortDate(it.date) })));
  }
  state.els.set(it._k, art);
  syncEntry(it);
  return art;
}

function syncEntry(it) {
  const targets = [state.els.get(it._k)];
  if (state.panelItem === it) targets.push(state.panelEl);
  for (const e of targets) if (e) syncEl(e, it);
}
function syncEl(e, it) {
  e.classList.toggle('read', !!it.read);
  e.classList.toggle('starred', !!it.starred);
  for (const b of e.querySelectorAll('.star-btn')) {
    b.classList.toggle('on', !!it.starred);
    b.title = it.starred ? 'Nicht mehr merken (s)' : 'Merken (s)';
  }
  for (const b of e.querySelectorAll('.keep')) {
    const on = state.keepUnread.has(it._k);
    b.classList.toggle('on', on);
    b.title = on ? 'Bleibt ungelesen – klicken zum Aufheben' : 'Ungelesen lassen';
  }
}

function currentItem() { return state.list[state.current]; }

function setCurrent(idx, opts = {}) {
  if (idx < 0 || idx >= state.list.length) return false;
  while (idx >= state.rendered) renderMore();
  const prev = currentItem();
  if (prev) state.els.get(prev._k)?.classList.remove('current');
  state.current = idx;
  const it = state.list[idx];
  const e = state.els.get(it._k);
  e.classList.add('current');
  if (state.prefs.mode === 'cards') {
    if (opts.scroll !== false) e.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (opts.open) openPanel(it);
  } else if (state.prefs.mode === 'list') {
    if (opts.open) openInList(it, true);
    else if (opts.scroll !== false) e.scrollIntoView({ block: 'nearest' });
  } else {
    if (opts.scroll !== false) entries.scrollTop = e.offsetTop;
    markRead(it);
  }
  return true;
}

function openInList(it, forceOpen) {
  const e = state.els.get(it._k);
  if (!e) return;
  const wasOpen = state.openKey === it._k;
  if (state.openKey) {
    const o = state.els.get(state.openKey);
    if (o) { o.classList.remove('open'); o.querySelector('.open-body')?.remove(); }
    state.openKey = null;
  }
  if (wasOpen && !forceOpen) return;
  const body = el('div', { class: 'open-body' });
  buildArticle(it, body);
  e.append(body);
  e.classList.add('open');
  state.openKey = it._k;
  markRead(it);
  syncEntry(it);
  entries.scrollTop = e.offsetTop;
}

function move(delta, open = true) {
  if (!state.list.length) return;
  let idx = state.current === -1 ? (delta > 0 ? 0 : -1) : state.current + delta;
  if (idx < 0 || idx >= state.list.length) return;
  setCurrent(idx, { open: state.prefs.mode === 'expanded' ? false : open });
}

function toggleOpen() {
  const it = currentItem();
  if (!it) { move(1); return; }
  if (state.prefs.mode === 'list') openInList(it);
  else if (state.prefs.mode === 'cards') openPanel(it);
  else if (!expandPreview(it)) window.open(it.link, '_blank', 'noopener');
}

// ---------- Lesefenster (für Kacheln) ----------

function openPanel(it) {
  if (!it) return;
  const content = $('#panel-content');
  content.textContent = '';
  const art = el('article', { class: 'entry', 'data-k': it._k });
  buildArticle(it, art, { autoFull: true });
  content.append(art);
  state.panelItem = it;
  state.panelEl = art;
  $('#panel').hidden = false;
  $('#panel-scroll').scrollTop = 0;
  const idx = state.list.indexOf(it);
  if (idx >= 0 && idx !== state.current) {
    const prev = currentItem();
    if (prev) state.els.get(prev._k)?.classList.remove('current');
    state.current = idx;
    state.els.get(it._k)?.classList.add('current');
    state.els.get(it._k)?.scrollIntoView({ block: 'nearest' });
  }
  markRead(it);
  syncEntry(it);
}
function closePanel() {
  $('#panel').hidden = true;
  state.panelItem = null;
  state.panelEl = null;
  $('#panel-content').textContent = '';
}
$('#panel').addEventListener('click', e => {
  const it = state.panelItem;
  const pact = e.target.closest('[data-pact]')?.dataset.pact;
  if (pact === 'close') { closePanel(); return; }
  if (pact === 'next') { move(1, true); return; }
  if (pact === 'prev') { move(-1, true); return; }
  if (!it) return;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'star') toggleStar(it);
  else if (act === 'copy') copyLink(it);
  else if (act === 'keep') {
    if (!state.keepUnread.has(it._k)) { state.keepUnread.add(it._k); setFlags([it], { read: false }); }
    else state.keepUnread.delete(it._k);
    syncEntry(it);
  } else if (act === 'gofeed') { closePanel(); setView({ type: 'feed', id: it.feedId }); }
});

function markAll(days = 0) {
  const limit = days ? Date.now() - days * DAY : Infinity;
  const q = state.search.trim().toLowerCase();
  const targets = [];
  for (const it of state.items.values()) {
    if (it.read || !inView(it) || it.date >= limit) continue;
    if (q && !searchText(it).includes(q)) continue;
    targets.push(it);
  }
  if (!targets.length) { toast('Hier gibt es nichts mehr zu markieren.'); return; }
  for (const it of targets) state.keepUnread.delete(it._k);
  setFlags(targets, { read: true });
  rebuild();
  toast(`${targets.length} Artikel als gelesen markiert.`, () => {
    setFlags(targets, { read: false });
    rebuild();
  });
}

// Beim Scrollen: aktuellen Artikel bestimmen und als gelesen markieren.
let scrollRaf = 0;
entries.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const top = entries.scrollTop;
    if (entries.scrollHeight - top - entries.clientHeight < 1800) renderMore();
    if (!state.list.length) return;
    if (state.prefs.mode !== 'expanded') {
      // Kacheln und Liste: alles, was oben ganz aus dem Bild gescrollt ist, gilt als gelesen.
      if (!state.settings.markOnScroll) return;
      const edge = entries.getBoundingClientRect().top;
      const toMark = [];
      for (let i = 0; i < state.rendered; i++) {
        const it = state.list[i];
        const r = state.els.get(it._k)?.getBoundingClientRect();
        if (!r) continue;
        if (r.top >= edge) break;
        if (r.bottom <= edge + 2 && !it.read && !state.keepUnread.has(it._k)) toMark.push(it);
      }
      if (toMark.length) setFlags(toMark, { read: true });
      return;
    }
    let idx = -1;
    for (let i = 0; i < state.rendered; i++) {
      const e = state.els.get(state.list[i]._k);
      if (e.offsetTop <= top + 30) idx = i; else break;
    }
    if (idx >= 0 && idx !== state.current) {
      const prev = currentItem();
      if (prev) state.els.get(prev._k)?.classList.remove('current');
      state.current = idx;
      state.els.get(state.list[idx]._k).classList.add('current');
    }
    if (state.settings.markOnScroll && idx >= 0) {
      const toMark = [];
      for (let i = 0; i <= idx; i++) {
        const it = state.list[i];
        if (!it.read && !state.keepUnread.has(it._k)) toMark.push(it);
      }
      if (toMark.length) setFlags(toMark, { read: true });
    }
  });
});

entries.addEventListener('click', e => {
  const art = e.target.closest('.entry');
  if (!art) return;
  const it = state.items.get(art.dataset.k);
  if (!it) return;
  const idx = state.list.indexOf(it);
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'star') { e.stopPropagation(); toggleStar(it); return; }
  if (act === 'copy') { copyLink(it); return; }
  if (act === 'keep') {
    if (!state.keepUnread.has(it._k)) { state.keepUnread.add(it._k); setFlags([it], { read: false }); }
    else { state.keepUnread.delete(it._k); }
    syncEntry(it);
    return;
  }
  if (act === 'gofeed') { setView({ type: 'feed', id: it.feedId }); return; }
  if (act === 'expand') { expandPreview(it); return; }
  if (state.prefs.mode === 'cards') { openPanel(it); return; }
  if (state.prefs.mode === 'list' && act === 'toggle') {
    if (idx >= 0 && idx !== state.current) {
      const prev = currentItem();
      if (prev) state.els.get(prev._k)?.classList.remove('current');
      state.current = idx;
      art.classList.add('current');
    }
    openInList(it);
    return;
  }
  if (state.prefs.mode === 'expanded' && idx >= 0 && idx !== state.current) {
    setCurrent(idx, { scroll: false });
  }
  if (e.target.closest('a[href]')) markRead(it);
});

function copyLink(it) {
  if (!it?.link) return;
  navigator.clipboard.writeText(it.link).then(() => toast('Link kopiert.'), () => toast('Kopieren hat nicht geklappt.'));
}

// ---------- Werkzeugleiste ----------

function setFilter(v) { state.prefs.filter = v; savePrefs(); syncToolbar(); rebuild(); }
function syncToolbar() {
  for (const b of document.querySelectorAll('#seg-filter button')) b.classList.toggle('on', b.dataset.f === state.prefs.filter);
  for (const b of document.querySelectorAll('#seg-view button')) b.classList.toggle('on', b.dataset.v === state.prefs.mode);
  const sb = $('#btn-sort');
  sb.classList.toggle('old', state.prefs.sort === 'old');
  sb.title = state.prefs.sort === 'old' ? 'Älteste zuerst – klicken für neueste zuerst' : 'Neueste zuerst – klicken für älteste zuerst';
}
function setMode(m) {
  state.prefs.mode = m; savePrefs();
  syncToolbar();
  rebuild();
}
function setSidebar(on) {
  if (MOBILE.matches) { setDrawer(on); return; }
  state.prefs.sidebar = on; savePrefs();
  document.body.classList.toggle('no-sidebar', !on);
}
function setDrawer(on) { document.body.classList.toggle('drawer-open', !!on); }
$('#scrim').addEventListener('click', () => setDrawer(false));
$('#btn-menu').addEventListener('click', () => setDrawer(!document.body.classList.contains('drawer-open')));

for (const b of document.querySelectorAll('#seg-filter button')) b.addEventListener('click', () => setFilter(b.dataset.f));
$('#btn-sort').addEventListener('click', () => { state.prefs.sort = state.prefs.sort === 'old' ? 'new' : 'old'; savePrefs(); syncToolbar(); rebuild(); });
for (const b of document.querySelectorAll('#seg-view button')) b.addEventListener('click', () => setMode(b.dataset.v));
$('#btn-refresh').addEventListener('click', refresh);
for (const b of document.querySelectorAll('#markall-menu [data-age]')) b.addEventListener('click', () => { $('#markall-menu').open = false; markAll(+b.dataset.age); });
$('#btn-sidebar').addEventListener('click', () => setSidebar(!state.prefs.sidebar));
$('#newbar').addEventListener('click', () => rebuild());

let searchTimer;
$('#search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.search = e.target.value; rebuild(); }, 200);
});

document.addEventListener('click', e => {
  if (!e.target.isConnected) return; // Element wurde gerade neu gezeichnet – Menü offen lassen
  for (const d of document.querySelectorAll('details.menu[open]')) if (!d.contains(e.target)) d.open = false;
});

function refresh() {
  setRefreshing(true);
  send('refreshAll').catch(e => toast(e.message));
}
function setRefreshing(on) {
  const b = $('#btn-refresh');
  b.classList.toggle('spin', on);
  b.title = on ? 'Wird aktualisiert …' : 'Aktualisieren (r)';
}

// Feed- und Ordner-Menü
$('#feed-menu').addEventListener('click', async e => {
  const act = e.target.dataset.act;
  if (!act) return;
  $('#feed-menu').open = false;
  const f = state.feedMap.get(state.view.id);
  if (!f) return;
  try {
    if (act === 'rename') {
      const t = prompt('Neuer Name für diesen Feed:', f.title);
      if (t && t.trim()) await send('updateFeed', { id: f.id, title: t });
    } else if (act === 'move') {
      const names = [...new Set(state.feeds.map(x => x.folder).filter(Boolean))];
      const t = prompt('In welchen Ordner? (leer lassen = kein Ordner)' + (names.length ? '\nVorhandene Ordner: ' + names.join(', ') : ''), f.folder || '');
      if (t !== null) await send('updateFeed', { id: f.id, folder: t });
    } else if (act.startsWith('disp-')) {
      f.display = act.slice(5);
      updateHeader();
      rebuild();
      if (state.prefs.mode !== 'expanded') toast('Das gilt für die Artikel-Ansicht (Symbol ganz rechts oben, Taste 3).');
      await send('updateFeed', { id: f.id, display: f.display });
    } else if (act === 'refresh') {
      await send('refreshFeed', { id: f.id });
      toast('Feed wurde aktualisiert.');
    } else if (act === 'unsub') {
      if (confirm(`„${f.title}“ wirklich abbestellen? Die markierten Artikel dieses Feeds gehen dabei auch verloren.`)) {
        await send('unsubscribe', { id: f.id });
        setView({ type: 'all' });
        toast(`„${f.title}“ abbestellt.`);
      }
    }
  } catch (err) { toast(err.message); }
});
$('#folder-menu').addEventListener('click', async e => {
  const act = e.target.dataset.act;
  if (!act) return;
  $('#folder-menu').open = false;
  const name = state.view.id;
  try {
    if (act === 'rename-folder') {
      const t = prompt('Neuer Name für den Ordner:', name);
      if (t && t.trim() && t.trim() !== name) {
        await send('renameFolder', { from: name, to: t.trim() });
        setView({ type: 'folder', id: t.trim() });
      }
    } else if (act === 'delete-folder') {
      if (confirm(`Ordner „${name}“ auflösen? Die Feeds darin bleiben abonniert, nur ohne Ordner.`)) {
        await send('renameFolder', { from: name, to: '' });
        setView({ type: 'all' });
      }
    }
  } catch (err) { toast(err.message); }
});

// Seitenleiste anklicken
$('#sidebar').addEventListener('click', e => {
  const main = e.target.closest('.nav-main li');
  if (main) { setView({ type: main.dataset.view }); return; }
  const tog = e.target.closest('[data-toggle]');
  if (tog) {
    const name = tog.dataset.toggle;
    const c = state.prefs.collapsed;
    const i = c.indexOf(name);
    if (i >= 0) c.splice(i, 1); else c.push(name);
    savePrefs();
    renderSidebar();
    return;
  }
  const row = e.target.closest('.row[data-type]');
  if (row) setView({ type: row.dataset.type, id: row.dataset.id });
});

function navTargets() {
  const out = [{ type: 'all' }, { type: 'starred' }];
  for (const row of document.querySelectorAll('#subs .row[data-type]')) {
    if (row.closest('.folder.collapsed') && row.dataset.type === 'feed') continue;
    out.push({ type: row.dataset.type, id: row.dataset.id });
  }
  return out;
}
function moveFeed(delta) {
  const t = navTargets();
  const i = t.findIndex(x => x.type === state.view.type && x.id === state.view.id);
  const n = t[i + delta];
  if (n) setView(n);
}

// ---------- Abonnieren ----------

const SUGGESTIONS = [
  ['tagesschau', 'Nachrichten', 'https://www.tagesschau.de/index~rss2.xml'],
  ['SPIEGEL Schlagzeilen', 'Nachrichten', 'https://www.spiegel.de/schlagzeilen/index.rss'],
  ['ZEIT ONLINE', 'Nachrichten', 'https://newsfeed.zeit.de/index'],
  ['heise online', 'Technik', 'https://www.heise.de/rss/heise-atom.xml'],
  ['Golem.de', 'Technik', 'https://rss.golem.de/rss.php?feed=RSS2.0'],
  ['t3n', 'Technik', 'https://t3n.de/rss.xml'],
];

let subMode = 'site';
function setSubMode(m) {
  subMode = m;
  for (const b of document.querySelectorAll('#sub-tabs button')) b.classList.toggle('on', b.dataset.m === m);
  const topic = m === 'topic';
  $('#sub-hint').innerHTML = topic
    ? 'Schreib ein Thema, das dich interessiert. Du bekommst dann laufend passende Nachrichten aus <b>Google News</b>.'
    : 'Gib die Adresse einer Website ein, zum Beispiel <b>tagesschau.de</b>. Den Feed suche ich dann selbst.';
  $('#sub-label').textContent = topic ? 'Thema' : 'Adresse';
  $('#sub-url').placeholder = topic ? 'z. B. Onlinehandel' : 'https://…';
  $('#sub-go').textContent = topic ? 'Thema verfolgen' : 'Abonnieren';
  const folder = $('#sub-folder');
  if (topic && !folder.value) folder.value = 'Themen';
  if (!topic && folder.value === 'Themen') folder.value = state.view.type === 'folder' ? state.view.id : '';
  $('#suggestions').hidden = topic || state.feeds.length >= 8 || !$('#sugg-list').children.length;
  $('#sub-status').textContent = '';
  $('#sub-url').focus();
}
for (const b of document.querySelectorAll('#sub-tabs button')) b.addEventListener('click', () => setSubMode(b.dataset.m));

function openSubscribe(prefill = '') {
  const d = $('#dlg-subscribe');
  $('#sub-url').value = prefill;
  $('#sub-folder').value = state.view.type === 'folder' ? state.view.id : '';
  $('#sub-status').textContent = '';
  $('#sub-status').className = 'status';
  $('#sub-go').disabled = false;
  const have = new Set(state.feeds.map(f => f.url));
  const ul = $('#sugg-list');
  ul.textContent = '';
  for (const [name, cat, url] of SUGGESTIONS) {
    if (have.has(url)) continue;
    ul.append(el('li', {}, el('span', {}, name + ' ', el('small', { text: '· ' + cat })),
      el('button', { type: 'button', text: '+ Abonnieren', onclick: (ev) => quickSub(ev.target, url, cat) })));
  }
  d.showModal();
  setSubMode('site');
}

async function quickSub(btn, url, folder) {
  btn.disabled = true;
  btn.textContent = 'Moment …';
  try {
    await send('subscribe', { url, folder });
    btn.textContent = '✓ Abonniert';
  } catch (e) {
    btn.textContent = 'Klappt gerade nicht';
    btn.title = e.message;
  }
}

$('#form-subscribe').addEventListener('submit', async e => {
  e.preventDefault();
  const st = $('#sub-status');
  st.className = 'status';
  const topic = subMode === 'topic';
  const q = $('#sub-url').value.trim();
  st.textContent = topic ? 'Ich suche Nachrichten zu diesem Thema …' : 'Ich suche den Feed … das kann ein paar Sekunden dauern.';
  $('#sub-go').disabled = true;
  try {
    const msg = topic
      ? { url: 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=de&gl=DE&ceid=DE:de', title: q, folder: $('#sub-folder').value }
      : { url: q, folder: $('#sub-folder').value };
    const feed = await send('subscribe', msg);
    $('#dlg-subscribe').close();
    await waitFor(() => state.feedMap.has(feed.id));
    setView({ type: 'feed', id: feed.id });
    if (!feed.existing) toast(topic ? `Thema „${feed.title}“ wird jetzt verfolgt.` : `„${feed.title}“ abonniert.`);
    else if (feed.error) toast(`Den Feed „${feed.title}“ hast du schon. Er hat aber gerade ein Problem (siehe oben).`);
    else toast(`Den Feed „${feed.title}“ hattest du schon. Ich habe ihn gerade neu abgeholt.`);
  } catch (err) {
    st.className = 'status err';
    st.textContent = err.message;
  } finally {
    $('#sub-go').disabled = false;
  }
});

function waitFor(cond, ms = 3000) {
  return new Promise(res => {
    const start = Date.now();
    (function check() { if (cond() || Date.now() - start > ms) res(); else setTimeout(check, 50); })();
  });
}

for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', e => { if (e.target === d) d.close(); });
$('#btn-subscribe').addEventListener('click', () => openSubscribe());
$('#btn-help').addEventListener('click', () => $('#dlg-help').showModal());
$('#btn-settings').addEventListener('click', () => openSettings());
$('#btn-manage').addEventListener('click', () => openSettings());

// ---------- Einstellungen ----------

function openSettings() {
  const s = state.settings;
  $('#set-refresh').value = String(s.refreshMinutes);
  $('#set-markscroll').checked = !!s.markOnScroll;
  $('#set-max').value = String(s.maxItemsPerFeed);
  $('#set-length').value = s.length || 'preview';
  $('#opml-status').textContent = '';
  $('#account-email').textContent = Backend.user?.email || '';
  renderManage();
  $('#dlg-settings').showModal();
}
function saveSetting(obj) { send('saveSettings', { settings: obj }).catch(e => toast(e.message)); }
$('#set-refresh').addEventListener('change', e => saveSetting({ refreshMinutes: +e.target.value }));
$('#set-markscroll').addEventListener('change', e => saveSetting({ markOnScroll: e.target.checked }));
$('#set-max').addEventListener('change', e => saveSetting({ maxItemsPerFeed: +e.target.value }));
$('#set-length').addEventListener('change', e => { state.settings.length = e.target.value; rebuild(); saveSetting({ length: e.target.value }); });

function renderManage() {
  const body = $('#manage-body');
  if (body.contains(document.activeElement) && document.activeElement.matches('input')) return; // nicht beim Tippen stören
  body.textContent = '';
  $('#manage-count').textContent = state.feeds.length;
  const feeds = [...state.feeds].sort((a, b) => (a.folder || '￿').localeCompare(b.folder || '￿', 'de') || a.title.localeCompare(b.title, 'de'));
  for (const f of feeds) {
    const title = el('input', { value: f.title, title: f.url });
    title.addEventListener('change', () => send('updateFeed', { id: f.id, title: title.value }).catch(e => toast(e.message)));
    const folder = el('input', { value: f.folder || '', placeholder: '–' });
    folder.setAttribute('list', 'folder-list');
    folder.addEventListener('change', () => send('updateFeed', { id: f.id, folder: folder.value }).catch(e => toast(e.message)));
    const status = f.error ? '⚠ ' + f.error : (f.lastFetched ? 'OK · ' + shortDate(f.lastFetched) : 'wird abgeholt …');
    const del = el('button', { class: 'ghost danger', text: 'Abbestellen' });
    del.addEventListener('click', async () => {
      if (!confirm(`„${f.title}“ wirklich abbestellen?`)) return;
      await send('unsubscribe', { id: f.id }).catch(e => toast(e.message));
    });
    body.append(el('tr', {},
      el('td', {}, title), el('td', {}, folder),
      el('td', { class: 'st' + (f.error ? ' err' : ''), text: status, title: f.url + (f.error ? '\n' + f.error : '') }),
      el('td', {}, del)));
  }
}

// OPML-Import und -Export
$('#opml-file').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const st = $('#opml-status');
  try {
    const doc = new DOMParser().parseFromString(await file.text(), 'text/xml');
    if (doc.querySelector('parsererror')) throw new Error('Die Datei konnte ich nicht lesen.');
    const list = [];
    for (const o of doc.querySelectorAll('outline')) {
      const url = o.getAttribute('xmlUrl') || o.getAttribute('xmlurl');
      if (!url) continue;
      let folder = '';
      for (let p = o.parentElement; p && p.localName === 'outline'; p = p.parentElement) {
        if (!p.getAttribute('xmlUrl')) { folder = p.getAttribute('title') || p.getAttribute('text') || ''; break; }
      }
      list.push({ url, title: o.getAttribute('title') || o.getAttribute('text') || '', folder });
    }
    if (!list.length) throw new Error('In der Datei habe ich keine Abos gefunden.');
    const n = await send('importFeeds', { feeds: list });
    st.className = 'status ok';
    st.textContent = n ? `${n} neue Abos übernommen. Die Artikel werden jetzt im Hintergrund abgeholt.` : 'Alle Abos aus der Datei hattest du schon.';
  } catch (err) {
    st.className = 'status err';
    st.textContent = err.message;
  }
});

function xmlEsc(s) { return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c])); }
$('#btn-export').addEventListener('click', () => {
  const folders = new Map();
  for (const f of state.feeds) {
    if (!folders.has(f.folder || '')) folders.set(f.folder || '', []);
    folders.get(f.folder || '').push(f);
  }
  const line = f => `<outline type="rss" text="${xmlEsc(f.title)}" title="${xmlEsc(f.title)}" xmlUrl="${xmlEsc(f.url)}"${f.siteUrl ? ` htmlUrl="${xmlEsc(f.siteUrl)}"` : ''}/>`;
  let body = '';
  for (const [name, fs] of folders) {
    if (!name) { body += fs.map(f => '    ' + line(f)).join('\n') + '\n'; continue; }
    body += `    <outline text="${xmlEsc(name)}" title="${xmlEsc(name)}">\n` + fs.map(f => '      ' + line(f)).join('\n') + '\n    </outline>\n';
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="1.0">\n  <head><title>Nachlese-Abos</title></head>\n  <body>\n${body}  </body>\n</opml>\n`;
  const a = el('a', { href: URL.createObjectURL(new Blob([xml], { type: 'text/x-opml' })), download: 'nachlese-abos.opml' });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
});

// ---------- Tastatur ----------

let gPending = false;
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return;
  const t = e.target;
  if (t.matches && t.matches('input, textarea, select')) {
    if (e.key === 'Escape') t.blur();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  if (gPending) {
    gPending = false;
    if (k === 'a') setView({ type: 'all' });
    else if (k === 's') setView({ type: 'starred' });
    e.preventDefault();
    return;
  }
  const it = currentItem();
  let handled = true;
  switch (k) {
    case 'j': move(1, true); break;
    case 'k': move(-1, true); break;
    case 'n': move(1, false); break;
    case 'p': move(-1, false); break;
    case 'o': case 'Enter': toggleOpen(); break;
    case 's': toggleStar(it); break;
    case 'm': toggleRead(it); break;
    case 'v': if (it?.link) { window.open(it.link, '_blank', 'noopener'); markRead(it); } break;
    case 'c': copyLink(it); break;
    case 'A': markAll(0); break;
    case 'r': refresh(); break;
    case 'a': openSubscribe(); break;
    case '/': $('#search').focus(); break;
    case 'g': gPending = true; break;
    case 'J': moveFeed(1); break;
    case 'K': moveFeed(-1); break;
    case '1': setMode('cards'); break;
    case '2': setMode('list'); break;
    case '3': setMode('expanded'); break;
    case 'u': setSidebar(!state.prefs.sidebar); break;
    case '?': $('#dlg-help').showModal(); break;
    case ' ': {
      const sc = state.panelItem ? $('#panel-scroll') : entries;
      sc.scrollBy({ top: (e.shiftKey ? -1 : 1) * sc.clientHeight * 0.85 });
      break;
    }
    case 'Escape': if (state.panelItem) closePanel(); else if (state.openKey && it) openInList(it); break;
    default: handled = false;
  }
  if (handled) e.preventDefault();
});

// ---------- Änderungen aus dem Hintergrund ----------

Backend.onChange((changes, area) => {
  if (area !== 'local') return;
  let sidebar = false, removed = false, filtersChanged = false;
  const freshItems = [];
  for (const [key, { newValue }] of Object.entries(changes)) {
    if (key === 'feeds') {
      setFeeds(newValue);
      sidebar = true;
      const v = state.view;
      if ((v.type === 'feed' && !state.feedMap.has(v.id)) || (v.type === 'folder' && !state.feeds.some(f => f.folder === v.id))) {
        state.view = { type: 'all' };
        removed = true;
      } else updateHeader();
    } else if (key === 'settings') {
      const before = JSON.stringify([state.settings.mutes, state.settings.dedupe, state.settings.length]);
      state.settings = { ...DEFAULT_SETTINGS, ...(newValue || {}) };
      if (JSON.stringify([state.settings.mutes, state.settings.dedupe, state.settings.length]) !== before) { sidebar = true; filtersChanged = true; }
    } else if (key === 'refreshing') {
      setRefreshing(!!newValue);
    } else if (key.startsWith('items:')) {
      const feedId = key.slice(6);
      const seen = new Set();
      for (const it of newValue || []) {
        const k = feedId + SEP + it.id;
        seen.add(k);
        const ex = state.items.get(k);
        if (ex) {
          if (ex.content !== it.content || ex.title !== it.title) { ex.content = it.content; ex.title = it.title; ex.link = it.link; ex.author = it.author; ex._s = null; fullCache.delete(ex._k); }
          if (ex.read !== it.read || ex.starred !== it.starred) { ex.read = it.read; ex.starred = it.starred; syncEntry(ex); }
        } else {
          it._k = k;
          state.items.set(k, it);
          if (inView(it) && passesFilter(it)) freshItems.push(it);
        }
      }
      for (const [k, it] of state.items) {
        if (it.feedId === feedId && !seen.has(k)) { state.items.delete(k); if (state.els.has(k)) removed = true; }
      }
      sidebar = true;
    }
  }
  if (sidebar) scheduleSidebar();
  if (removed || filtersChanged) { rebuild(); return; }
  let fresh = 0;
  if (freshItems.length) { refreshHidden(); fresh = freshItems.filter(it => !state.hidden.has(it)).length; }
  if (fresh) {
    // Direkt anzeigen, wenn man ganz oben steht oder hier schon alles gelesen hat (nichts geht verloren).
    // Nur wenn man gerade mitten im Lesen ist, erscheint stattdessen der Hinweis „↑ neue Artikel“.
    const allRead = !state.list.some(it => !it.read);
    if (!state.list.length || allRead || (state.current === -1 && entries.scrollTop < 5)) rebuild();
    else {
      state.pendingNew += fresh;
      const nb = $('#newbar');
      nb.textContent = `↑ ${state.pendingNew} ${state.pendingNew === 1 ? 'neuer Artikel' : 'neue Artikel'}`;
      nb.hidden = false;
    }
  }
});

// ---------- Ausblenden (Filter) ----------

const MUTE_SUGGESTIONS = ['Anzeige', 'Gewinnspiel', 'Sponsored', 'Werbung', 'Podcast'];

function saveMutes(mutes) {
  state.settings.mutes = mutes;
  renderSidebar();
  rebuild();
  send('saveSettings', { settings: { mutes } }).catch(e => toast(e.message));
}
function addMute(word) {
  const w = String(word || '').trim();
  if (!w) return;
  const mutes = state.settings.mutes || [];
  if (mutes.some(m => m.toLowerCase() === w.toLowerCase())) return;
  saveMutes([...mutes, w]);
}
function syncFilterMenu() {
  const mutes = state.settings.mutes || [];
  const chips = $('#mute-chips');
  chips.textContent = '';
  for (const m of mutes) {
    const x = el('button', { title: `„${m}“ wieder anzeigen` }, icon('x'));
    x.addEventListener('click', ev => { ev.stopPropagation(); saveMutes(mutes.filter(y => y !== m)); });
    chips.append(el('span', { class: 'chip' }, el('span', { text: m }), x));
  }
  const sug = $('#mute-suggest');
  sug.textContent = '';
  for (const w of MUTE_SUGGESTIONS) {
    if (mutes.some(m => m.toLowerCase() === w.toLowerCase())) continue;
    sug.append(el('button', { text: '+ ' + w, title: `Artikel mit „${w}“ ausblenden`, onclick: () => addMute(w) }));
  }
  $('#set-dedupe').checked = state.settings.dedupe !== false;
  const b = $('#filter-badge');
  b.hidden = !mutes.length;
  b.textContent = mutes.length;
}
$('#mute-input').addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ',') {
    e.preventDefault();
    addMute(e.target.value);
    e.target.value = '';
  }
});
$('#set-dedupe').addEventListener('change', e => {
  state.settings.dedupe = e.target.checked;
  renderSidebar();
  rebuild();
  send('saveSettings', { settings: { dedupe: e.target.checked } }).catch(err => toast(err.message));
});

// ---------- Start ----------

function handleHash() {
  const m = /^#subscribe=(.*)$/.exec(location.hash);
  if (!m) return;
  history.replaceState(null, '', location.pathname);
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  openSubscribe(decodeURIComponent(m[1]));
}
window.addEventListener('hashchange', handleHash);

async function init() {
  loadPrefs();
  syncToolbar();
  document.body.classList.toggle('no-sidebar', !state.prefs.sidebar);

  const all = await Backend.start();
  setFeeds(all.feeds);
  state.settings = { ...DEFAULT_SETTINGS, ...(all.settings || {}) };
  for (const k in all) if (k.startsWith('items:')) addItems(k.slice(6), all[k]);
  setRefreshing(!!all.refreshing);

  try {
    const v = JSON.parse(localStorage.getItem('nachlese-view') || 'null');
    if (v && (v.type === 'all' || v.type === 'starred' || (v.type === 'feed' && state.feedMap.has(v.id)) || (v.type === 'folder' && state.feeds.some(f => f.folder === v.id)))) state.view = v;
  } catch {}
  // Beim Start immer „Ungelesen“, sobald es in der Ansicht etwas Ungelesenes gibt.
  refreshHidden();
  if (state.prefs.filter !== 'unread' && [...state.items.values()].some(it => !it.read && inView(it) && !state.hidden.has(it))) {
    state.prefs.filter = 'unread';
    savePrefs();
    syncToolbar();
  }
  renderSidebar();
  rebuild();
  handleHash();
}
