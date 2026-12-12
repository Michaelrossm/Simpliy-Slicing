# Simpliy Slicer – Drittanbieter-Lizenzen und Hinweise (Vorlage)

**Stand: 24. November 2026**  
**Eigene Simpliy-Komponenten:** AGPL-3.0-or-later (siehe LICENSE), Michael Roßmann  
**Urheberrechtshinweis:** © 2026 Michael Roßmann, soweit er Urheber bzw. berechtigter Rechteinhaber ist.

Diese Datei muss anhand des **tatsächlich ausgelieferten Builds** und sämtlicher enthaltenen Abhängigkeiten vervollständigt werden. Sie ersetzt nicht die vollständigen Lizenztexte.

Die Liste der Drittbestandteile ist anhand jeder tatsächlichen Auslieferung zu prüfen.

## PrusaSlicer
- Projekt und Urheber: Prusa Research und Mitwirkende
- **Verhältnis zu Simpliy:** externer Slicing-Kern. Simpliy ist kein Fork von PrusaSlicer, enthält keinen PrusaSlicer-Code, keine PrusaSlicer-Dateien und keine PrusaSlicer-Texte und verändert PrusaSlicer nicht. Simpliy startet das vom Nutzer installierte, unveränderte Programm als getrennten Prozess über die Kommandozeile.
- Mitgeliefert: **nein**. Der Nutzer installiert PrusaSlicer selbst oder über die Download-Hilfe in Simpliy direkt aus der offiziellen GitHub-Veröffentlichung von Prusa Research.
- Mit Simpliy geprüfte Version: 3.0.0-alpha15 (neuere 3.x-Versionen holt Simpliy automatisch, sofern die Option „Prusa-Engine automatisch aktuell halten“ aktiv ist, und prüft sie vorher auf die benötigten Funktionen)
- Lizenz: GNU Affero General Public License Version 3 (AGPLv3)
- Projekt: https://github.com/prusa3d/PrusaSlicer
- Lizenz: https://github.com/prusa3d/PrusaSlicer/blob/master/LICENSE
- Quellcode der jeweiligen Version: https://github.com/prusa3d/PrusaSlicer/releases (z. B. Tag version_3.0.0-alpha15)
- AGPLv3-Lizenztext: liegt der offiziellen PrusaSlicer-Veröffentlichung bei; zusätzlich https://www.gnu.org/licenses/agpl-3.0.html
- Änderungen an PrusaSlicer: keine (unverändert)

Es besteht keine offizielle Zusammenarbeit mit oder Freigabe durch Prusa Research.

## Three.js
- Urheber: three.js authors
- Lizenz: MIT
- Projekt/Lizenz: https://threejs.org/license/
- Enthaltene Version: 0.187.0 (mit OrbitControls und STLLoader), Lizenzdatei: frontend/vendor/LICENSE-three.txt

## opentype.js
- Urheber: Frederik De Bleser
- Lizenz: MIT, Lizenzdatei: frontend/vendor/opentype/LICENSE

## Tauri und Rust-Bibliotheken
- Urheber: Tauri Contributors und die jeweiligen Autoren
- Lizenzen: überwiegend MIT / Apache-2.0; einzelne Pakete MPL-2.0, BSD, ISC, Zlib, Unicode-3.0, CDLA-Permissive-2.0
- Vollständige Liste mit Version und Lizenz je Paket: Hilfe › Lizenzen › Komponenten (KOMPONENTEN.md, erzeugt aus dem tatsächlichen Build)

## Weitere Bibliotheken, Schriften, Icons und Assets

| Bestandteil | Herkunft | Lizenz / Stand |
|---|---|---|
| frontend/engine-catalog.json (Parameterbeschreibungen, Übersetzungen) | PrusaSlicer 3.0.0-alpha, Prusa Research und Mitwirkende | AGPL-3.0 |
| frontend/nozzle-defaults.json, Prusa-Druckerwerte und -Skripte in printer-catalog.json | PrusaSlicer-Profilpakete | AGPL-3.0 |
| Druckerwerte und -Skripte Creality, Anycubic, Elegoo, Snapmaker in printer-catalog.json | Herstellerprofile im OrcaSlicer-Format | AGPL-3.0 (OrcaSlicer) |
| Bambu-Materialwerte und übertragene Skripte | Bambu-Studio-Profile, siehe docs/BAMBU.md | AGPL-3.0 (Bambu Studio) |
| CR-3D-Materialien (Werte) und CR-3D-Drucker (Werte und G-Code-Skripte) | Profilpaket SliCR-3D_Profiles, in Simpliys Format umgewandelt | Weitergaberecht vom Rechteinhaber des Projekts geklärt (2026-12-11) |

Die Zuordnung zu den Profilpaketen ist vor jeder Veröffentlichung gegen den verwendeten Stand zu prüfen.

## Hinweis im Programm

„Simpliy Slicing © 2026 Michael Roßmann, freie Software unter AGPL-3.0-or-later, ohne Gewährleistung. Bestandteile Dritter stehen unter ihren eigenen Lizenzen. Kein offizielles Prusa-Produkt.“
