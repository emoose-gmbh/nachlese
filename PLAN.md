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

## Nächster Schritt: Web-App (PWA) für Handy und Computer

Ziel: installierbar auf iPhone, Android und PC, für viele Nutzer, öffentlich.

**Frontend** (Ordner `app/`, gehostet über GitHub Pages aus diesem Repo, später eigene Domain per CNAME)
- Oberfläche der Erweiterung übernehmen (`reader.html/css/js`), Handy-Layout ergänzen (Seitenleiste als Schublade, Wischgesten, große Tippflächen)
- PWA: `manifest.webmanifest`, Service Worker (Offline-Lesen der zuletzt geladenen Artikel), Icons
- Anmeldung per E-Mail (Magic Link) über Supabase Auth
- OPML-Import, damit Nutzer ihre Feeds aus der Erweiterung oder aus Feedly mitnehmen können

**Backend: Supabase** (Projekt „nachlese“, Region Frankfurt)
- Tabellen: `feeds` (gemeinsam, jeder Feed nur einmal), `items` (gemeinsam), `subscriptions` (Nutzer ↔ Feed, Ordner, eigener Titel, Anzeige-Einstellung), `item_states` (gelesen/Stern pro Nutzer), `settings` (pro Nutzer)
- Row Level Security überall; Nutzer sehen nur ihre eigenen Abos und Zustände
- Edge Function `fetch-feed`: Feed laden und parsen (RSS/Atom/RDF/JSON Feed, Zeichensätze, Feed-Erkennung aus HTML), Schutz vor SSRF (keine privaten IPs), Zeitlimits, Größenlimit
- Edge Function `fulltext`: Volltext über Readability (der Browser kann fremde Seiten wegen CORS nicht direkt laden)
- `pg_cron`: alle 30 Minuten aktive Feeds aktualisieren (ETag / If-Modified-Since)
- Limits gegen Missbrauch, z. B. höchstens 500 Feeds pro Nutzer

**Vor dem öffentlichen Start**
- Endgültiger Name und Domain (Nutzer prüft Marke über TMview/DPMA/USPTO)
- Impressum und Datenschutzerklärung
- Eigener E-Mail-Versand (SMTP-Anbieter) für die Anmelde-Mails

## Zugang für Claude-Sitzungen

- Cloud-Umgebung „nachlese“: erlaubt `api.supabase.com`. Der Host des Supabase-Projekts (`<ref>.supabase.co`) muss ergänzt werden, sobald die Projekt-ID bekannt ist.
- Supabase-Zugangsschlüssel: liegt in den Einstellungen der Umgebung (Network secret für `api.supabase.com`), nie im Repo oder Chat.

## Hinweise zur Zusammenarbeit

- Der Auftraggeber ist kein Programmierer: auf Deutsch, per du, einfach und ohne Fachbegriffe erklären. Vor großen Schritten kurz den Plan nennen und fragen.
- Es soll aufgeräumt, modern, minimalistisch und intuitiv sein.
- ZIP-Dateien der Erweiterung immer mit Versionsnummer im Namen (z. B. `nachlese-1.4.0.zip`), Dateien direkt in der ZIP-Wurzel.
