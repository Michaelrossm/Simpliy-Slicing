# Simpliy Slicing 0.0.2-alpha.1

Frühe Alpha-Version für Windows x64. Sicherheitsüberarbeitung der zusätzlichen G-Code-Prüfungen von Simpliy. Die PrusaSlicer-Engine bleibt unverändert. Lizenz: AGPL-3.0-or-later.

**Alpha-Hinweis:** Diese Version ist nicht für den unbeaufsichtigten Einsatz gedacht. Drucker-, Material- und Prozesseinstellungen sowie den erzeugten G-Code vor jedem Druck prüfen. Eine uneingeschränkte Drucksicherheit wird nicht zugesichert.

## Geändert gegenüber 0.0.1-alpha.3

### G-Code-Endkontrolle
- Gemeinsame Bewegungsauswertung für Endkontrolle und Kollisionsprüfung: relative Positionierung (G90/G91), relative und absolute Extrusion (M82/M83), Positionssetzen (G92), Referenzfahrt (G28) und Kreisbögen (G2/G3, mit I/J oder R).
- Die Bauraumprüfung verwendet die tatsächliche Druckbettform statt eines umschließenden Rechtecks (wichtig bei runden Betten). Bögen werden über ihre ganze Bahn geprüft.
- Temperaturen werden aus allen Konfigurationsbereichen geprüft (Prozess, Drucker, Filament, je Werkzeug).
- Bei mehreren Werkzeugen werden die Werte je Werkzeug zugeordnet geprüft; vertauschte Werte werden erkannt.

### Kollisionsprüfung beim sequentiellen Druck
- Drei Ergebnisse: bestanden, Kollision, nicht prüfbar. Fehlen Räumungsradius, Räumungshöhe oder die Objekt-Umrisse im G-Code, wird nicht mehr still bestanden, sondern gesperrt.

### Ausgabefreigabe und G-Code-Editor
- Jede Simpliy-Ausgabe erhält Kennzeile und Prüfstand, nicht nur Aufträge mit eigenen Stützen.
- Fremde oder ohne Kennzeile veränderte Dateien gelten ausdrücklich als **ungeprüft**: Senden an den Drucker nur nach Bestätigung, Export einer Vorschau ohne Prüfstand gesperrt.
- Nach Änderungen im G-Code-Editor laufen Temperaturgrenzen (höchstens 10 °C über dem geprüften oder konfigurierten Höchstwert), die volle Endkontrolle, die Kollisionsprüfung und bei Bahnänderungen die Stützprüfung erneut.
- Die Syntaxprüfung wird beim Speichern im Backend erzwungen; G-Code mit Syntaxfehlern wird nicht gespeichert.
- Binärer G-Code der Engine wird vor den Prüfungen dekodiert und durchläuft denselben Prüfpfad wie Text (mit PrusaSlicer 3.0.0-alpha15 schreibt die Engine Text; die Absicherung gilt für andere Versionen).

### Arbeitsbereich
- Prüfen, Schreiben und Merken des Arbeitsbereichs geschehen als ein gesperrter Schritt.
- Ein syntaktisch gültiger, aber inhaltlich ungültiger Arbeitsbereich wird aus der Sicherung wiederhergestellt; die defekte Datei bleibt erhalten.

### Auto-Konfiguration
- Materialabhängige Temperatur-Untergrenze: Verarbeitet ein Material laut Profil kälter als die allgemeine Grenze (Standard 185 °C), gilt dessen Nenntemperatur als Untergrenze.

## Bekannte Einschränkungen
- Die Stützenformen sind mit der echten Engine geprüft, aber nicht durch Probedrucke validiert. Knotenbleche und Fächer sind in der Automatik standardmäßig aktiv und lassen sich mit dem Wert 0 abschalten.
- Bei direkter Ausgabe als binärer G-Code (ohne Vorschau) trägt die Datei keine Kennzeile; eine spätere Veränderung wird dann als „ungeprüft“ statt als „verändert“ erkannt.
- Bekannter sporadischer Absturz der PrusaSlicer-Engine bei INDX-Druckern mit 8 Werkzeugen (Ursache in der Engine).
- Ein sporadischer Absturz der WebView2-Oberfläche ist noch nicht abschließend geklärt.
- Die Weitergaberechte der enthaltenen CR-3D-Profile sind noch nicht abschließend geklärt.
- Kein Installer geprüft; Windows 10 nicht geprüft.

## Systemvoraussetzungen
- Windows x64 mit Microsoft Edge WebView2 Runtime. Geprüft unter Windows 11.
- PrusaSlicer 3.0 als Engine (getestet 3.0.0-alpha15), separat installiert oder über Simpliy heruntergeladen.
