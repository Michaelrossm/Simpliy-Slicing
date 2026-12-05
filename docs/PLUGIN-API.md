# Simpliy Slicing – Plugin-API v1

## Grundsatz
Ein Plugin ist **reine Beschreibung** (JSON). Aus einem Paket wird nie JavaScript, Rust, DLL oder EXE ausgeführt. Alle Texte werden als Text angezeigt. Rust (`src-tauri/src/plugins.rs`) prüft, speichert und gibt Beiträge nur für aktivierte Plugins mit erteilten Berechtigungen heraus.

## Paket
ZIP mit der Endung `.simpliy-plugin`. Erlaubt sind genau `plugin.json` (Pflicht), `README.md`, `LICENSE.txt` im Wurzelverzeichnis. Höchstens 1 MB gepackt, 256 KB je Datei. Packen: `node tools/pack-plugin.mjs <Ordner>`.

## plugin.json
| Feld | Bedeutung |
|---|---|
| `format` | `"SimpliyPlugin"` |
| `apiVersion` | `1` |
| `id` | Kleinbuchstaben, Ziffern, `.` und `-`, 3–64 Zeichen |
| `name`, `author`, `description` | Pflichttexte |
| `version` | SemVer |
| `simpliy` | `{"min": "0.0.1-alpha.3", "max": optional}` |
| `permissions` | Liste, siehe unten |
| `contributes` | Beiträge, siehe unten (die „bereitgestellten Funktionen“) |

## Berechtigungen (standardmäßig verweigert)
| Name | Erlaubt |
|---|---|
| `gcode.read` | Baustein `gcodeReport` liest die geladene Vorschau |
| `calibration.templates` | `calibrationTemplates` |
| `profiles.materials` | `materials` (Übernahme nur per Klick) |

Reserviert und in v1 **nicht verfügbar** (Plugin gilt als inkompatibel): `network`, `externalTools`, `firmware.flash`, `gcode.write`.
Verlangt ein Update neue Berechtigungen, wird das Plugin deaktiviert, bis der Benutzer erneut zustimmt.

## Beiträge (`contributes`)
- `menu`: `[{id, title, view}]` – Knopf in der Erweiterungsliste.
- `views`: `[{id, title, blocks}]`; Bausteine: `{type:"text", text}`, `{type:"gcodeReport", metrics}`, `{type:"templates"}`, `{type:"materials"}`, `{type:"settings"}`.
  - `metrics`: `time, layers, filamentLength, filamentVolume, filamentWeight, cost, segments, speed, roles, layerSegments` (`cost` nutzt die Einstellung `pricePerKg`).
- `settings`: `[{key, label, type: "number"|"text"|"bool", default, min?, max?}]` – gespeichert, exportier- und importierbar.
- `calibrationTemplates`: `[{id, name, description?, tab: "pads"|"box", shared?, pads?, box?}]` – nur Zahlen in bekannten Feldern; Start-/Endcode sind nicht setzbar.
- `materials`: `[{name, type?, manufacturer?, settings}]` – nur `filament_*` und die vier Temperaturwerte, nie G-Code.

## Verträglichkeit
Neue Felder auf oberster Ebene dürfen ignoriert werden. Neue Beiträge oder Berechtigungen machen ein Plugin in älteren Versionen „inkompatibel“ (nicht fehlerhaft). API 1 wird nur erweitert; brechende Änderungen erhalten API 2.

## Speicherung
`%APPDATA%/SimpliySlicing/plugins/p-<id>/v-<version>/`, Liste in `state.json`. Installation über Zwischenordner und Umbenennen. Die vorige Version bleibt für „Zurück zu …“. Deinstallieren entfernt alle Versionen und Einstellungen. Projekte hängen nicht von Plugins ab: Übernommene Materialien und Kalibrierwerte sind gewöhnliche Simpliy-Daten.

## Sicherer Start
`simpliy-slicing.exe --ohne-plugins` oder Umgebungsvariable `SIMPLIY_NO_PLUGINS=1`. Beim normalen Start wird nichts von Plugins geladen; erst das Öffnen von „Erweiterungen“ liest die Liste.

## Nicht in v1
Eigene Werkzeugbereiche neben der 3D-Ansicht, Drucker- und Qualitätsprofile, Netzwerk, externe Programme (z. B. Klipper-Builder), G-Code-Änderungen, Exportformate, Updateprüfung. Für ausführbare Erweiterungen wäre zuerst eine isolierte Laufzeit nötig (z. B. WASM mit Speicher- und Zeitlimit, nur ausdrücklich übergebene Daten); sie ist nicht eingebaut.
