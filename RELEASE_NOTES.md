# Simpliy Slicing – Veröffentlichungsnotizen

## Zweck
Aktueller Entwicklungsstand. Die Prusa-Engine bleibt unverändert und wird im Hintergrund verwendet.

## Änderungen
- Inkrementelle Stützenbearbeitung mit stabilen Gruppen, Abhängigkeiten und räumlicher Auswahl.
- Lokales Löschen, Hinzufügen und Verschieben; unveränderte Gruppen und gemeinsame Stämme bleiben erhalten.
- Gruppierte Kontaktgeometrie, Kontaktpolster und GPU-Instanzen; Updates nur für betroffene Gruppen.
- S3D-orientierte Welt-/Bettkoordinaten, absolute Z-Höhe ab Bett und Weltachsen-Skalierung.
- Sichtbare Move-, Rotate- und Scale-Gizmos mit dünnen Drehgriffen und Winkelanzeige.
- Benutzerdefinierte Prozesszonen mit blauen zugewiesenen und gelben Vorschau-Rahmen.
- Profile, Drucker, Filamente und Prusa-Engine-Daten bleiben im Arbeitsbereich gespeichert.

## Weitere Änderungen gegenüber 0.0.0-alpha.1
- Materialfarben mit eigenem Namen und Farb-Offsets; Prozesswerte ergeben sich aus Grundwert, Auto-Konfigurations-Offset und Farb-Offset. Änderungen bleiben bis zum Speichern im Prozessentwurf.
- Erweiterter Offset-Editor mit Suchfunktion, Sammelschaltern und optionalen Temperaturvorschlägen; Favoriten für häufig verwendete Einstellungen.
- Native Höhenzonen für Prozesse, auch für mehrere Modelle; ausgewählte Temperatur-, Lüfter-, Geschwindigkeits-, Flow- und Beschleunigungswerte können zonenweise angewendet werden.
- Neue Bemalwerkzeuge: Dreieck, Fläche, Füllen, Eimer, Höhenbereich und Lücken füllen, mit Flächenvorschau und optionaler Dreiecksanzeige.
- Bohrungserkennung und Größenkorrektur sowie Regeln für Fasen und druckbare Überhänge.
- Flow-Kalibrierung, Wiederholen, automatische Orientierung und erweiterter Schnitt mit neigbarer Ebene.
- Netzwerkfunktion „Hochladen und drucken“ mit Bestätigung; USB-Direktdruck ist noch nicht umgesetzt.
- Gesicherte und atomare Speicherung des Arbeitsbereichs; Import großer Modelle bis zur eingestellten Grenze von 1 GB.

## Stand der Stützenbearbeitung
- Das lokale Hinzufügen und Verschieben eigener verzweigter Stützen funktioniert für unabhängige Kontakte. Bei Berührung bestehender Stützen fällt die Planung auf den regulären Pfad zurück; ein lokaler Anschluss an vorhandene Stämme ist noch offen.
- Kontaktflächen werden nicht durchgehend dauerhaft getrennt je Gruppe gespeichert; die Schnellansicht und GPU-Aktualisierung sind nicht für alle Formen gruppengenau.
- Im großen Referenzmodell meldete die strenge Prüfung weiterhin zwei schwebende Bereiche sowie auffällige Stützstellen. Auch ein schwacher Kontakt am Puller ist noch offen. Vor einem Druck Stützen und G-Code prüfen.
- Der geneigte Schnitt wurde noch nicht mit der echten Engine gesliced; physische Drucktests für Prozesszonen stehen aus.

## Messungen
- 6181 Stützpunkte: rund 10,5 s Gesamtplanung und etwa 1,07 GiB Working Set im Headless-Lauf.
- Lokales Löschen einer Stütze: etwa 165–173 ms.
- Bestehende Rust- und JavaScript-Test-Suiten wurden ausgeführt; Engine-/Fixture-Tests bleiben gekennzeichnet.

## Einschränkungen
- Entwicklungs-/Alpha-Stand, nicht als zertifizierter Produktions-Slicer freigegeben.
- Für die jüngsten visuellen Änderungen ist keine vollständige manuelle Viewport-Prüfung verfügbar.
- Vor dem Druck müssen Drucker, Filament und Prozessprofil ausgewählt sein; G-Code am eigenen Drucker prüfen.
