// Nachlese – fremde Seiten sicher laden: keine privaten Adressen, Zeitlimit, Größenlimit.

const UA = 'Mozilla/5.0 (compatible; Nachlese/1.0; +https://github.com/emoose-gmbh/nachlese)';
export const MAX_BYTES = 5 * 1024 * 1024;

export class FetchError extends Error {}

function ipv4Private(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some(n => isNaN(n))) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}
function ipv6Private(ip: string): boolean {
  const s = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (s === '::' || s === '::1') return true;
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (m) return ipv4Private(m[1]);
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s) || s.startsWith('64:ff9b:') || s.startsWith('2001:db8');
}

async function checkHost(url: URL) {
  if (!['http:', 'https:'].includes(url.protocol)) throw new FetchError('Nur http- und https-Adressen sind erlaubt.');
  if (url.port && !['80', '443', '8080', '8443'].includes(url.port)) throw new FetchError('Dieser Port ist nicht erlaubt.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^[\d.]+$/.test(host)) { if (ipv4Private(host)) throw new FetchError('Diese Adresse ist nicht erlaubt.'); return; }
  if (host.includes(':')) { if (ipv6Private(host)) throw new FetchError('Diese Adresse ist nicht erlaubt.'); return; }
  if (!host.includes('.') || /\.(local|internal|localhost|lan|home|corp)$/i.test(host)) throw new FetchError('Diese Adresse ist nicht erlaubt.');
  const ips: string[] = [];
  for (const t of ['A', 'AAAA'] as const) {
    try { ips.push(...await Deno.resolveDns(host, t)); } catch { /* kein Eintrag */ }
  }
  if (!ips.length) throw new FetchError('Seite nicht erreichbar (Adresse unbekannt)');
  if (ips.some(ip => ip.includes(':') ? ipv6Private(ip) : ipv4Private(ip))) throw new FetchError('Diese Adresse ist nicht erlaubt.');
}

export function decode(buf: Uint8Array, contentType: string | null): string {
  let enc = /charset=["']?([\w-]+)/i.exec(contentType || '')?.[1];
  if (!enc) {
    const head = new TextDecoder('latin1').decode(buf.slice(0, 4096));
    enc = /<\?xml[^>]+encoding=["']([\w-]+)["']/i.exec(head)?.[1] || /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try { return new TextDecoder(enc || 'utf-8').decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); }
}

export interface Fetched { notModified?: boolean; text?: string; finalUrl?: string; etag?: string | null; lastModified?: string | null; contentType?: string | null }

export async function safeFetch(input: string, opts: { etag?: string | null; lastModified?: string | null; timeoutMs?: number; accept?: string } = {}): Promise<Fetched> {
  const deadline = Date.now() + (opts.timeoutMs ?? 20000);
  let url = new URL(input);
  for (let hop = 0; hop < 6; hop++) {
    await checkHost(url);
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Accept: opts.accept || 'application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/xml;q=0.9, text/html;q=0.8, */*;q=0.5',
      'Accept-Language': 'de,en;q=0.8',
    };
    if (hop === 0 && opts.etag) headers['If-None-Match'] = opts.etag;
    if (hop === 0 && opts.lastModified) headers['If-Modified-Since'] = opts.lastModified;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.max(1000, deadline - Date.now()));
    try {
      let res: Response;
      try {
        res = await fetch(url, { headers, redirect: 'manual', signal: ctrl.signal });
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw new FetchError('Zeitüberschreitung – die Seite hat nicht geantwortet');
        throw new FetchError('Seite nicht erreichbar');
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        await res.body?.cancel();
        url = new URL(res.headers.get('location')!, url);
        continue;
      }
      if (res.status === 304) { await res.body?.cancel(); return { notModified: true }; }
      if (!res.ok) {
        await res.body?.cancel();
        throw new FetchError(res.status === 404 ? 'Adresse nicht gefunden (404)' : 'Server antwortet mit Fehler ' + res.status);
      }
      const len = Number(res.headers.get('content-length') || 0);
      if (len > MAX_BYTES) { await res.body?.cancel(); throw new FetchError('Die Seite ist zu groß.'); }
      const reader = res.body!.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        let r;
        try { r = await reader.read(); } catch { throw new FetchError('Zeitüberschreitung – die Seite hat nicht geantwortet'); }
        if (r.done) break;
        total += r.value.length;
        if (total > MAX_BYTES) { await reader.cancel(); throw new FetchError('Die Seite ist zu groß.'); }
        chunks.push(r.value);
      }
      const buf = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) { buf.set(c, o); o += c.length; }
      const ct = res.headers.get('content-type');
      return { text: decode(buf, ct), finalUrl: url.href, etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified'), contentType: ct };
    } finally { clearTimeout(timer); }
  }
  throw new FetchError('Zu viele Weiterleitungen');
}

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });
}
