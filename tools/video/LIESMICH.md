# Erklärvideos automatisch erstellen (YouTube-fertig)

Einmal programmiert, beliebig oft **ohne KI und ohne Tokenverbrauch** wiederholbar. Playwright steuert die echte Simpliy-App (WebView2, Debug-Port),
der Chromium-Screencast geht direkt in ffmpeg (keine Bilddateien auf der Platte). Produktivcode, Prusa-Engine und dein Arbeitsbereich bleiben unberührt.
OBS wird nicht verwendet.

Voraussetzung (einmalig, global): `npm install -g playwright ffmpeg-static` und `npx playwright install chromium`.
Die Simpliy-EXE: `src-tauri/target/release/simpliy-slicing.exe` (oder `--exe <Pfad>`). Internet ist nur für die Videos `ersteinrichtung` und `komplett` nötig (Engine-Download).

```
node tools/video/erstellen.mjs                 alle Szenarien
node tools/video/erstellen.mjs stuetzen        ein Szenario (mehrere Namen möglich)
node tools/video/erstellen.mjs --liste         Szenarien anzeigen
```

## Ergebnis (dauerhaft in `videos/youtube/<name>/`)

| Datei | Inhalt |
|---|---|
| `<name>.mp4` | 15 FPS konstant, höchstens 1920 × 1080, H.264 High (CRF 23), AAC (stumm), yuv420p, BT.709, Keyframe alle 2 s, faststart |
| `<name>.de.srt`, `<name>.en.srt` | Untertitel (SRT) |
| `<name>.sprechertext.de.md`, `.en.md` | Sprechertexte mit Zeitangaben, verfügbarer Sprechdauer und Wortzahl |
| `<name>.youtube.de.md`, `.en.md` | Titel, Beschreibung mit Kapiteln (0:00-Format), Tags |
| `<name>.vorschaubild.de.jpg`, `.en.jpg` | Vorschaubilder 1280 × 720 mit Titel |
| `videos/youtube/bericht.md`, `index.json` | Ergebnis aller Prüfungen, Übersicht der Videos |

Alle Videos haben dasselbe **Intro** (Logo, Titel zweisprachig) und **Outro**. Die Untertitel sind nicht eingebrannt (YouTube bekommt die SRT-Dateien);
`--einbrennen de|en` erzeugt zusätzlich Fassungen mit Untertiteln im Bild unter `videos/einbrand/`.

Optionen: `--crf 0-51` (23), `--preset veryfast`, `--ausgabe <Ordner>`, `--exe <Pfad>`, `--verbinden <Port>` (laufende App mit Debug-Port nutzen).

## Automatische Prüfungen (stehen im Bericht, Fehler setzen den Exit-Code auf 2)

- Format: Codec, Pixelformat, Größe ≤ 1920 × 1080, genau 15 FPS, AAC-Spur.
- Texte: Deutsch und Englisch bei jeder Textstelle vorhanden, keine Überlappung, Lesegeschwindigkeit (≤ 17 Zeichen/s) und Sprechtempo (≤ 3 Wörter/s) als Hinweise.
- YouTube-Kapitel: bei 0:00 beginnend, mindestens drei, jedes mindestens 10 s.
- Lesbarkeit: Layout 1440 × 810 CSS-Pixel × 4/3 = 1920 × 1080; erklärte (hervorgehobene) Elemente müssen im fertigen Bild mindestens 12 px Schrift haben.
- Datenisolierung: Fingerabdruck von `%APPDATA%\SimpliySlicing`, `%LOCALAPPDATA%\SimpliySlicing` und der portablen Engine vor und nach jedem Video; jede Änderung ist ein Fehler.
  Jedes Video läuft mit eigenem `APPDATA` und WebView2-Ordner im Temp-Ordner (danach gelöscht), Szenarien mit `frisch = true` auch mit leerem `LOCALAPPDATA`.

## Szenario schreiben (`szenarien/<name>.mjs`)

Ein Szenario exportiert `meta` (Titel und Beschreibung in `de` und `en`, `tags`) und eine Funktion. Optionale Schalter: `frisch` (leerer Engine-Ordner, die fest
hinterlegte portable Engine wird nur in der Demonstrationsumgebung „nicht gefunden“) und `willkommen` (Willkommensdialog gehört zum Video).
Dateien mit `_` am Anfang (z. B. `_gemeinsam.mjs`) enthalten gemeinsame Abschnitte und sind keine Videos.

```js
export default async function (v) {
  v.kapitel('Titel', 'Title');                                   // YouTube-Kapitel (mindestens drei, je 10 s; das erste gilt ab 0:00)
  await v.untertitel('Deutscher Text', 'English text', 3000);    // Textstelle: SRT + Sprechertext; Mindestdauer aus der Lesezeit automatisch
  await v.zeige('[data-action=open-process]');                   // Zeiger hinbewegen, gelb umranden (misst auch die Lesbarkeit)
  await v.klick('[data-action=open-calibration]');
  await v.eingabe('[data-field=name]', 'Text');                  // Feld füllen    v.tippe(): Zeichen für Zeichen
  await v.waehle('select[data-preview=rate]', '16');             // Auswahlfeld    v.setzeRegler('#preview-layer', 40): Schieberegler
  await v.kameraAnsicht('iso');  await v.kameraDrehen(160, -50);  await v.kameraZoom(-2);
  await v.warteAuf('.process-dialog');  await v.warteBis(() => …, arg);
  await v.uebersprungen(() => …);                                // lange Wartezeit (Download, Rechnen) aus dem Video schneiden
  await v.befehlAntwort('choose_models', [{path, name}]);        // native Dateiauswahl durch feste Antwort ersetzen (kein Windows-Dialog)
  await v.vorschaubild(meta.titel);                              // Vorschaubild de/en von diesem Bild
  const text = await v.lies('.d-info');                          // Programmzustand lesen, um Aktionen zu prüfen
}
```

Manuelles Setzen von Stützen nutzt **Modellkoordinaten** statt Bildschirmpositionen: `v.beobachte('support_hover')`, dann `v.sondiere()` (die Oberfläche meldet
bei jeder Mausposition die Modellkoordinaten), `v.naechsteProbe(proben, [x, y, z])` wählt den Bildpunkt; das Ergebnis wird an der Übersicht („N manuell“) geprüft.

Erklärungen in den Szenarien stammen aus dem Quellcode (Kommentare am Dateianfang nennen die Quellen); Funktionen werden nicht aus Symbolen abgeleitet.

## Dateien

`erstellen.mjs` (Befehl, App-Start, Prüfungen, Bericht) · `grundfunktionen.mjs` (Werkzeuge für Szenarien) · `aufnahme.mjs` (Screencast → ffmpeg) ·
`ausgabe.mjs` (SRT, Sprechertext, YouTube-Texte, Textprüfungen) · `optionen.mjs` (Befehlszeile, ffmpeg-Argumente, Formatprüfung). Tests: `tests/video-*.test.mjs`.
