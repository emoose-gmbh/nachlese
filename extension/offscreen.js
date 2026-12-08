// Nachlese – liest RSS-, Atom- und JSON-Feeds sowie Webseiten aus.
// Läuft in einem unsichtbaren Hilfsdokument, weil der Hintergrund-Dienst keinen DOMParser hat.

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return false;
  try {
    if (msg.kind === 'feed') sendResponse(parseFeed(msg.text, msg.baseUrl));
    else if (msg.kind === 'discover') sendResponse(discover(msg.text, msg.baseUrl));
    else sendResponse({ error: 'unbekannt' });
  } catch (e) {
    sendResponse({ error: String(e && e.message || e) });
  }
  return false;
});

const kids = (el, name) => el ? [...el.children].filter(c => c.localName === name) : [];
const kid = (el, ...names) => {
  if (!el) return null;
  for (const n of names) { const c = [...el.children].find(c => c.localName === n); if (c) return c; }
  return null;
};
const txt = (el, ...names) => (kid(el, ...names)?.textContent || '').trim();

function abs(url, base) {
  if (!url) return '';
  try { return new URL(url.trim(), base).href; } catch { return url.trim(); }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const TZ = { CEST: '+0200', MESZ: '+0200', CET: '+0100', MEZ: '+0100', BST: '+0100', UT: '+0000' };
function toTime(s) {
  if (!s) return null;
  s = String(s).trim();
  let t = Date.parse(s);
  if (isNaN(t)) {
    const fixed = s.replace(/\b(CEST|MESZ|CET|MEZ|BST|UT)\b/, m => TZ[m]);
    t = Date.parse(fixed);
  }
  return isNaN(t) ? null : t;
}

// Viele Feeds enthalten HTML-Zeichen wie &nbsp;, die in XML verboten sind. Die reparieren wir.
const entityBox = document.createElement('textarea');
function fixEntities(xml) {
  return xml
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)([a-zA-Z][a-zA-Z0-9]*);/g, (m) => {
      entityBox.innerHTML = m;
      const v = entityBox.value;
      return v === m ? '&amp;' + m.slice(1) : '&#' + v.codePointAt(0) + ';';
    })
    .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');
}

function parseXml(text) {
  const p = new DOMParser();
  let doc = p.parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) {
    doc = p.parseFromString(fixEntities(text), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) return null;
  }
  return doc;
}

function parseFeed(text, base) {
  const t = (text || '').replace(/^﻿/, '').trim();
  if (t.startsWith('{')) return parseJsonFeed(t, base);
  if (!t.startsWith('<')) return { isFeed: false };
  const doc = parseXml(t);
  if (!doc) return { isFeed: false };
  const root = doc.documentElement;
  const name = root.localName.toLowerCase();
  if (name === 'rss' || name === 'rdf') return parseRss(root, base);
  if (name === 'feed') return parseAtom(root, base);
  return { isFeed: false };
}

function parseJsonFeed(t, base) {
  let j;
  try { j = JSON.parse(t); } catch { return { isFeed: false }; }
  if (!j || !String(j.version || '').includes('jsonfeed')) return { isFeed: false };
  return {
    isFeed: true,
    title: j.title || '',
    link: abs(j.home_page_url, base),
    items: (j.items || []).map(i => ({
      guid: i.id != null ? String(i.id) : '',
      title: i.title || '',
      link: abs(i.url || i.external_url, base),
      content: i.content_html || (i.content_text ? '<p>' + escapeHtml(i.content_text).replace(/\n\n+/g, '</p><p>').replace(/\n/g, '<br>') + '</p>' : '') || escapeHtml(i.summary || ''),
      author: (i.authors && i.authors[0] && i.authors[0].name) || (i.author && i.author.name) || '',
      date: toTime(i.date_published || i.date_modified),
      image: abs(i.image || i.banner_image, base),
    })),
  };
}

function mediaExtras(item, base, content) {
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
    const media = [...item.children].find(c =>
      (c.localName === 'thumbnail' || (c.localName === 'content' && /image/i.test(c.getAttribute('medium') || c.getAttribute('type') || ''))) && c.getAttribute('url'));
    const group = kid(item, 'group');
    const thumb = media || (group && [...group.children].find(c => c.localName === 'thumbnail' && c.getAttribute('url')));
    if (thumb) extra = `<p><img src="${escapeHtml(abs(thumb.getAttribute('url'), base))}" alt=""></p>` + extra;
  }
  return extra;
}

