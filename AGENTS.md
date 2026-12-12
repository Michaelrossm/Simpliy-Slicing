# Simpliy Slicing – Arbeitsanweisung (Codex, Claude und andere Agenten)

Diese Datei ist die gemeinsame, verbindliche Regelquelle. `CLAUDE.md` bindet sie ein, `CODEX.md` verweist darauf.
Vorlagen für Aufträge: [docs/PROMPTS.md](docs/PROMPTS.md).

## 1. Projekt in einem Absatz
**Simpliy Slicing** (Schreibweise immer so) ist eine Windows-Desktop-Anwendung: Rust + Tauri 2 + WebView, Oberfläche als ES-Module ohne Build-Schritt, 3D mit three.js. Geslicet wird mit einer separat installierten, unveränderten **PrusaSlicer-3.0-Engine** über die Kommandozeile. Eigene Stützen, Zonen und G-Code-Prüfungen liegen in Rust. Frühe Alpha, AGPL-3.0-or-later.

## 2. Wo was liegt
| Ort | Inhalt |
|---|---|
| `frontend/core/` | Reine Logik ohne DOM, three.js und `state` |
| `frontend/actions/` | Aktionen je Thema, Abhängigkeiten nur über `env` |
| `frontend/ui/` | Darstellung, Dialoge, 3D-Ansicht, Sprache (`i18n.js`) |
| `frontend/app.js` | Verdrahtung. Keine neue Fachlogik |
| `src-tauri/src/` | Befehle, Engine-Aufruf, G-Code, `supports/`, `zones/` |
| `tests/` | JavaScript-Tests (`node --test`) |
| `tools/` | Prüf-, Katalog- und E2E-Skripte |

Mehr dazu: [docs/ENTWICKLER-LEITFADEN.md](docs/ENTWICKLER-LEITFADEN.md), [docs/BAUEN.md](docs/BAUEN.md).
`ENTWICKLUNGSSTAND.md` ist sehr groß: nur gezielt durchsuchen oder das Ende lesen.

## 3. Ablauf für jede Änderung
1. **Verstehen:** betroffene Dateien und Tests lesen. Ursache belegen, bevor etwas geändert wird.
2. **Sichern:** Ordner `Testprotokolle/backup-<datum>-<thema>` mit `frontend`, `src-tauri/src`, `tools`, `tests`.
3. **Ändern:** so klein wie möglich. Neue Logik zuerst in `core/` bzw. einem Rust-Modul, mit Test.
4. **Prüfen:** siehe Abschnitt 4.
5. **Berichten:** was geändert wurde, was geprüft wurde, was **nicht** geprüft wurde, was offen ist.

## 4. Prüfen
```
npm run check:js
npm test
cargo test --release --locked --lib --manifest-path src-tauri/Cargo.toml
node tools/run-all-tests.mjs --passend <Sicherung> --engine <PrusaSlicer.exe>
```
- **Nur sinnvolle Tests** (Vorgabe des Nutzers, 2026-12-05): normalerweise `--passend`. Die volle Regression (rund 90 Minuten) nur auf ausdrücklichen Wunsch oder vor Freigabe/Installation. Nach einem Fehlschlag nur den betroffenen Test wiederholen.
- E2E-Tests nutzen die gebaute EXE: nach Änderungen zuerst neu bauen (`npx tauri build --no-bundle`), die alte EXE vorher nach `Sicherungen/` kopieren.
- `check:js` prüft nur Syntax. Neue Namen, Importe und Objektschlüssel selbst nachprüfen.
- Nicht gelaufene Tests nie als bestanden ausgeben.

## 5. Feste Regeln
**Architektur**
- Kein Tkinter, kein Python-HTTP-Server. Kein Engine-Fork ohne nachgewiesenen Bedarf.
- `core/` importiert nie aus `ui/` oder `actions/`.
- Engine immer mit `--datadir`, Argumente als Liste, nie als Shell-Zeichenkette.

**Oberfläche**
- Bedienaufbau: links Modelle/Prozesse, Mitte 3D, rechts außen Icon-Leiste, daneben einblendbares Toolpanel, unten Schnellleiste. Keine fremden Markenassets, fremde Slicer-Marken nicht in Oberfläche oder Code nennen.
- Deutsche Texte; Englisches in `i18n.js`, jeder Schlüssel genau einmal.
- Keine `alert`/`confirm`/`prompt`, sondern `notify`, `confirmRemove`, `askName`.
- Parameter in normalen Registerkarten. Auto-Konfiguration ist eine Sammlung von Wertzuweisungen, kein zweiter Parametereditor; Priorität deterministisch.

**Daten und Sicherheit**
- Prusa-Originalprofile nie überschreiben. Eigene Profile als `.simpliyprofile`, Prusa-INI nur Import.
- `%APPDATA%/SimpliySlicing/workspace.json` nie unbemerkt migrieren oder löschen; vor Schemawechsel sichern.
- Keine Secrets, privaten Pfade oder Druckerzugänge in Code, Export oder Logs.
- Nicht umgesetzte Funktionen sichtbar als solche kennzeichnen. Nie G-Code vortäuschen.
- Sicherheitsprüfungen (Endkontrolle, Kollision, Stützenprüfung) nicht abschwächen, damit ein Test grün wird.

**Git und Veröffentlichung**
- Commit, Push, Release oder Löschen von Nutzerdaten nur auf ausdrücklichen Auftrag.
- SSC Cleaner gehört nicht zu diesem Projekt.

## 6. Fertig heißt
Ursache benannt, Änderung umgesetzt, passende Tests grün, Doku bei geändertem Verhalten angepasst, offene Punkte genannt.
