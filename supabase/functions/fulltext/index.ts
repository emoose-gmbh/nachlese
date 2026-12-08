// Nachlese – Edge Function „fulltext“: lädt eine Artikelseite und schneidet den eigentlichen Text heraus (Mozilla Readability).
// deno-lint-ignore-file no-explicit-any
import { createClient } from 'npm:@supabase/supabase-js@2';
import { Readability } from 'npm:@mozilla/readability@0.5.0';
import { parseHTML } from 'npm:linkedom@0.18.5';
import { cors, FetchError, json, safeFetch } from '../_shared/net.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

// Passt der gefundene Text zur Überschrift? Mindestens die Hälfte der längeren Wörter muss darin vorkommen.
function words(s: string) {
  return new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 4));
}
function matchesTitle(title: string, text: string) {
  const t = [...words(title)];
  if (t.length < 2) return true;
  const have = words(text);
  return t.filter(w => have.has(w)).length / t.length >= 0.5;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Nur POST' }, 405);
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) return json({ error: 'Bitte melde dich erneut an.' }, 401);
  let url: string, title = '';
  try { const b = await req.json(); url = new URL(b.url).href; title = String(b.title || ''); } catch { return json({ error: 'Ungültige Adresse' }, 400); }
  try {
    const r = await safeFetch(url, { timeoutMs: 15000, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' });
    const { document } = parseHTML(r.text || '');
    // Manche Seiten (per JavaScript gebaut) liefern für jede Adresse dieselbe Startseite aus.
    // Zeigt „canonical“ auf die Startseite, obwohl ein Artikel angefragt wurde, ist das nicht der Artikel.
    const canon = document.querySelector('link[rel="canonical"]')?.getAttribute('href');
    if (canon) {
      try {
        const c = new URL(canon, r.finalUrl!), u = new URL(r.finalUrl!);
        if ((c.pathname === '/' || c.pathname === '') && u.pathname.length > 1) return json({ error: 'kein Text gefunden' }, 404);
      } catch { /* ignorieren */ }
    }
    const base = document.createElement('base');
    base.setAttribute('href', r.finalUrl!);
    document.head?.prepend(base);
    const article = new Readability(document as any, { charThreshold: 300 }).parse();
    if (!article || !article.content) return json({ error: 'kein Text gefunden' }, 404);
    if (title && !matchesTitle(title, (article.title || '') + ' ' + (article.textContent || ''))) return json({ error: 'kein passender Text gefunden' }, 404);
    return json({ html: article.content, url: r.finalUrl, title: article.title || '' }, 200);
  } catch (e) {
    return json({ error: e instanceof FetchError ? e.message : 'Seite konnte nicht gelesen werden' }, 400);
  }
});
