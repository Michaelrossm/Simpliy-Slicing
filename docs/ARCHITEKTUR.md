# Simpliy Slicing v0.8 – Architekturentscheidung

Der Wechsel zu Tkinter (v0.5–v0.7) war eine temporäre Abweichung. Die verbindliche Zielarchitektur ist jetzt:

```
[ Tauri-Nativfenster / Windows WebView2 ]
       │ HTML / CSS / JavaScript / WebGL später
       ▼
[ Profil- und Auto-Configure-Editor ]
       │ invoke (Tauri)
       ▼
[ Rust-Dienstlogik: lokale Profile, Import/Export, Prozesse ]
       │ später: vorgeprüfte CLI-Argumente / temporäre Dateien
       ▼
[ Extern installierter PrusaSlicer 3.0 – C++ – Headless Slicing ]
```

Prusa wird **nicht** in unsere EXE eingebettet oder über die GUI ferngesteuert. Native Prusa-Toolpanels werden später durch unsere kontextabhängigen Werkzeuge nachgebaut und an die vorhandenen Schnittstellen angepasst, nicht durch die ursprünglichen wxWidgets in eine WebView transplantiert. Dies ist viel Entwicklungsarbeit: Die CLI bildet nicht automatisch alle GUI-Aktionen ab.

Derzeit gibt es kein echtes Slicing und keine druckfähigen Support-Objekte. Alle UI-Felder sind zunächst geplanter Zustand. Verbindliche Prusa-Funktionsparität kann erst nach CLI-Verifikation und Ergebnistests behauptet werden.

## Aufbau des Codes (Stand 2026-11-28)

Orientiert an PrusaSlicer: ein Kern ohne Oberfläche, darüber die Oberfläche, getrennt getestet.

| PrusaSlicer | Simpliy Slicing |
|---|---|
| `src/libslic3r` (Kern, keine GUI) | `frontend/core/` (reine Logik) und `src-tauri/src` (Engine-Aufruf, G-Code, Stützen, Zonen) |
| `src/slic3r/GUI` | `frontend/ui/` (Darstellung) und `frontend/actions/` (Aktionen) |
| `GUI_App` | `frontend/app.js` (Wurzel: Zustand und Verdrahtung) |
| `tests/` je Modul | `tests/*.test.mjs` und `cargo test` je Modul |
| `resources/` | `frontend/*.json`, `profiles/`, `examples/` |

Regeln: Abhängigkeiten zeigen nur nach unten (`ui`/`actions` → `core`). Neue Fachlogik gehört in `core/` oder in ein Rust-Modul mit Test, nicht in `app.js`. Dateien nennen ein Thema, haben einen Kopfkommentar zum Zweck und sind möglichst unter 600 Zeilen.
