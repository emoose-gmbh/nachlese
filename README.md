<p align="center"><img src="app/icons/icon192.png" width="96" alt="Nachlese"></p>

<h1 align="center">Nachlese</h1>

<p align="center">
  A free, modern successor to Google Reader – for your phone and your computer.<br>
  <a href="https://emoose-gmbh.github.io/nachlese/"><b>Open the app</b></a> · <a href="#deutsch">Deutsch</a>
</p>

---

## English

Nachlese brings all your favorite websites, blogs and news sources together in one place. No ads, no algorithm, no tracking – just the latest articles, in the order they were published.

### Features

- **Follow any website** – just type its address (e.g. `theverge.com`), Nachlese finds the feed by itself. Or follow a **topic** and get matching news from Google News.
- **Folders, stars, search** and three views: cards, list or full articles.
- **Full text** – for feeds that only show a teaser, Nachlese loads the whole article for you.
- **Hide what you don't want** – mute words in headlines and hide duplicate stories.
- **Synced everywhere** – your subscriptions, stars and read articles are the same on all your devices.
- **Works offline** – articles you have already loaded stay readable without internet.
- **Keyboard shortcuts** like in Google Reader (`j`/`k`, `s`, `m`, `v` …) and swipe gestures on your phone.
- **Bring your subscriptions** – import an OPML file from Feedly, Inoreader, an old Google Reader export or any other reader.

### Getting started

1. Open **<https://emoose-gmbh.github.io/nachlese/>** and sign in with your email address. There's no password: you get a code by email.
2. Add your first website with **+**, or import your OPML file under **Settings**.
3. Install it as an app:
   - **iPhone/iPad (Safari):** Share button → *Add to Home Screen*. When signing in inside the installed app, use the **code** from the email.
   - **Android (Chrome):** Menu ⋮ → *Install app*.
   - **Computer (Chrome/Edge):** install icon in the address bar.

### Chrome extension

The folder [`extension/`](extension/) contains a standalone Chrome extension (Manifest V3) that works entirely in your browser, without an account. Instructions (German): [`extension/ANLEITUNG.md`](extension/ANLEITUNG.md).

### How it's built

| Part | Folder | Technology |
|---|---|---|
| Web app (PWA) | [`app/`](app/) | Plain HTML, CSS and JavaScript – no build step. Hosted on GitHub Pages. |
| Backend | [`supabase/`](supabase/) | [Supabase](https://supabase.com): Postgres with row level security, Edge Functions (Deno) for fetching feeds and full text, `pg_cron` for regular updates. |
| Chrome extension | [`extension/`](extension/) | Manifest V3 |

Each feed is fetched only once for all users. Every user only sees their own subscriptions and reading state. More details: [`PLAN.md`](PLAN.md) (German).

### License

[MIT](LICENSE) – free to use, change and share.

---

<a id="deutsch"></a>

## Deutsch

Nachlese bringt all deine Lieblingsseiten, Blogs und Nachrichtenquellen an einem Ort zusammen. Ohne Werbung, ohne Algorithmus, ohne Tracking – einfach die neuesten Artikel, in der Reihenfolge, in der sie erschienen sind.

### Was Nachlese kann

- **Jede Website abonnieren** – einfach die Adresse eintippen (z. B. `tagesschau.de`), den Feed sucht Nachlese selbst. Oder ein **Thema** verfolgen und passende Nachrichten aus Google News bekommen.
- **Ordner, Sterne, Suche** und drei Ansichten: Kacheln, Liste oder ganze Artikel.
- **Ganzer Text** – zeigt ein Feed nur den Anfang, lädt Nachlese den ganzen Artikel nach.
- **Ausblenden, was nervt** – Stichwörter in Überschriften stummschalten und doppelte Meldungen verstecken.
- **Überall gleich** – Abos, Sterne und Gelesenes sind auf all deinen Geräten gleich.
- **Offline lesen** – schon geladene Artikel bleiben ohne Internet lesbar.
- **Tastenkürzel** wie beim Google Reader (`j`/`k`, `s`, `m`, `v` …) und Wischgesten auf dem Handy.
- **Abos mitnehmen** – OPML-Datei aus Feedly, Inoreader, einem alten Google-Reader-Export oder jedem anderen Reader importieren.

### So geht's los

1. **<https://emoose-gmbh.github.io/nachlese/>** öffnen und mit deiner E-Mail-Adresse anmelden. Ein Passwort gibt es nicht: Du bekommst einen Code per E-Mail.
2. Mit **+** die erste Website hinzufügen oder unter **Einstellungen** deine OPML-Datei importieren.
3. Als App installieren:
   - **iPhone/iPad (Safari):** Teilen-Symbol → *Zum Home-Bildschirm*. Bei der Anmeldung in der installierten App den **Code** aus der E-Mail eingeben.
   - **Android (Chrome):** Menü ⋮ → *App installieren*.
   - **Computer (Chrome/Edge):** Installieren-Symbol in der Adresszeile.

### Chrome-Erweiterung

Im Ordner [`extension/`](extension/) liegt eine eigenständige Chrome-Erweiterung, die ganz ohne Konto im Browser läuft. Anleitung: [`extension/ANLEITUNG.md`](extension/ANLEITUNG.md).

### Technik

Web-App in [`app/`](app/) (HTML, CSS, JavaScript ohne Build-Schritt, über GitHub Pages), Server auf [Supabase](https://supabase.com) in [`supabase/`](supabase/). Jeder Feed wird nur einmal für alle abgeholt; jeder sieht nur seine eigenen Abos. Mehr in [`PLAN.md`](PLAN.md).

### Lizenz

[MIT](LICENSE) – frei nutzbar, veränderbar und weitergebbar.
