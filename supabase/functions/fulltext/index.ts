// Nachlese – Edge Function „fulltext“: lädt eine Artikelseite und schneidet den eigentlichen Text heraus (Mozilla Readability).
// deno-lint-ignore-file no-explicit-any
import { createClient } from 'npm:@supabase/supabase-js@2';
import { Readability } from 'npm:@mozilla/readability@0.5.0';
import { parseHTML } from 'npm:linkedom@0.18.5';
import { cors, FetchError, json, safeFetch } from '../_shared/net.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Nur POST' }, 405);
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) return json({ error: 'Bitte melde dich erneut an.' }, 401);
  let url: string;
  try { url = new URL((await req.json()).url).href; } catch { return json({ error: 'Ungültige Adresse' }, 400); }
  try {
    const r = await safeFetch(url, { timeoutMs: 15000, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' });
    const { document } = parseHTML(r.text || '');
    const base = document.createElement('base');
    base.setAttribute('href', r.finalUrl!);
    document.head?.prepend(base);
    const article = new Readability(document as any, { charThreshold: 300 }).parse();
    if (!article || !article.content) return json({ error: 'kein Text gefunden' }, 404);
    return json({ html: article.content, url: r.finalUrl, title: article.title || '' }, 200);
  } catch (e) {
    return json({ error: e instanceof FetchError ? e.message : 'Seite konnte nicht gelesen werden' }, 400);
  }
});
