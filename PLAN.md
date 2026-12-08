# Nachlese – Plan

Ein moderner, kostenloser Nachfolger des Google Reader. Arbeitsname „Nachlese“; ein internationaler Name wird noch gesucht (Kandidaten: Headlinery, Newsnook, Readlane – Marke und Domain sind noch nicht geprüft).

## Was es schon gibt

`extension/` – fertige Chrome-Erweiterung (Version 1.4.0, Manifest V3), läuft beim Nutzer:

- Feeds abonnieren (Webseite oder Thema über Google News), OPML-Import/-Export, Ordner
- Ansichten: Kacheln, Liste, ganze Artikel; Lesebereich als Seitenpanel
- Pro Feed einstellbar, wie viel angezeigt wird (Vorschau / ganz); Volltext über Mozilla Readability
- Filter: Stummwörter, Duplikate ausblenden; Zähler am Icon; Tastenkürzel wie beim Google Reader
- Klick aufs Icon öffnet den Reader direkt (kein Dropdown)
- `manifest.json` enthält einen festen `key`, damit die Erweiterungs-ID gleich bleibt (der private Schlüssel liegt NICHT im Repo)

Gemeinsame Logik in `extension/shared.js` (Standardeinstellungen, Stummwörter, Duplikaterkennung, Sortierung) – für die Web-App wiederverwenden.

## Web-App (PWA) für Handy und Computer – Stand 08.12.2026

Ziel: installierbar auf iPhone, Android und PC, für viele Nutzer, öffentlich.

**Erledigt**
- `app/` – Web-App, aus der Erweiterung übernommen (`reader.js/css` fast unverändert, Server-Anbindung in `backend.js`, Start/Anmeldung/Wischgesten in `app.js`, Handy-Layout in `app.css`)
  - Handy: Seitenleiste als Schublade (☰ oder vom linken Rand wischen), Artikel bildschirmfüllend, im Artikel nach links/rechts wischen = nächster/vorheriger, große Tippflächen
  - PWA: `manifest.webmanifest` (inkl. „Teilen → Nachlese“ auf Android), `sw.js` (App offline verfügbar), Artikel und ungespeicherte Gelesen/Stern-Änderungen liegen in IndexedDB
  - Anmeldung per E-Mail: 6-stelliger Code **oder** Link (Code ist wichtig fürs iPhone, weil die installierte App Links aus Mails nicht öffnet)
  - Favicons über DuckDuckGo (`icons.duckduckgo.com`) – in der Datenschutzerklärung erwähnen
- `supabase/` – Backend im Projekt `ixjocwmvcffhbymatzez` (Frankfurt), alles schon eingespielt
  - `migrations/0001_init.sql`: Tabellen `feeds`, `items`, `subscriptions`, `item_states`, `settings`, RLS, Limit 500 Abos, Funktionen `sync(p_since)`, `set_states(p)`, `save_settings(p)`, `cleanup()`
  - `migrations/0002_cron.sql`: `pg_cron` alle 5 Min. → Edge Function `feed` (Kennwort im Vault `cron_secret` und als Function-Secret `CRON_SECRET`); nachts `cleanup()`
  - `functions/feed`: abonnieren (mit Feed-Erkennung), OPML-Import, Aktualisieren; SSRF-Schutz, 20 s Zeitlimit, 5 MB Größenlimit (`_shared/net.ts`); Parser in `_shared/parse.ts` (linkedom)
  - `functions/fulltext`: Volltext über Readability
  - Auth: Site-URL `https://emoose-gmbh.github.io/nachlese/`, deutsche Mail-Vorlage mit Code
- `.github/workflows/pages.yml`: veröffentlicht `app/` bei jeder Änderung auf `main`

**Deployen ohne Supabase-CLI** (Management-API, Schlüssel kommt aus dem Network Secret):
`curl -X POST "https://api.supabase.com/v1/projects/ixjocwmvcffhbymatzez/functions/deploy?slug=feed" -F 'metadata={"entrypoint_path":"feed/index.ts","name":"feed","verify_jwt":false}' -F file=@feed/index.ts;filename=feed/index.ts -F file=@_shared/net.ts;filename=_shared/net.ts -F file=@_shared/parse.ts;filename=_shared/parse.ts` (im Ordner `supabase/functions`). SQL über `POST /v1/projects/<ref>/database/query`.

**Offen**
- GitHub Pages einschalten (Repo → Settings → Pages → Source: „GitHub Actions“) und den Branch nach `main` mergen
- Test auf echten Geräten (iPhone „Zum Home-Bildschirm“, Android „App installieren“)
- Feed-Erkennung verbessern: manche Seiten (z. B. heise.de) verlinken ihren Feed nicht mehr auf der Startseite
- Ältere Artikel nachladen (die App lädt je Feed die letzten 100 aus 30 Tagen + alle markierten)
- Eigene Favicons statt DuckDuckGo (optional)

**Vor dem öffentlichen Start**
- Endgültiger Name und Domain (Nutzer prüft Marke über TMview/DPMA/USPTO); dann Site-URL/Redirects in Supabase Auth anpassen
- Impressum und Datenschutzerklärung
- Eigener E-Mail-Versand (SMTP-Anbieter) für die Anmelde-Mails – der eingebaute Versand von Supabase schafft nur wenige Mails pro Stunde

## Zugang für Claude-Sitzungen

- Cloud-Umgebung „nachlese“: erlaubt `api.supabase.com` und `ixjocwmvcffhbymatzez.supabase.co`.
- Supabase-Zugangsschlüssel: liegt in den Einstellungen der Umgebung (Network secret für `api.supabase.com`), nie im Repo oder Chat.

## Hinweise zur Zusammenarbeit

- Der Auftraggeber ist kein Programmierer: auf Deutsch, per du, einfach und ohne Fachbegriffe erklären. Vor großen Schritten kurz den Plan nennen und fragen.
- Es soll aufgeräumt, modern, minimalistisch und intuitiv sein.
- ZIP-Dateien der Erweiterung immer mit Versionsnummer im Namen (z. B. `nachlese-1.4.0.zip`), Dateien direkt in der ZIP-Wurzel.
