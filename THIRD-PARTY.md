# Drittanbieter

## PrusaSlicer (AGPL-3.0)

- `frontend/engine-catalog.json` wird von `tools/generate-catalog.mjs` aus PrusaSlicer 3.0.0-alpha14
  erzeugt und enthält dessen Parameterbeschreibungen und deutsche Übersetzungen.
- `frontend/paint-core.js` implementiert das Dateiformat der Dreiecksbemalung (TriangleSelector) nach,
  `src-tauri/src/project.rs` das 3MF-Projektformat. Beides entstand anhand des Quellcodes.
- Die Engine selbst läuft unverändert als externer Prozess.

Simpliy steht unter AGPL-3.0-or-later (siehe `LICENSE`) und ist damit mit diesen AGPL-Quellen verträglich.

## three.js (MIT)

`frontend/vendor/`

## opentype.js 1.3.4 (MIT)

`frontend/vendor/opentype/`, unverändert aus dem npm-Paket; enthält tiny-inflate (MIT).
Schriften werden von Windows gelesen und nicht mitgeliefert. Für geprägten Text gilt die Lizenz der Schrift.

## Druckplattentexturen und Bettmodelle

Simpliy liefert keine Herstellergrafiken mit. Die Ansicht liest sie zur Laufzeit aus der vom Nutzer installierten PrusaSlicer-Engine
(`resources/presets`) bzw. aus Dateien, die im Druckerprofil angegeben sind. Namen und Logos gehören den jeweiligen Herstellern.
