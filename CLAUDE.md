# Practice Hub: Karte für Claude

Übe App für Schlagzeug und Gitarrenschüler. Ein Cloudflare Worker liefert die PWA aus `public/` und die API unter `/api/*`, Datenbank D1. Kein Build Schritt. Öffentliches Repo: nie Schülerdaten, Codes oder Schlüssel hinein.

## Sparsam lesen
- `public/index.html` hat rund 456.000 Zeichen (über 100.000 Token). Nie ganz lesen. Erst suchen, dann nur den Bereich lesen (Read mit offset und limit).
- Zeilen sind bis 1.200 Zeichen lang: Suchtreffer immer mit `| cut -c1-160` kürzen.
- Abschnitte der App: `grep -nE '^// (-----|=====)' public/index.html | cut -c1-140`
- Funktion finden: `grep -nE 'function NAME\b' public/*.js public/index.html worker/src/*.js | cut -c1-160`
- API Route finden: `grep -n "'/api/ROUTE" worker/src/index.js | cut -c1-160`
- Nicht lesen, außer die Aufgabe betrifft sie: `*.png`, `public/samples/`, `public/fonts/`, `tools/kurse/*.json`, `tools/ireal/`, `worker/package-lock.json`.

## Wo was steht
| Thema | Datei |
|---|---|
| Oberfläche für Lehrer, Schüler, Eltern (HTML, CSS, JS) | `public/index.html` |
| Noten, Beat Editor, Wiedergabe, Metronom Klick | `public/notation.js` |
| Akkorde, Tabs, Schlagmuster, Stimmgerät | `public/guitar.js` |
| Song Roadmap | `public/roadmap.js`, `worker/src/roadmap.js` |
| Wochen Serie, Erinnerungen | `public/progress.js`, `worker/src/progress.js` |
| Lernspiele | `public/notenspiel.html`, `notenwerte.html`, `hoerspiel.html`, `taktspiel.html`, `songform.html`, dazu `game-audio.js`, `game-time.js` |
| Tonart eines YouTube Tabs verschieben | `public/transpose.js` |
| Offline Cache und Version | `public/sw.js` |
| API Routen, Login, Rechte, Cron | `worker/src/index.js` (Funktion `route`) |
| Reste gelöschter Schüler zählen und entfernen | `worker/src/leftovers.js` |
| Tabellen | `worker/src/schema.js`, dazu Schemas in `songs.js`, `course.js`, `progress.js` |
| Songs, Setlists, Bausteine | `worker/src/songs.js` |
| Kurse, Missionen, zwei Instrumente | `worker/src/course.js`, `missions.js`, `instr.js` |
| Notenbild einlesen, Push | `worker/src/transcribe.js`, `webpush.js` |

Übezeit Logik in `index.html`: `guardTick`, `closeGap`, `unconfAskHTML`, `finishOrphan`.

## Regeln beim Ändern
- Ein Zweig pro Änderung (`claude/<thema>`). Push auf main ist sofort live, nur nach Otis Ja. Merge mit `--no-ff`.
- Bei App Änderungen die Version gleich hochzählen: `ph-vNNN` in `public/sw.js` und jedes `?v=NNN` in sw.js, index.html, notenspiel.html, notenwerte.html. `game-audio.js` und `game-time.js` haben eigene Nummern. Ein Worker Test prüft das.
- Datenbank nur erweitern: `CREATE IF NOT EXISTS`, neue Spalten als eigene Tabelle, Migrationen wiederholbar.
- Rechte prüft der Worker bei jeder Anfrage. Die Schüler ID kommt aus dem Token, nie aus der Anfrage.

## Testen
- Server: `node --test --test-reporter=dot worker/test/worker.test.mjs`
- Browser: Dev Server neu starten (`node tools/dev-server.mjs`), dann `node tools/e2e.cjs 2>&1 | tail -15`, dazu die passende `tools/e2e-vNNN.cjs`.
- Danach erzeugte Bilder zurücksetzen: `git checkout -- '*.png'`

Aktueller Stand und Offenes stehen nicht hier, sondern im Projekt OTI HQ: "claude/14-12-2026 practice-hub-stand.md". Diese Datei nur ändern, wenn sich der Aufbau ändert.
