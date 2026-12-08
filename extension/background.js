// Nachlese – Hintergrund-Dienst: holt Feeds ab, speichert Artikel, zeigt die Zahl am Symbol.

importScripts('shared.js');
const S = chrome.storage.local;
const DEFAULT_SETTINGS = NL_DEFAULTS;
const itemsKey = id => 'items:' + id;

// Alle Schreibvorgänge laufen nacheinander, damit nichts verloren geht.
let queue = Promise.resolve();
function locked(fn) {
  const run = queue.then(() => fn());
  queue = run.catch(() => {});
  return run;
}

async function getFeeds() { return (await S.get('feeds')).feeds || []; }
async function getSettings() { return { ...DEFAULT_SETTINGS, ...((await S.get('settings')).settings || {}) }; }

function newFeed(url, title, folder) {
  let host = url;
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch {}
  return { id: crypto.randomUUID(), url, title: title || host, siteUrl: '', folder: folder || '', titleCustom: false,
    etag: null, lastModified: null, lastFetched: 0, error: null, addedAt: Date.now() };
}

function normalizeUrl(input) {
  let u = String(input || '').trim();
  if (!u) throw new Error('Bitte gib eine Adresse ein.');
  u = u.replace(/^feed:\/\//i, 'https://').replace(/^feed:/i, '');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try { return new URL(u).href; } catch { throw new Error('Das sieht nicht wie eine Internetadresse aus.'); }
}

// ---------- Abholen ----------

function decode(buf, contentType) {
  let enc = /charset=["']?([\w-]+)/i.exec(contentType || '')?.[1];
  if (!enc) {
    const head = new TextDecoder('latin1').decode(buf.slice(0, 2048));
    enc = /<\?xml[^>]+encoding=["']([\w-]+)["']/i.exec(head)?.[1] || /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try { return new TextDecoder(enc || 'utf-8').decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); }
}

async function fetchText(url, feed, timeoutMs = 20000) {
  const headers = { Accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.8, */*;q=0.5' };
  if (feed?.etag) headers['If-None-Match'] = feed.etag;
  if (feed?.lastModified) headers['If-Modified-Since'] = feed.lastModified;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal, cache: 'no-store', credentials: 'omit', redirect: 'follow' });
    if (res.status === 304) return { notModified: true };
    if (!res.ok) throw new Error(res.status === 404 ? 'Adresse nicht gefunden (404)' : 'Server antwortet mit Fehler ' + res.status);
    const buf = await res.arrayBuffer();
    return { text: decode(buf, res.headers.get('content-type')), finalUrl: res.url || url,
      etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Zeitüberschreitung – die Seite hat nicht geantwortet');
    if (e instanceof TypeError) throw new Error('Seite nicht erreichbar');
    throw e;
  } finally { clearTimeout(timer); }
}

let creatingOffscreen = null;
async function ensureOffscreen() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (ctx.length) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['DOM_PARSER'], justification: 'RSS- und Atom-Feeds auslesen' })
      .catch(e => { if (!/single offscreen/i.test(e.message)) throw e; })
      .finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
}

async function parse(kind, text, baseUrl) {
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', kind, text, baseUrl });
  if (!r) throw new Error('Feed konnte nicht gelesen werden');
  if (r.error) throw new Error(r.error);
  return r;
}

function itemId(it) { return it.guid || it.link || ((it.title || '') + '|' + (it.date || '')); }

function mergeItems(feedId, existing, incoming, max) {
  const byId = new Map(existing.map(i => [i.id, i]));
  const now = Date.now();
  let added = 0;
  incoming.forEach((it, idx) => {
    const id = itemId(it);
    if (!id || id === '|') return;
    const old = byId.get(id);
    if (old) {
      if (it.title) old.title = it.title;
      if (it.content) old.content = it.content;
      if (it.link) old.link = it.link;
    } else {
      added++;
      byId.set(id, { id, feedId, title: it.title || '(ohne Titel)', link: it.link || '', author: it.author || '',
        content: it.content || '', date: Math.min(it.date || now - idx, now + 60000), added: now, read: false, starred: false });
    }
  });
  let list = [...byId.values()].sort((a, b) => b.date - a.date);
  if (list.length > max) list = list.slice(0, max).concat(list.slice(max).filter(i => i.starred));
  return { list, added };
}

const CANDIDATE_PATHS = ['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml', '/feed/'];

async function findFeed(url) {
  const r = await fetchText(url);
  const p = await parse('feed', r.text, r.finalUrl);
  if (p.isFeed) return { url, r, p };
  const d = await parse('discover', r.text, r.finalUrl);
  let candidates = d.feeds.map(f => f.url);
  if (!candidates.length) {
    const origin = new URL(r.finalUrl).origin;
    candidates = CANDIDATE_PATHS.map(x => origin + x);
  }
  for (const c of candidates.slice(0, 8)) {
    try {
      const r2 = await fetchText(c, null, 10000);
      const p2 = await parse('feed', r2.text, r2.finalUrl);
      if (p2.isFeed) return { url: c, r: r2, p: p2 };
    } catch {}
  }
  throw new Error('Auf dieser Seite habe ich keinen Feed gefunden.');
}

async function subscribe(input, folder, title) {
  const url = normalizeUrl(input);
  const known = (await getFeeds()).find(f => f.url === url);
  if (known) return showExisting(known.id);
  const found = await findFeed(url);
  const settings = await getSettings();
  const feed = await locked(async () => {
    const feeds = await getFeeds();
    const dup = feeds.find(f => f.url === found.url);
    if (dup) return { dupId: dup.id };
    const f = newFeed(found.url, title || found.p.title, folder);
    if (title) f.titleCustom = true;
    f.siteUrl = found.p.link || '';
    f.etag = found.r.etag || null;
    f.lastModified = found.r.lastModified || null;
    f.lastFetched = Date.now();
    feeds.push(f);
    const { list } = mergeItems(f.id, [], found.p.items, settings.maxItemsPerFeed);
    await S.set({ feeds, [itemsKey(f.id)]: list });
    return f;
  });
  if (feed.dupId) return showExisting(feed.dupId);
  pushSync();
  scheduleBadge();
  return feed;
}

// Feed ist schon abonniert: nicht blockieren, sondern neu abholen und anzeigen.
async function showExisting(feedId) {
  await refreshOne(feedId);
  scheduleBadge();
  const f = (await getFeeds()).find(x => x.id === feedId);
  return { ...f, existing: true };
}

async function refreshOne(feedId) {
  const feed = (await getFeeds()).find(f => f.id === feedId);
  if (!feed) return;
  let result = null, error = null;
  try {
    const r = await fetchText(feed.url, feed);
    if (!r.notModified) {
      const p = await parse('feed', r.text, r.finalUrl);
      if (!p.isFeed) throw new Error('Unter dieser Adresse ist kein Feed mehr');
      result = { r, p };
    }
  } catch (e) { error = e.message || String(e); }
  const settings = await getSettings();
  await locked(async () => {
    const feeds = await getFeeds();
    const f = feeds.find(x => x.id === feedId);
    if (!f) return;
    f.lastFetched = Date.now();
    f.error = error;
    const changes = { feeds };
    if (result) {
      f.etag = result.r.etag || null;
      f.lastModified = result.r.lastModified || null;
      if (!f.titleCustom && result.p.title) f.title = result.p.title;
      if (result.p.link) f.siteUrl = result.p.link;
      const key = itemsKey(feedId);
      const existing = (await S.get(key))[key] || [];
      const { list, added } = mergeItems(feedId, existing, result.p.items, settings.maxItemsPerFeed);
      if (added) changes[key] = list;
    }
    await S.set(changes);
  });
}

let refreshing = null;
function refreshAll() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    await S.set({ refreshing: true });
    try {
      const feeds = await getFeeds();
      let i = 0;
      const worker = async () => { while (i < feeds.length) { const f = feeds[i++]; await refreshOne(f.id).catch(() => {}); } };
      await Promise.all(Array.from({ length: Math.min(6, feeds.length) }, worker));
    } finally {
      await S.set({ refreshing: false, lastRefresh: Date.now() });
      scheduleBadge();
    }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// ---------- Zahl am Symbol ----------

let badgeTimer = null;
function scheduleBadge() {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(updateBadge, 400);
}
async function updateBadge() {
  const all = await S.get(null);
  const ids = new Set((all.feeds || []).map(f => f.id));
  const items = [];
  for (const k in all) if (k.startsWith('items:') && ids.has(k.slice(6))) items.push(...all[k]);
  const hidden = nlHidden(items, { ...NL_DEFAULTS, ...(all.settings || {}) });
  let n = 0;
  for (const it of items) if (!it.read && !hidden.has(it)) n++;
  await chrome.action.setBadgeBackgroundColor({ color: '#d0452f' });
  await chrome.action.setBadgeText({ text: n ? (n > 999 ? '999+' : String(n)) : '' });
}

// ---------- Abgleich der Abos über dein Google-Konto (Chrome-Synchronisierung) ----------

const SYNC_CHUNK = 2000;
async function pushSync() {
  try {
    const feeds = await getFeeds();
    const data = JSON.stringify(feeds.map(f => [f.url, f.title, f.folder || '', f.titleCustom ? 1 : 0]));
    const chunks = [];
    for (let i = 0; i < data.length; i += SYNC_CHUNK) chunks.push(data.slice(i, i + SYNC_CHUNK));
    const stamp = Date.now();
    const obj = { subsMeta: { n: chunks.length, stamp } };
    chunks.forEach((c, i) => { obj['subs' + i] = c; });
    await S.set({ syncStamp: stamp });
    await chrome.storage.sync.set(obj);
    const old = await chrome.storage.sync.get(null);
    const extra = Object.keys(old).filter(k => /^subs\d+$/.test(k) && +k.slice(4) >= chunks.length);
    if (extra.length) await chrome.storage.sync.remove(extra);
  } catch (e) { console.warn('Abgleich fehlgeschlagen:', e); }
}

async function pullSync() {
  try {
    const all = await chrome.storage.sync.get(null);
    const meta = all.subsMeta;
    const { syncStamp = 0 } = await S.get('syncStamp');
    if (!meta) { if ((await getFeeds()).length) pushSync(); return; }
    if (meta.stamp <= syncStamp) return;
    let data = '';
    for (let i = 0; i < meta.n; i++) { if (typeof all['subs' + i] !== 'string') return; data += all['subs' + i]; }
    const list = JSON.parse(data);
    const firstTime = !syncStamp;
    const added = [];
    await locked(async () => {
      const feeds = await getFeeds();
      const byUrl = new Map(feeds.map(f => [f.url, f]));
      const next = [];
      for (const [url, title, folder, custom] of list) {
        const f = byUrl.get(url);
        if (f) {
          f.folder = folder;
          if (custom) { f.title = title; f.titleCustom = true; }
          next.push(f);
          byUrl.delete(url);
        } else {
          const nf = newFeed(url, title, folder);
          nf.titleCustom = !!custom;
          next.push(nf);
          added.push(nf.id);
        }
      }
      const leftover = [...byUrl.values()];
      if (firstTime) next.push(...leftover);
      await S.set({ feeds: next, syncStamp: meta.stamp });
      if (!firstTime && leftover.length) await S.remove(leftover.map(f => itemsKey(f.id)));
      if (firstTime && leftover.length) setTimeout(pushSync, 0);
    });
    for (const id of added) refreshOne(id).then(scheduleBadge);
    scheduleBadge();
  } catch (e) { console.warn('Abgleich fehlgeschlagen:', e); }
}

// ---------- Verwaltung ----------

async function setItems(updates) {
  const byFeed = new Map();
  for (const u of updates) {
    if (!byFeed.has(u.feedId)) byFeed.set(u.feedId, new Map());
    byFeed.get(u.feedId).set(u.id, u);
  }
  await locked(async () => {
    const keys = [...byFeed.keys()].map(itemsKey);
    const got = await S.get(keys);
    const changes = {};
    for (const [feedId, ups] of byFeed) {
      const list = got[itemsKey(feedId)];
      if (!list) continue;
      for (const it of list) {
        const u = ups.get(it.id);
        if (!u) continue;
        if (typeof u.read === 'boolean') it.read = u.read;
        if (typeof u.starred === 'boolean') it.starred = u.starred;
      }
      changes[itemsKey(feedId)] = list;
    }
    await S.set(changes);
  });
  scheduleBadge();
}

async function editFeeds(fn) {
  await locked(async () => {
    const feeds = await getFeeds();
    const removed = [];
    const next = fn(feeds, removed) || feeds;
    await S.set({ feeds: next });
    if (removed.length) await S.remove(removed.map(itemsKey));
  });
  pushSync();
  scheduleBadge();
}

async function importFeeds(list) {
  const added = [];
  await locked(async () => {
    const feeds = await getFeeds();
    const have = new Set(feeds.map(f => f.url));
    for (const x of list) {
      let url;
      try { url = normalizeUrl(x.url); } catch { continue; }
      if (have.has(url)) continue;
      have.add(url);
      const f = newFeed(url, x.title, x.folder);
      feeds.push(f);
      added.push(f.id);
    }
    await S.set({ feeds });
  });
  pushSync();
  (async () => {
    let i = 0;
    const worker = async () => { while (i < added.length) await refreshOne(added[i++]).catch(() => {}); };
    await Promise.all(Array.from({ length: 6 }, worker));
    scheduleBadge();
  })();
  return added.length;
}

async function schedule() {
  const s = await getSettings();
  await chrome.alarms.clear('refresh');
  await chrome.alarms.create('refresh', { periodInMinutes: Math.max(5, s.refreshMinutes), delayInMinutes: 1 });
}

async function openReader(hash = '') {
  const url = chrome.runtime.getURL('reader.html');
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  const tab = ctx.find(c => c.documentUrl && c.documentUrl.startsWith(url));
  if (tab && tab.tabId >= 0) {
    await chrome.tabs.update(tab.tabId, { active: true, ...(hash ? { url: url + hash } : {}) });
    if (tab.windowId >= 0) await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: url + hash });
  }
}

const handlers = {
  subscribe: m => subscribe(m.url, m.folder, m.title),
  refreshAll: () => refreshAll(),
  refreshFeed: m => refreshOne(m.id).then(scheduleBadge),
  setItems: m => setItems(m.updates || []),
  updateFeed: m => editFeeds(feeds => {
    const f = feeds.find(x => x.id === m.id);
    if (!f) return;
    if (typeof m.title === 'string' && m.title.trim() && m.title.trim() !== f.title) { f.title = m.title.trim(); f.titleCustom = true; }
    if (typeof m.folder === 'string') f.folder = m.folder.trim();
    if (typeof m.display === 'string') f.display = ['preview', 'full'].includes(m.display) ? m.display : '';
  }),
  unsubscribe: m => editFeeds((feeds, removed) => { removed.push(m.id); return feeds.filter(f => f.id !== m.id); }),
  renameFolder: m => editFeeds(feeds => { for (const f of feeds) if (f.folder === m.from) f.folder = (m.to || '').trim(); }),
  importFeeds: m => importFeeds(m.feeds || []),
  saveSettings: async m => { await S.set({ settings: { ...(await getSettings()), ...m.settings } }); await schedule(); scheduleBadge(); },
  openReader: m => openReader(m.hash || ''),
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen' || !handlers[msg.type]) return false;
  Promise.resolve().then(() => handlers[msg.type](msg))
    .then(result => sendResponse({ ok: true, result }))
    .catch(e => sendResponse({ ok: false, error: e.message || String(e) }));
  return true;
});

// ---------- Start ----------

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'sub-link', title: 'Link mit Nachlese abonnieren', contexts: ['link'] });
    chrome.contextMenus.create({ id: 'sub-page', title: 'Diese Seite mit Nachlese abonnieren', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'sub-action', title: 'Aktuelle Seite abonnieren', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'refresh-action', title: 'Jetzt aktualisieren', contexts: ['action'] });
  });
}
chrome.action.onClicked.addListener(() => openReader());

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'refresh-action') { refreshAll(); return; }
  const url = info.menuItemId === 'sub-link' ? info.linkUrl : (info.pageUrl || tab?.url);
  if (url) openReader('#subscribe=' + encodeURIComponent(url));
});

chrome.runtime.onInstalled.addListener(async (details) => {
  setupMenus();
  await schedule();
  await pullSync();
  scheduleBadge();
  if (details.reason === 'install') openReader();
});
chrome.runtime.onStartup.addListener(async () => {
  setupMenus();
  await schedule();
  await pullSync();
  refreshAll();
});
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'refresh') refreshAll(); });
chrome.storage.sync.onChanged.addListener(changes => { if (changes.subsMeta) pullSync(); });
