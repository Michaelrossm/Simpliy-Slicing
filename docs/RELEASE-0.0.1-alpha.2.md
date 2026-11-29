# Simpliy Slicing 0.0.1-alpha.2

Diese Alpha erweitert die Druckereinrichtung, Materialverwaltung und Stützenbearbeitung und bietet erstmals Pakete für Linux. Die PrusaSlicer-Engine wird separat installiert und unverändert verwendet.

## Neu gegenüber Alpha 0.0.1-alpha.1

- Geführte Einrichtung mit durchsuchbarem Druckerkatalog, Bauraum, Düsen, optionaler Netzwerkverbindung und Materialauswahl. Herstellerspezifische Einschränkungen werden angezeigt.
- Materialdatenbank und Bibliothek mit Herstellersuche. Materialien können für einzelne Drucker hinzugefügt, aktiviert, deaktiviert und nach Bestätigung vom Drucker entfernt werden. Gruppierung nach Hersteller oder Materialtyp.
- Herstellerprofile bleiben Vorlagen; neu hinzugefügte Profile und Prozessabweichungen werden beim jeweiligen Drucker gespeichert. Bewusst angelegte eigene Materialien bleiben getrennt, auch bei gleichem Namen. Eindeutig erkennbare frühere Datenbankimporte werden nach Sicherung zugeordnet.
- Materialfarben und Auto-Konfigurationsfarben unterstützen Dual, Transparenz und Regenbogen in der Farbdarstellung. Die Darstellung selbst erzeugt keinen Farbwechsel im G-Code.
- Erweiterte Auto-Konfiguration mit Farb- und Parameter-Offsets, Favoriten und Import/Export von Material- und Druckerkonfigurationen.
- Druckerbasierte Prozesszonen mit Höhenbereichen und ausgewählten zonenabhängigen Parametern; Grenzen und Einschränkungen werden geprüft.
- Werkzeuggriffe für Verschieben, Skalieren und Drehen mit Bett-/Weltachsen und Anzeige des Drehwinkels; Anzeige von Prozesszonen am Modell.
- Erweiterte Bemalwerkzeuge, Bohrungsanalyse, Fasen- und Überhangregeln, Flow-Kalibrierung, Wiederholen und automatische Orientierung.
- Verbesserte Stützenplanung und lokale Bearbeitung. Unabhängige Änderungen können vorhandene Geometrie wiederverwenden; bei unklaren Abhängigkeiten wird vollständig geplant. Die Schnellansicht nutzt Instancing.
- Linux-Pakete für Debian/Ubuntu und AppImage. Unter Linux kann die separate Prusa-Engine über das offizielle Flatpak eingebunden werden; Einzelheiten stehen in der Linux-Anleitung.

## Wichtige Hinweise

- Alpha-Version: Drucker, Filament und Prozessprofil vor dem Slicen prüfen. G-Code und insbesondere Stützen vor einem echten Druck kontrollieren.
- Die große Referenzszene meldete weiterhin auffällige Stützstellen und zwei schwebende Bereiche. Nicht jeder Fall wurde durch einen Testdruck verifiziert.
- Der lokale Anschluss neuer verzweigter Stützen an vorhandene Stämme und gruppengenaue Aktualisierung aller Geometriearten sind nicht vollständig umgesetzt.
- Eine frühere Linux-Version wurde laut Entwicklungsdokumentation unter Ubuntu 24.04 in WSL/Xvfb mit Flatpak-Engine und echtem Slicing geprüft. Der erneute Starttest dieses aktuellen Builds unter WSL/Xvfb endete jedoch vorzeitig; der aktuelle Linux-Build ist daher nicht als funktional bestätigt. Andere Distributionen, ein physischer Drucker und Desktop-/Wayland-Kombinationen sind nicht umfassend geprüft.
- Windows benötigt die WebView2-Laufzeit; Linux benötigt eine geeignete PrusaSlicer-3.0-Engine, gegebenenfalls Flatpak und XWayland.

## Dateien

- Windows: ausführbare Datei und Setup für x64.
- Linux: DEB und AppImage für x86-64.
- `LINUX.md`: Installations- und Einrichtungshinweise für Linux.

PrusaSlicer ist ein eigenständiges Projekt; Simpliy Slicing liefert dessen Engine nicht in diesen Paketen mit.
