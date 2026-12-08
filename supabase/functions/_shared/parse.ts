// Nachlese – liest RSS-, Atom-, RDF- und JSON-Feeds sowie Webseiten aus (Server-Fassung von extension/offscreen.js).
// deno-lint-ignore-file no-explicit-any
import { DOMParser as LDOMParser, parseHTML } from 'npm:linkedom@0.18.5';

export interface FeedItem { guid: string; title: string; link: string; content: string; author: string; date: number | null }
export interface ParsedFeed { isFeed: boolean; title?: string; link?: string; items?: FeedItem[] }

// Teil nach dem Doppelpunkt, klein geschrieben: „content:encoded“ → „encoded“.
const local = (el: any) => String(el.localName || el.tagName || '').toLowerCase().split(':').pop()!;
const prefixed = (el: any) => String(el.localName || el.tagName || '').includes(':');
const children = (el: any): any[] => el ? [...(el.children || [])] : [];
const kids = (el: any, name: string) => children(el).filter(c => local(c) === name.toLowerCase());
const kid = (el: any, ...names: string[]) => {
  if (!el) return null;
  for (const n of names) {
    const all = kids(el, n);
    const c = all.find(c => !prefixed(c)) || all[0];
    if (c) return c;
  }
  return null;
};

const NAMED: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", hellip: '…', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', euro: '€', copy: '©', reg: '®', trade: '™',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', agrave: 'à', middot: '·', bull: '•' };
// Reste von HTML-Zeichen in Text (z. B. „&nbsp;“) auflösen.
function unent(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1); try { return String.fromCodePoint(n); } catch { return m; } }
    return NAMED[e] ?? m;
  });
}
// Eigener textContent, der auch CDATA-Abschnitte mitnimmt (linkedom lässt sie sonst weg).
function raw(el: any): string {
  if (!el) return '';
  let out = '';
  for (const n of el.childNodes || []) {
    if (n.nodeType === 3 || n.nodeType === 4) out += n.data ?? n.nodeValue ?? n.textContent ?? '';
    else if (n.nodeType === 1) out += raw(n);
  }
  return out;
}
const text = (el: any) => unent(raw(el).trim());
const txt = (el: any, ...names: string[]) => text(kid(el, ...names));

function abs(url: string | null | undefined, base: string): string {
  if (!url) return '';
  try { return new URL(url.trim(), base).href; } catch { return url.trim(); }
}
function escapeHtml(s: string) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}
const para = (t: string) => '<p>' + escapeHtml(t).replace(/\n\n+/g, '</p><p>').replace(/\n/g, '<br>') + '</p>';

const TZ: Record<string, string> = { CEST: '+0200', MESZ: '+0200', CET: '+0100', MEZ: '+0100', BST: '+0100', UT: '+0000' };
function toTime(s: string | null | undefined): number | null {
  if (!s) return null;
  s = String(s).trim();
  let t = Date.parse(s);
  if (isNaN(t)) t = Date.parse(s.replace(/\b(CEST|MESZ|CET|MEZ|BST|UT)\b/, m => TZ[m]));
  return isNaN(t) ? null : t;
}

export function parseFeed(input: string, base: string): ParsedFeed {
  const t = (input || '').replace(/^﻿/, '').trim();
  if (t.startsWith('{')) return parseJsonFeed(t, base);
  if (!t.startsWith('<')) return { isFeed: false };
  // Schneller Vorab-Test, damit wir keine großen HTML-Seiten als XML lesen.
  if (!/<(rss|feed|rdf:RDF|RDF)[\s>]/i.test(t.slice(0, 5000))) return { isFeed: false };
  let doc: any;
  try { doc = new (LDOMParser as any)().parseFromString(t, 'text/xml'); } catch { return { isFeed: false }; }
  const root = doc?.documentElement;
  if (!root) return { isFeed: false };
  const name = local(root);
  if (name === 'rss' || name === 'rdf') return parseRss(root, base);
  if (name === 'feed') return parseAtom(root, base);
  return { isFeed: false };
}

function parseJsonFeed(t: string, base: string): ParsedFeed {
  let j: any;
  try { j = JSON.parse(t); } catch { return { isFeed: false }; }
  if (!j || !String(j.version || '').includes('jsonfeed')) return { isFeed: false };
  return {
    isFeed: true,
    title: j.title || '',
    link: abs(j.home_page_url, base),
    items: (j.items || []).map((i: any) => {
      let content = i.content_html || (i.content_text ? para(i.content_text) : '') || escapeHtml(i.summary || '');
      const img = abs(i.image || i.banner_image, base);
      if (img && !/<img/i.test(content)) content = `<p><img src="${escapeHtml(img)}" alt=""></p>` + content;
      return {
        guid: i.id != null ? String(i.id) : '',
        title: i.title || '',
        link: abs(i.url || i.external_url, base),
        content,
        author: (i.authors && i.authors[0] && i.authors[0].name) || (i.author && i.author.name) || '',
        date: toTime(i.date_published || i.date_modified),
      };
    }),
  };
}

