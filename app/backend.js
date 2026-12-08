'use strict';
// Nachlese – Verbindung zum Server (Supabase): Anmeldung, Abgleich, Offline-Speicher.
// Die Lese-Ansicht (reader.js) spricht mit diesem Modul genauso wie in der Erweiterung mit dem Hintergrund-Dienst:
// Backend.call(type, data) für Aktionen, Backend.onChange(fn) für Änderungen im Stil von chrome.storage.

const Backend = (() => {
  const API = NL_CONFIG.url;
  const KEY = NL_CONFIG.key;
  const SESSION_KEY = 'nachlese-session';
  const MAX_PER_FEED = 300;
  const SYNC_EVERY = 3 * 60000;

  class AuthError extends Error {}

  // ---------- Anmeldung ----------

  let session = null;
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch {}
  function saveSession(s) {
    session = s ? { access_token: s.access_token, refresh_token: s.refresh_token,
      expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (+s.expires_in || 3600),
      user: s.user ? { id: s.user.id, email: s.user.email } : session?.user } : null;
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  }

  async function authFetch(path, body) {
    const res = await fetch(API + '/auth/v1/' + path, {
      method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.msg || data.error_description || data.message || '';
      if (res.status === 429 || /rate limit/i.test(msg)) throw new Error('Zu viele Versuche. Bitte warte ein paar Minuten.');
      if (/expired|invalid/i.test(msg) || data.error_code === 'otp_expired') throw new Error('Der Code stimmt nicht oder ist abgelaufen.');
      throw new Error('Anmeldung fehlgeschlagen' + (msg ? ': ' + msg : '.'));
    }
    return data;
  }

  // Link aus der Anmelde-Mail: Die Sitzung steht im #-Teil der Adresse.
  function takeSessionFromUrl() {
    if (!location.hash.includes('access_token=') && !location.hash.includes('error')) return null;
    const p = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, '', location.pathname + location.search);
    if (p.get('error')) return { error: p.get('error_code') === 'otp_expired' ? 'Der Anmeldelink ist abgelaufen. Bitte fordere einen neuen an.' : (p.get('error_description') || 'Anmeldung fehlgeschlagen.') };
    const s = { access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_at: +p.get('expires_at') || 0, expires_in: p.get('expires_in') };
    try {
      const payload = JSON.parse(atob(s.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      s.user = { id: payload.sub, email: payload.email };
    } catch {}
    saveSession(s);
    return { ok: true };
  }

  let refreshing = null;
  async function token() {
    if (!session) throw new AuthError('nicht angemeldet');
    if (session.expires_at - 60 > Date.now() / 1000) return session.access_token;
    if (!refreshing) {
      refreshing = (async () => {
        // Ein anderes Fenster hat vielleicht schon erneuert.
        try {
          const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
          if (s && s.expires_at - 60 > Date.now() / 1000) { session = s; return; }
        } catch {}
        const res = await fetch(API + '/auth/v1/token?grant_type=refresh_token', {
          method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: session.refresh_token }),
        });
        if (res.status === 400 || res.status === 401) { saveSession(null); throw new AuthError('abgelaufen'); }
        if (!res.ok) throw new Error('Server nicht erreichbar');
        saveSession(await res.json());
      })().finally(() => { refreshing = null; });
    }
    await refreshing;
    return session.access_token;
  }

  async function api(path, { method = 'POST', body, headers = {} } = {}) {
    const t = await token();
    let res;
    try {
      res = await fetch(API + path, {
        method, headers: { apikey: KEY, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { throw new Error('Keine Verbindung zum Internet'); }
    if (res.status === 401) { saveSession(null); authLost(); throw new AuthError('Bitte melde dich erneut an.'); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok) throw new Error((data && (data.error || data.message)) || 'Fehler ' + res.status);
    return data;
  }
  const rpc = (name, args = {}) => api('/rest/v1/rpc/' + name, { body: args });
  const fn = (name, args) => api('/functions/v1/' + name, { body: args });

  // ---------- Offline-Speicher (IndexedDB) ----------

  let dbp = null;
  function idb() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open('nachlese', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function idbGet(k) {
    try {
      const db = await idb();
      return await new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    } catch { return undefined; }
  }
  async function idbSet(k, v) {
    try {
      const db = await idb();
      await new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); });
    } catch (e) { console.warn('Offline-Speicher:', e); }
  }
  async function idbClear() {
    try {
      const db = await idb();
      await new Promise(res => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').clear(); t.oncomplete = res; t.onerror = res; });
    } catch {}
  }

  // ---------- Zustand ----------

  // store: { userId, cursor, feeds: [...], settings: {...}, items: { feedId: [...] } }
  let store = null;
  let pending = new Map(); // Artikel-ID → { read?, starred? }, noch nicht beim Server
  const listeners = [];
  let saveTimer = null;

  function emit(changes) {
    if (!Object.keys(changes).length) return;
    const wrapped = {};
    for (const k in changes) wrapped[k] = { newValue: changes[k] === undefined ? undefined : structuredClone(changes[k]) };
    for (const fn of listeners) { try { fn(wrapped, 'local'); } catch (e) { console.error(e); } }
  }
  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      idbSet('store', store);
      idbSet('pending', [...pending]);
    }, 400);
  }
  function snapshot() {
    const all = { feeds: structuredClone(store.feeds), settings: structuredClone(store.settings), refreshing: false };
    for (const id in store.items) all['items:' + id] = structuredClone(store.items[id]);
    return all;
  }
  function trim(list) {
    list.sort((a, b) => b.date - a.date);
    if (list.length <= MAX_PER_FEED) return list;
    return list.slice(0, MAX_PER_FEED).concat(list.slice(MAX_PER_FEED).filter(i => i.starred));
  }

  function applySync(r, initial) {
    const changes = {};
    const feedsJson = JSON.stringify(r.feeds);
    if (feedsJson !== JSON.stringify(store.feeds)) { store.feeds = r.feeds; changes.feeds = r.feeds; }
    const ids = new Set(r.feeds.map(f => f.id));
    for (const id of Object.keys(store.items)) if (!ids.has(id)) { delete store.items[id]; changes['items:' + id] = undefined; }
    if (initial) {
      store.items = {};
      for (const id of ids) store.items[id] = [];
    }
    const touched = new Set();
    const byId = new Map();
    for (const fid in store.items) for (const it of store.items[fid]) byId.set(it.id, it);
    for (const it of r.items) {
      if (!ids.has(it.feedId)) continue;
      const p = pending.get(it.id);
      if (p) Object.assign(it, p);
      const ex = byId.get(it.id);
      if (ex) {
        let changed = false;
        for (const k of ['read', 'starred', 'title', 'content', 'link', 'author']) if (ex[k] !== it[k]) { ex[k] = it[k]; changed = true; }
        if (changed) touched.add(it.feedId);
        continue;
      }
      (store.items[it.feedId] ||= []).push(it);
      byId.set(it.id, it);
      touched.add(it.feedId);
    }
    for (const st of r.states || []) {
      if (pending.has(st.id)) continue;
      const ex = byId.get(st.id);
      if (ex && (ex.read !== st.read || ex.starred !== st.starred)) { ex.read = st.read; ex.starred = st.starred; touched.add(ex.feedId); }
    }
    for (const fid of ids) if (!store.items[fid]) { store.items[fid] = []; touched.add(fid); }
    for (const fid of touched) { store.items[fid] = trim(store.items[fid]); changes['items:' + fid] = store.items[fid]; }
    const settings = { ...NL_DEFAULTS, ...(r.settings || {}) };
    if (JSON.stringify(settings) !== JSON.stringify(store.settings)) { store.settings = settings; changes.settings = settings; }
    store.cursor = r.now;
    persist();
    if (!initial) emit(changes);
  }

  let syncing = null;
  function sync() {
    if (!syncing) {
      syncing = (async () => {
        await flush();
        // Etwas Überlappung, damit kein gerade gespeicherter Artikel durchrutscht.
        const since = store.cursor ? new Date(Date.parse(store.cursor) - 120000).toISOString() : null;
        const r = await rpc('sync', { p_since: since });
        applySync(r, !since);
        return r;
      })().finally(() => { syncing = null; });
    }
    return syncing;
  }

  // Gelesen/Stern sammeln und gebündelt an den Server schicken.
  let flushTimer = null, flushing = null;
  function queueStates(updates) {
    for (const u of updates) pending.set(u.id, { ...(pending.get(u.id) || {}), ...u });
    persist();
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => flush().catch(() => {}), 800);
  }
  async function flush() {
    if (flushing) await flushing.catch(() => {});
    if (!pending.size) return;
    const batch = [...pending.entries()].slice(0, 5000);
    flushing = (async () => {
      await rpc('set_states', { p: batch.map(([id, v]) => ({ id, ...('read' in v ? { read: v.read } : {}), ...('starred' in v ? { starred: v.starred } : {}) })) });
      for (const [id, v] of batch) if (pending.get(id) === v) pending.delete(id);
      persist();
    })();
    try { await flushing; } finally { flushing = null; }
    if (pending.size) return flush();
  }

  // ---------- Aktionen (dieselben Namen wie in der Erweiterung) ----------

  function setRefreshing(on) { emit({ refreshing: on }); }

  async function withRefreshing(job) {
    setRefreshing(true);
    try { return await job(); } finally { setRefreshing(false); }
  }

  function feedPatch(id, patch) {
    return api('/rest/v1/subscriptions?feed_id=eq.' + encodeURIComponent(id), { method: 'PATCH', body: patch, headers: { Prefer: 'return=minimal' } });
  }

  const handlers = {
    async subscribe({ url, folder, title }) {
      const r = await fn('feed', { action: 'subscribe', url, folder, title });
      await sync();
      const f = store.feeds.find(x => x.id === r.id);
      return { ...(f || { id: r.id }), existing: r.existing };
    },
    refreshAll: () => withRefreshing(async () => {
      await fn('feed', { action: 'refresh' }).catch(e => { if (e instanceof AuthError) throw e; });
      await sync();
    }),
    refreshFeed: ({ id }) => withRefreshing(async () => { await fn('feed', { action: 'refresh', feedIds: [id] }); await sync(); }),
    async setItems({ updates }) {
      const byId = new Map(updates.map(u => [u.id, u]));
      for (const fid in store.items) for (const it of store.items[fid]) {
        const u = byId.get(it.id);
        if (!u) continue;
        if (typeof u.read === 'boolean') it.read = u.read;
        if (typeof u.starred === 'boolean') it.starred = u.starred;
      }
      queueStates(updates.map(u => {
        const o = { id: u.id };
        if (typeof u.read === 'boolean') o.read = u.read;
        if (typeof u.starred === 'boolean') o.starred = u.starred;
        return o;
      }));
    },
    async updateFeed(m) {
      const f = store.feeds.find(x => x.id === m.id);
      if (!f) return;
      const patch = {};
      if (typeof m.title === 'string' && m.title.trim() && m.title.trim() !== f.title) { patch.title = m.title.trim(); f.title = patch.title; f.titleCustom = true; }
      if (typeof m.folder === 'string') { patch.folder = m.folder.trim(); f.folder = patch.folder; }
      if (typeof m.display === 'string') { patch.display = ['preview', 'full'].includes(m.display) ? m.display : ''; f.display = patch.display; }
      if (!Object.keys(patch).length) return;
      emit({ feeds: store.feeds });
      persist();
      await feedPatch(m.id, patch);
    },
    async unsubscribe({ id }) {
      await api('/rest/v1/subscriptions?feed_id=eq.' + encodeURIComponent(id), { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      store.feeds = store.feeds.filter(f => f.id !== id);
      delete store.items[id];
      emit({ feeds: store.feeds, ['items:' + id]: undefined });
      persist();
    },
    async renameFolder({ from, to }) {
      to = (to || '').trim();
      await api('/rest/v1/subscriptions?folder=eq.' + encodeURIComponent(from), { method: 'PATCH', body: { folder: to }, headers: { Prefer: 'return=minimal' } });
      for (const f of store.feeds) if (f.folder === from) f.folder = to;
      emit({ feeds: store.feeds });
      persist();
    },
    async importFeeds({ feeds }) {
      const r = await fn('feed', { action: 'import', feeds });
      await sync();
      // Die neuen Feeds werden im Hintergrund abgeholt – ein paar Mal nachsehen.
      for (const s of [15, 45, 120]) setTimeout(() => sync().catch(() => {}), s * 1000);
      return r.added;
    },
    async saveSettings({ settings }) {
      store.settings = { ...store.settings, ...settings };
      emit({ settings: store.settings });
      persist();
      await rpc('save_settings', { p: settings });
    },
  };

  async function call(type, data = {}) {
    if (!handlers[type]) throw new Error('Unbekannte Aktion: ' + type);
    return handlers[type](data);
  }

  async function fulltext(url, title) {
    return fn('fulltext', { url, title });
  }

  // ---------- Start ----------

  let onAuthLost = null;
  function authLost() { if (onAuthLost) onAuthLost(); }

  // Liefert die Daten im Format von chrome.storage.local.get(null).
  async function start() {
    const userId = session.user?.id;
    const saved = await idbGet('store');
    if (saved && saved.userId === userId) {
      store = saved;
      pending = new Map((await idbGet('pending')) || []);
      sync().catch(e => console.warn('Abgleich:', e.message));
    } else {
      store = { userId, cursor: null, feeds: [], settings: { ...NL_DEFAULTS }, items: {} };
      pending = new Map();
      await sync();
    }
    setInterval(() => { if (document.visibilityState === 'visible' && navigator.onLine) sync().catch(() => {}); }, SYNC_EVERY);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync().catch(() => {}); else flush().catch(() => {}); });
    window.addEventListener('online', () => sync().catch(() => {}));
    window.addEventListener('pagehide', () => { if (pending.size) flush().catch(() => {}); });
    return snapshot();
  }

  async function signOut() {
    try { await flush(); } catch {}
    try { await api('/auth/v1/logout', { method: 'POST' }); } catch {}
    saveSession(null);
    await idbClear();
    localStorage.removeItem('nachlese-view');
  }

  return {
    call, fulltext, start, sync, signOut,
    onChange: fn => listeners.push(fn),
    onAuthLost: fn => { onAuthLost = fn; },
    get user() { return session?.user || null; },
    get signedIn() { return !!session; },
    takeSessionFromUrl,
    sendCode: email => authFetch('otp?redirect_to=' + encodeURIComponent(location.origin + location.pathname), { email, create_user: true }),
    async verifyCode(email, code) { saveSession(await authFetch('verify', { type: 'email', email, token: code })); },
    AuthError,
  };
})();