function parseRss(root, base) {
  const channel = kid(root, 'channel') || root;
  const linkOf = (el) => kids(el, 'link').map(l => l.textContent.trim()).find(Boolean)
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
      const guid = guidEl ? guidEl.textContent.trim() : (item.getAttribute('rdf:about') || '');
      let link = linkOf(item);
      if (!link && guidEl && guidEl.getAttribute('isPermaLink') !== 'false' && /^https?:/i.test(guid)) link = guid;
      const encoded = kid(item, 'encoded');
      const desc = kid(item, 'description');
      let content = (encoded?.textContent || '').trim();
      if (!content || (desc && desc.textContent.length > content.length * 2)) content = (desc?.textContent || '').trim() || content;
      if (content && !/<[a-z][\s\S]*>/i.test(content)) content = '<p>' + escapeHtml(content).replace(/\n\n+/g, '</p><p>').replace(/\n/g, '<br>') + '</p>';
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

function atomLink(el, base) {
  const links = kids(el, 'link');
  const l = links.find(l => (l.getAttribute('rel') || 'alternate') === 'alternate' && !/xml|json/.test(l.getAttribute('type') || ''))
    || links.find(l => (l.getAttribute('rel') || 'alternate') === 'alternate') || links[0];
  return l ? abs(l.getAttribute('href'), base) : '';
}

function atomText(el) {
  if (!el) return '';
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  if (type === 'xhtml') {
    const div = [...el.children].find(c => c.localName === 'div');
    return div ? new XMLSerializer().serializeToString(div) : '';
  }
  if (type === 'html' || type.includes('html')) return el.textContent.trim();
  const t = el.textContent.trim();
  return t ? '<p>' + escapeHtml(t).replace(/\n\n+/g, '</p><p>').replace(/\n/g, '<br>') + '</p>' : '';
}

function parseAtom(root, base) {
  const b = abs(root.getAttribute('xml:base') || '', base) || base;
  const feedLink = atomLink(root, b);
  return {
    isFeed: true,
    title: txt(root, 'title'),
    link: feedLink,
    items: kids(root, 'entry').map(e => {
      const eb = abs(e.getAttribute('xml:base') || '', b) || b;
      let content = atomText(kid(e, 'content')) || atomText(kid(e, 'summary'));
      content = mediaExtras(e, eb, content) + content;
      const author = kid(e, 'author') || kid(root, 'author');
      return {
        guid: txt(e, 'id'),
        title: (kid(e, 'title')?.textContent || '').trim(),
        link: atomLink(e, eb),
        content,
        author: author ? txt(author, 'name') : '',
        date: toTime(txt(e, 'published') || txt(e, 'updated') || txt(e, 'issued') || txt(e, 'modified')),
      };
    }),
  };
}

function discover(text, base) {
  const doc = new DOMParser().parseFromString(text || '', 'text/html');
  const baseEl = doc.querySelector('base[href]');
  const b = baseEl ? abs(baseEl.getAttribute('href'), base) : base;
  const out = [];
  const seen = new Set();
  const add = (url, title) => { if (url && !seen.has(url)) { seen.add(url); out.push({ url, title: (title || '').trim() }); } };
  for (const l of doc.querySelectorAll('link[href]')) {
    const rel = (l.getAttribute('rel') || '').toLowerCase().split(/\s+/);
    const type = (l.getAttribute('type') || '').toLowerCase();
    if (rel.includes('alternate') && /rss|atom|feed\+json|\/xml/.test(type) && !/oembed/.test(type)) add(abs(l.getAttribute('href'), b), l.getAttribute('title'));
  }
  if (!out.length) {
    for (const a of doc.querySelectorAll('a[href]')) {
      const h = a.getAttribute('href');
      if (/(\/feed\/?$|\/rss\/?$|\.rss$|rss\.xml|atom\.xml|feed\.xml|\/atom\/?$|index\.xml$)/i.test(h)) add(abs(h, b), a.textContent);
      if (out.length >= 5) break;
    }
  }
  return { feeds: out, title: (doc.querySelector('title')?.textContent || '').trim() };
}