function mediaExtras(item: any, base: string, content: string) {
  let extra = '';
  for (const enc of kids(item, 'enclosure')) {
    const url = abs(enc.getAttribute('url'), base);
    const type = (enc.getAttribute('type') || '').toLowerCase();
    if (!url) continue;
    if (type.startsWith('audio/')) extra += `<p><audio controls preload="none" src="${escapeHtml(url)}"></audio></p>`;
    else if (type.startsWith('video/')) extra += `<p><video controls preload="none" src="${escapeHtml(url)}"></video></p>`;
    else if (type.startsWith('image/') && !/<img/i.test(content)) extra = `<p><img src="${escapeHtml(url)}" alt=""></p>` + extra;
  }
  if (!/<img/i.test(content) && !/<img/i.test(extra)) {
    const media = children(item).find(c =>
      (local(c) === 'thumbnail' || (local(c) === 'content' && prefixed(c) && /image/i.test(c.getAttribute('medium') || c.getAttribute('type') || ''))) && c.getAttribute('url'));
    const group = kid(item, 'group');
    const thumb = media || (group && children(group).find(c => local(c) === 'thumbnail' && c.getAttribute('url')));
    if (thumb) extra = `<p><img src="${escapeHtml(abs(thumb.getAttribute('url'), base))}" alt=""></p>` + extra;
  }
  return extra;
}

function parseRss(root: any, base: string): ParsedFeed {
  const channel = kid(root, 'channel') || root;
  const linkOf = (el: any) => kids(el, 'link').filter(l => !prefixed(l)).map(l => text(l)).find(Boolean)
    || (kids(el, 'link').find(l => l.getAttribute('href'))?.getAttribute('href')) || '';
  const feedLink = abs(linkOf(channel), base);
  let items = kids(channel, 'item');
  if (!items.length) items = kids(root, 'item'); // RSS 1.0 / RDF
  return {
    isFeed: true,
    title: txt(channel, 'title'),
    link: feedLink,
    items: items.map(item => {
      const guidEl = kid(item, 'guid');
      const guid = guidEl ? text(guidEl) : (item.getAttribute('rdf:about') || '');
      let link = linkOf(item);
      if (!link && guidEl && guidEl.getAttribute('isPermaLink') !== 'false' && /^https?:/i.test(guid)) link = guid;
      const encoded = kid(item, 'encoded');
      const desc = kid(item, 'description');
      let content = raw(encoded).trim();
      const d = raw(desc).trim();
      if (!content || d.length > content.length * 2) content = d || content;
      if (content && !/<[a-z][\s\S]*>/i.test(content)) content = para(unent(content));
      content = mediaExtras(item, base, content) + content;
      return {
        guid,
        title: txt(item, 'title'),
        link: abs(link, feedLink || base),
        content,
        author: txt(item, 'creator', 'author'),
        date: toTime(txt(item, 'pubDate') || txt(item, 'date') || txt(item, 'updated') || txt(item, 'published')),
      };
    }),
  };
}

function atomLink(el: any, base: string) {
  const links = kids(el, 'link').filter(l => !prefixed(l));
  const l = links.find(l => (l.getAttribute('rel') || 'alternate') === 'alternate' && !/xml|json/.test(l.getAttribute('type') || ''))
    || links.find(l => (l.getAttribute('rel') || 'alternate') === 'alternate') || links[0];
  return l ? abs(l.getAttribute('href'), base) : '';
}

function atomText(el: any) {
  if (!el) return '';
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  if (type === 'xhtml') {
    const div = children(el).find(c => local(c) === 'div');
    return div ? String(div.innerHTML || '') : '';
  }
  if (type === 'html' || type.includes('html')) return raw(el).trim();
  const t = text(el);
  return t ? para(t) : '';
}

function parseAtom(root: any, base: string): ParsedFeed {
  const b = abs(root.getAttribute('xml:base') || '', base) || base;
  const feedLink = atomLink(root, b);
  return {
    isFeed: true,
    title: txt(root, 'title'),
    link: feedLink,
    items: kids(root, 'entry').map(e => {
      const eb = abs(e.getAttribute('xml:base') || '', b) || b;
      let content = atomText(kids(e, 'content').find(c => !prefixed(c))) || atomText(kid(e, 'summary'));
      content = mediaExtras(e, eb, content) + content;
      const author = kid(e, 'author') || kid(root, 'author');
      return {
        guid: txt(e, 'id'),
        title: txt(e, 'title'),
        link: atomLink(e, eb),
        content,
        author: author ? txt(author, 'name') : '',
        date: toTime(txt(e, 'published') || txt(e, 'updated') || txt(e, 'issued') || txt(e, 'modified')),
      };
    }),
  };
}

export function discover(html: string, base: string) {
  const { document: doc } = parseHTML(html || '');
  const baseEl = doc.querySelector('base[href]');
  const b = baseEl ? abs(baseEl.getAttribute('href'), base) : base;
  const out: { url: string; title: string }[] = [];
  const seen = new Set<string>();
  const add = (url: string, title: string | null) => { if (url && !seen.has(url)) { seen.add(url); out.push({ url, title: (title || '').trim() }); } };
  for (const l of doc.querySelectorAll('link[href]') as any) {
    const rel = (l.getAttribute('rel') || '').toLowerCase().split(/\s+/);
    const type = (l.getAttribute('type') || '').toLowerCase();
    if (rel.includes('alternate') && /rss|atom|feed\+json|\/xml/.test(type) && !/oembed/.test(type)) add(abs(l.getAttribute('href'), b), l.getAttribute('title'));
  }
  if (!out.length) {
    for (const a of doc.querySelectorAll('a[href]') as any) {
      const h = a.getAttribute('href');
      if (/(\/feed\/?$|\/rss\/?$|\.rss$|rss\.xml|atom\.xml|feed\.xml|\/atom\/?$|index\.xml$)/i.test(h)) add(abs(h, b), a.textContent);
      if (out.length >= 5) break;
    }
  }
  return { feeds: out, title: String(doc.querySelector('title')?.textContent || '').trim() };
}
