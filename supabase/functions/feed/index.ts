// Nachlese – Edge Function „feed“: abonnieren, importieren, aktualisieren.
// Aufrufe aus der App tragen das Anmelde-Token des Nutzers; der Zeitplan (pg_cron) schickt ein geheimes Kennwort.
// deno-lint-ignore-file no-explicit-any
import { createClient } from 'npm:@supabase/supabase-js@2';
import { cors, FetchError, json, safeFetch } from '../_shared/net.ts';
import { discover, parseFeed, type ParsedFeed } from '../_shared/parse.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const CRON_SECRET = Deno.env.get('CRON_SECRET') || '';

const MINUTE = 60000;
const INTERVAL = 30 * MINUTE;
const CANDIDATE_PATHS = ['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml', '/feed/'];

class UserError extends Error {}

function normalizeUrl(input: string): string {
  let u = String(input || '').trim();
  if (!u) throw new UserError('Bitte gib eine Adresse ein.');
  u = u.replace(/^feed:\/\//i, 'https://').replace(/^feed:/i, '');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  let x: URL;
  try { x = new URL(u); } catch { throw new UserError('Das sieht nicht wie eine Internetadresse aus.'); }
  if (!x.hostname.includes('.')) throw new UserError('Das sieht nicht wie eine Internetadresse aus.');
  x.hash = '';
  return x.href;
}

async function findFeed(url: string) {
  const r = await safeFetch(url);
  const p = parseFeed(r.text!, r.finalUrl!);
  if (p.isFeed) return { url, r, p };
  const d = discover(r.text!, r.finalUrl!);
  let candidates = d.feeds.map(f => f.url);
  if (!candidates.length) {
    const origin = new URL(r.finalUrl!).origin;
    candidates = CANDIDATE_PATHS.map(x => origin + x);
  }
  for (const c of candidates.slice(0, 8)) {
    try {
      const r2 = await safeFetch(c, { timeoutMs: 10000 });
      const p2 = parseFeed(r2.text!, r2.finalUrl!);
      if (p2.isFeed) return { url: c, r: r2, p: p2 };
    } catch { /* nächster Versuch */ }
  }
  throw new UserError('Auf dieser Seite habe ich keinen Feed gefunden.');
}

async function storeItems(feedId: string, p: ParsedFeed) {
  const now = Date.now();
  const seen = new Set<string>();
  const rows = [];
  for (const [idx, it] of (p.items || []).slice(0, 150).entries()) {
    const guid = (it.guid || it.link || ((it.title || '') + '|' + (it.date || ''))).slice(0, 2000);
    if (!guid || guid === '|' || seen.has(guid)) continue;
    seen.add(guid);
    rows.push({
      feed_id: feedId, guid,
      title: (it.title || '(ohne Titel)').slice(0, 1000),
      link: (it.link || '').slice(0, 2000),
      author: (it.author || '').slice(0, 300),
      content: (it.content || '').slice(0, 300000),
      published: new Date(Math.min(it.date || now - idx * 1000, now + MINUTE)).toISOString(),
    });
  }
  if (!rows.length) return;
  const { error } = await db.from('items').upsert(rows, { onConflict: 'feed_id,guid', ignoreDuplicates: true });
  if (error) throw new Error('Speichern fehlgeschlagen: ' + error.message);
}

async function saveSuccess(feed: any, r: any, p: ParsedFeed | null) {
  const upd: any = { last_fetched: new Date().toISOString(), next_fetch: new Date(Date.now() + INTERVAL).toISOString(), error: null, error_count: 0 };
  if (r && !r.notModified) { upd.etag = r.etag || null; upd.last_modified = r.lastModified || null; }
  if (p) {
    if (p.title) upd.title = p.title.slice(0, 300);
    if (p.link) upd.site_url = p.link.slice(0, 2000);
    await storeItems(feed.id, p);
  }
  await db.from('feeds').update(upd).eq('id', feed.id);
}

async function refreshFeed(feed: any) {
  try {
    const r = await safeFetch(feed.url, { etag: feed.etag, lastModified: feed.last_modified });
    if (r.notModified) return saveSuccess(feed, r, null);
    const p = parseFeed(r.text!, r.finalUrl!);
    if (!p.isFeed) throw new FetchError('Unter dieser Adresse ist kein Feed mehr');
    await saveSuccess(feed, r, p);
  } catch (e) {
    const count = (feed.error_count || 0) + 1;
    const wait = Math.min(INTERVAL * 2 ** Math.min(count - 1, 5), 24 * 60 * MINUTE);
    await db.from('feeds').update({
      last_fetched: new Date().toISOString(), next_fetch: new Date(Date.now() + wait).toISOString(),
      error: e instanceof FetchError ? e.message : 'Feed konnte nicht gelesen werden', error_count: count,
    }).eq('id', feed.id);
  }
}

async function refreshMany(feeds: any[], budgetMs: number, workers = 8) {
  const stop = Date.now() + budgetMs;
  let i = 0, done = 0;
  const worker = async () => {
    while (i < feeds.length && Date.now() < stop) { const f = feeds[i++]; await refreshFeed(f); done++; }
  };
  await Promise.all(Array.from({ length: Math.min(workers, feeds.length) }, worker));
  return done;
}

async function getFeedByUrl(url: string) {
  const { data } = await db.from('feeds').select('*').eq('url', url).maybeSingle();
  return data;
}

async function addSubscription(userId: string, feedId: string, folder?: string, title?: string) {
  const row: any = { user_id: userId, feed_id: feedId, folder: (folder || '').trim().slice(0, 200) };
  if (title && title.trim()) row.title = title.trim().slice(0, 300);
  const { error } = await db.from('subscriptions').upsert(row, { onConflict: 'user_id,feed_id', ignoreDuplicates: true });
  if (error) throw new UserError(error.message.includes('500 Abos') ? 'Du hast schon 500 Abos – mehr geht leider nicht.' : 'Abo konnte nicht gespeichert werden.');
}

async function subscribe(userId: string, body: any) {
  const url = normalizeUrl(body.url);
  let feed = await getFeedByUrl(url);
  if (!feed) {
    const found = await findFeed(url);
    feed = await getFeedByUrl(found.url);
    if (!feed) {
      const { data, error } = await db.from('feeds').insert({ url: found.url, title: (found.p.title || new URL(found.url).hostname).slice(0, 300) })
        .select('*').single();
      if (error) {
        feed = await getFeedByUrl(found.url); // gleichzeitig angelegt
        if (!feed) throw new Error(error.message);
      } else {
        feed = data;
        await saveSuccess(feed, found.r, found.p);
      }
    }
  } else if (!feed.last_fetched || Date.now() - Date.parse(feed.last_fetched) > 5 * MINUTE) {
    await refreshFeed(feed);
  }
  const { data: existing } = await db.from('subscriptions').select('feed_id').eq('user_id', userId).eq('feed_id', feed.id).maybeSingle();
  if (!existing) await addSubscription(userId, feed.id, body.folder, body.title);
  return { id: feed.id, existing: !!existing };
}

async function importFeeds(userId: string, list: any[]) {
  if (!Array.isArray(list)) throw new UserError('Ungültige Liste');
  const { count } = await db.from('subscriptions').select('*', { count: 'exact', head: true }).eq('user_id', userId);
  let room = 500 - (count || 0);
  const fresh: any[] = [];
  let added = 0;
  for (const x of list.slice(0, 1000)) {
    if (room <= 0) break;
    let url: string;
    try { url = normalizeUrl(x.url); } catch { continue; }
    let feed = await getFeedByUrl(url);
    if (!feed) {
      const { data } = await db.from('feeds').insert({ url, title: String(x.title || new URL(url).hostname).slice(0, 300) }).select('*').single();
      feed = data || await getFeedByUrl(url);
      if (!feed) continue;
      fresh.push(feed);
    }
    const { data: ex } = await db.from('subscriptions').select('feed_id').eq('user_id', userId).eq('feed_id', feed.id).maybeSingle();
    if (ex) continue;
    try { await addSubscription(userId, feed.id, x.folder, x.title); added++; room--; } catch { break; }
  }
  // Neue Feeds im Hintergrund abholen; was nicht fertig wird, übernimmt der Zeitplan.
  if (fresh.length) (globalThis as any).EdgeRuntime?.waitUntil(refreshMany(fresh, 120000));
  return { added };
}

async function refreshUser(userId: string, feedIds?: string[]) {
  let q = db.from('subscriptions').select('feeds(*)').eq('user_id', userId);
  if (Array.isArray(feedIds) && feedIds.length) q = q.in('feed_id', feedIds.slice(0, 500));
  const { data } = await q;
  const cutoff = Date.now() - 5 * MINUTE;
  const feeds = (data || []).map((r: any) => r.feeds).filter((f: any) => f && (!f.last_fetched || Date.parse(f.last_fetched) < cutoff));
  const done = await refreshMany(feeds, 45000, 10);
  return { refreshed: done, total: feeds.length };
}

async function cron() {
  const { data, error } = await db.rpc('due_feeds', { n: 200 });
  if (error) throw new Error(error.message);
  const done = await refreshMany(data || [], 110000, 10);
  return { due: (data || []).length, refreshed: done };
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Nur POST' }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'Ungültige Anfrage' }, 400); }
  try {
    if (body.action === 'cron') {
      if (!CRON_SECRET || req.headers.get('x-cron-secret') !== CRON_SECRET) return json({ error: 'nicht erlaubt' }, 401);
      return json(await cron());
    }
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: { user } } = await db.auth.getUser(token);
    if (!user) return json({ error: 'Bitte melde dich erneut an.' }, 401);
    switch (body.action) {
      case 'subscribe': return json(await subscribe(user.id, body));
      case 'import': return json(await importFeeds(user.id, body.feeds));
      case 'refresh': return json(await refreshUser(user.id, body.feedIds));
      default: return json({ error: 'Unbekannte Aktion' }, 400);
    }
  } catch (e) {
    const msg = e instanceof UserError || e instanceof FetchError ? e.message : 'Da ist etwas schiefgegangen.';
    if (!(e instanceof UserError || e instanceof FetchError)) console.error(e);
    return json({ error: msg }, 400);
  }
});
