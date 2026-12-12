# Simpliy Slicing 0.0.1-alpha.3

Frühe Alpha-Version für Windows x64. Simpliy Slicing ist eine eigenständige Oberfläche für FFF-3D-Druck, die zum Slicen eine separat installierte, unveränderte PrusaSlicer-Engine verwendet. Lizenz: AGPL-3.0-or-later.

**Alpha-Hinweis:** Diese Version ist nicht für den unbeaufsichtigten Einsatz gedacht. Drucker-, Material- und Prozesseinstellungen sowie den erzeugten G-Code vor jedem Druck prüfen. Eine uneingeschränkte Drucksicherheit wird nicht zugesichert.

## Funktionsumfang

- **Eigenständige Oberfläche:** Modellansicht, Werkzeuge zum Verschieben, Skalieren, Drehen, Schneiden und Bemalen, mehrere Druckplatten, Modellverwaltung.
- **Externe PrusaSlicer-Engine:** Die Engine (getestet: PrusaSlicer 3.0.0-alpha15) wird nicht mitgeliefert. Simpliy erkennt eine installierte oder über die App heruntergeladene Engine; der Pfad lässt sich in den Einstellungen wählen. Es wird kein fester Pfad vorausgesetzt.
- **Drucker- und Materialprofile:** Geführte Ersteinrichtung mit Druckerkatalog, Materialbibliothek (Standard PLA und PETG), eigene Prozessprofile; Herstellerprofile bleiben Vorlagen.
- **Auto-Konfiguration:** Regeln nach Material, Düse, Drucker und Farbe (Ersatzwert, Faktor, Abweichung).
- **Erweiterte Düsenautomatik:** Werte für andere Düsendurchmesser aus Herstellerdaten oder nachvollziehbaren Regeln, mit Temperaturversatz je Düsengröße.
- **Eigene Stützenformen** (Baum, Pfeiler, Mini) mit automatischer Prüfung des erzeugten G-Codes auf schwebende und mit dem Bauteil verschmolzene Stützbahnen sowie örtlicher Reparatur.
- **G-Code-Vorschau und Nachbearbeitung:** Schichtansicht, G-Code-Editor, normales und binäres G-Code-Format, Coasting (experimentell, standardmäßig aus).
- **Sicherheitsprüfungen vor dem Export:** Ein Stand mit nachgewiesen schwebenden oder verschmolzenen Stützbahnen wird weder gespeichert noch gesendet, auch nicht über den G-Code-Editor. Profil- und Materialwarnungen erscheinen vor dem Druck.
- **Projektverwaltung:** Projekte speichern und öffnen (Modelle, Lage, Prozesse, Material, Einstellungen).

## Behoben in dieser Version

- Stützen mit 0,5-mm-Düse: Wo zwei Kontaktbereiche aneinandergrenzen, konnte eine Kontaktbahn über einer Lücke hängen. Die Reparatur setzt jetzt einen Stützblock, der bis zum tragenden Stützmaterial reicht. Zum Bauteil hin wird nicht verbreitert.
- Auto-Konfigurationsregeln wurden still ignoriert, wenn der Parameter nicht im Prozess stand (z. B. maximaler Volumenstrom). Sie wirken jetzt auf den Grundwert der Engine-Konfiguration. Regeln, die nicht wirken können, werden gemeldet. Bei Sicherheitsgrenzen (Volumenstrom, Temperaturen, Höchstgeschwindigkeit) wird das Slicen gesperrt.
- Lizenz auf AGPL-3.0-or-later umgestellt, Drittanbieterhinweise ergänzt.

## Bekannte Einschränkungen

- Die neuen Stützenformen sind mit der echten Engine geprüft, aber nicht durch praktische Probedrucke validiert.
- Knotenbleche und Fächer sind standardmäßig deaktiviert, bis Probedrucke vorliegen.
- Bekannter sporadischer Absturz der PrusaSlicer-Engine bei INDX-Druckern mit 8 Werkzeugen (Ursache in der Engine, nicht behoben).
- Ein sporadischer Absturz der WebView2-Oberfläche ist noch nicht abschließend geklärt.
- Die Engine-Kompatibilität hängt vom Drucker und Profil ab; eingeschränkte Profile (z. B. Bambu-Vorschauprofile) sind im Katalog gekennzeichnet.
- Die Weitergaberechte der enthaltenen CR-3D-Profile sind noch nicht abschließend geklärt.
- Nur Windows x64 in dieser Version geprüft.

## Systemvoraussetzungen

- Windows x64 mit Microsoft Edge WebView2 Runtime. Geprüft unter Windows 11; Windows 10 ist nicht geprüft.
- PrusaSlicer 3.0 als Engine (getestet 3.0.0-alpha15), separat installiert oder über Simpliy heruntergeladen.
