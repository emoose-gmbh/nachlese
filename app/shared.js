'use strict';
// Nachlese – gemeinsame Regeln für Hintergrund, Lese-Ansicht und Klickfenster.

const NL_DEFAULTS = { refreshMinutes: 30, maxItemsPerFeed: 300, markOnScroll: true, mutes: [], dedupe: true, length: 'preview' };

function nlLinkKey(link) {
  try {
    const u = new URL(link);
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_|wt_)/i.test(k)) u.searchParams.delete(k);
    const q = u.searchParams.toString();
    return 'l:' + u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '') + (q ? '?' + q : '');
  } catch { return null; }
}

function nlTitleKey(title) {
  const s = String(title || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return s.length >= 25 ? 't:' + s : null;
}

function nlMuted(it, mutes) {
  if (!mutes.length) return false;
  const t = String(it.title || '').toLowerCase();
  return mutes.some(m => t.includes(m));
}

// Liefert die Artikel, die nicht angezeigt werden: per Stichwort ausgeblendet oder doppelt.
// Markierte Artikel (Stern) werden nie versteckt.
function nlHidden(items, settings) {
  const hidden = new Set();
  const mutes = (settings.mutes || []).map(m => String(m).toLowerCase().trim()).filter(Boolean);
  const arr = [...items];
  for (const it of arr) if (!it.starred && nlMuted(it, mutes)) hidden.add(it);
  if (settings.dedupe !== false) {
    // Feste Reihenfolge, damit überall derselbe Artikel als „Original“ gilt: markierte zuerst, dann der zuerst abgeholte.
    arr.sort((a, b) => ((b.starred ? 1 : 0) - (a.starred ? 1 : 0)) || ((a.added || 0) - (b.added || 0)) || ((a.date || 0) - (b.date || 0))
      || String(a.feedId + a.id).localeCompare(String(b.feedId + b.id)));
    const seen = new Set();
    for (const it of arr) {
      if (hidden.has(it)) continue;
      const keys = [nlLinkKey(it.link), nlTitleKey(it.title)].filter(Boolean);
      if (!it.starred && keys.some(k => seen.has(k))) { hidden.add(it); continue; }
      for (const k of keys) seen.add(k);
    }
  }
  return hidden;
}
