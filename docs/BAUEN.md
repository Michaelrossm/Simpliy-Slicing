# Aus dem Quellcode bauen (Windows)

## Voraussetzungen
| Werkzeug | Geprüft mit |
|---|---|
| Windows 11, x64 | 10.0.26300 |
| Node.js mit npm | Node 22 LTS (wie in der CI; geprüft 22.22.0 mit npm 11.20.0) und Node 26.13.0 |
| Rust (stable, MSVC) | rustc 1.95.0, cargo 1.95.0 |
| Visual Studio Build Tools, Arbeitslast „Desktopentwicklung mit C++“ | vorhanden, Version nicht festgehalten |
| Microsoft Edge WebView2 Runtime | zum Starten |
| PrusaSlicer 3.0 (separat, unverändert) | 3.0.0-beta1, zum Slicen und für Engine-/GUI-Tests |

Andere Versionen können funktionieren, sind aber nicht geprüft.

## Bauen
```
npm ci
npm run check:js
npm test
cargo test --release --locked --lib --manifest-path src-tauri/Cargo.toml
npx tauri build --no-bundle
```
Ergebnis: `src-tauri/target/release/simpliy-slicing.exe`. `npm run build` erzeugt zusätzlich den Installer unter `src-tauri/target/release/bundle/`.
Die Abhängigkeiten kommen ausschließlich aus `package-lock.json` und `src-tauri/Cargo.lock`; der erste Lauf lädt sie aus den Paketquellen.

## Tests mit Engine und Oberfläche
Zusätzlich nötig: Playwright, global installiert (`npm install -g playwright`).
```
node tools/run-all-tests.mjs --engine <Pfad zu PrusaSlicer.exe>
node tools/run-all-tests.mjs --passend <Sicherungsordner> --engine <Pfad>
```
Die GUI-Tests erzeugen einen neutralen Testarbeitsbereich (`tools/e2e/_arbeitsbereich.mjs`) und lesen nie den Arbeitsbereich des Benutzers.
Einzelnes Skript: Umgebungsvariable `SIMPLIY_TEST_ENGINE` setzen, dann `node tools/e2e/freigabe.mjs`.
Einige Engine-Tests brauchen zusätzliche Eingabedateien und werden sonst mit Grund als übersprungen oder abgedeckt aufgeführt.

## Release-Vorbereitung
```
node tools/release-check.mjs --liste     # Komponentenliste neu erzeugen
node tools/release-check.mjs             # Prüfübersicht
node tools/release-check.mjs --export <leerer Ordner>   # genau den Quellstand für einen Probebau kopieren
```
Vor einer Veröffentlichung zusätzlich die volle Testreihe auf dem eingefrorenen Stand laufen lassen und die offenen Punkte aus der Übersicht klären.

## macOS (experimentell, ungetestet)
Die `.dmg` wird nur im privaten Quellcode-Repository gebaut: Zweig `mac-test` (`Builder.cmd`, Punkt 4; Ablauf `.github/workflows/build-mac.yml`). Die App ist nicht signiert und muss beim ersten Start unter Systemeinstellungen → Datenschutz & Sicherheit mit „Dennoch öffnen“ freigegeben werden. Die Engine installiert Simpliy selbst aus Prusas `.dmg`.
