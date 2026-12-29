# Simpliy Slicing

[**Deutsch 🇩🇪**](README.md) · [**English 🇬🇧**](README_EN.md)

**Modelle vorbereiten, Stützen gestalten und Druckbahnen kontrollieren – in einer Anwendung für Windows und Linux.** Simpliy Slicing kombiniert eine eigene Oberfläche mit der separat installierten Slicing-Engine von PrusaSlicer. Das Projekt befindet sich in einer frühen Beta-Phase.

[**Beta für Windows und Linux herunterladen**](../../releases/tag/v0.3.1-beta.1) · [Release Notes](docs/RELEASE-0.3.1-beta.1.md) ([English](docs/RELEASE-0.3.1-beta.1_EN.md)) · [Alle Releases](../../releases) · [Bedienungsanleitung](ANLEITUNG.md) · [Ersteinrichtung mit Bildern](ersteinrichtung/) · [Fehler melden](../../issues)

**Quellcode:** Dieses Repository enthält den vollständigen Quellcode (AGPL-3.0-or-later, siehe [LICENSE](LICENSE) und [legal/](legal/)). Bauanleitung: [docs/BAUEN.md](docs/BAUEN.md). Zu jedem Release gehört ein Quellcodearchiv mit Prüfsumme.

![G-Code-Vorschau mit Modell und Stützen](bilder/vorschau.png)

## Neue 3D-Ansicht (kommt mit 0.3.1 Beta)

Feine Kanten, Rillen und eingravierte Schrift sind deutlich besser zu erkennen. Links die bisherige Anzeige, rechts die neue.

![Vergleich der 3D-Ansicht: alt und neu](bilder/ansicht-alt-neu.png)

## Video

[![Simpliy Slicing – Video auf YouTube ansehen](https://img.youtube.com/vi/-lpHk1fcBpQ/hqdefault.jpg)](https://www.youtube.com/watch?v=-lpHk1fcBpQ)

[Video auf YouTube ansehen](https://www.youtube.com/watch?v=-lpHk1fcBpQ)

## Was kann Simpliy Slicing?

### Modelle und Druckplatten

Importiere Modelle, platziere und richte sie auf der virtuellen Druckplatte aus. Modelle lassen sich Prozessen zuweisen und auf mehreren Platten organisieren. Ein Projekt kann gespeichert und später weiterbearbeitet werden. Die Werkzeugleiste bietet unter anderem Positionieren, Skalieren, Drehen, Ablegen, Messen und Modellbearbeitung.

### Eigene Stützstrukturen

Das Stützwerkzeug bietet verschiedene Formen wie **Pfeiler, Baum, Fächer und Knotenblech**. Überhänge lassen sich automatisch untersuchen; Stützen können auch manuell bearbeitet werden. Form, Spitze, Fuß und Platzierung werden im Werkzeug eingestellt. Die erzeugten Stützen werden für das Slicing vorbereitet und zusammen mit dem Modell dargestellt.

| Baum | Fächer |
| --- | --- |
| ![Baumstützen](bilder/stuetzen.png) | ![Fächerstützen](bilder/faecher.png) |

| Pfeiler | Knotenblech und Stützwerkzeug |
| --- | --- |
| ![Pfeilerstützen](bilder/pfeiler.png) | ![Knotenblech-Stützen](bilder/knotenbleche.png) |

Die Kombination eigener Stützen mit automatischen Stützen der Engine wird anhand des Slicing-Ergebnisses geprüft. Schutzbereiche können die automatische Erzeugung lokal einschränken. Wenn ein Versuch nicht geprüft werden kann oder die Prüfung fehlschlägt, weist das Programm auf den Rückfall hin. Für diese Kombination Text-G-Code verwenden. Stützen und Kontaktbereiche vor dem Druck immer in der Vorschau kontrollieren.

### Prozesse, Profile und Auto-Konfiguration

Im Prozessdialog bearbeitest du Einstellungen für Extruder, Schichten, Wände, Füllung, Stützen, Temperaturen, Kühlung, Geschwindigkeiten, Drucker und Skripte. Prozesse können Modellen zugewiesen und gespeichert werden. Auto-Konfigurationen bündeln Einstellungen, beispielsweise für Material, Schichthöhe oder Ergänzungen; Zuweisungen und Offsets lassen sich bearbeiten.

![Extruder- und Prozesseinstellungen](bilder/extruder.png)

| Einstellungen zuweisen | Offset-Regeln |
| --- | --- |
| ![Auto-Konfiguration zuweisen](bilder/auto-zuweisung.png) | ![Auto-Konfiguration Offset](bilder/auto-offset.png) |

![Neue Auto-Konfiguration im Prozessdialog](bilder/auto-konfiguration.png)

![Temperaturen pro Schicht](bilder/temperaturen.png)

### Vorschau und Modellkontrolle

Nach dem Slicen zeigt die Vorschau Schichten und Werkzeugwege farbig an. Über die Schicht- und Bahnregler lassen sich Druckbereiche betrachten; die Zusammenfassung zeigt unter anderem geschätzte Zeit und Material. Der Querschnitt hilft beim Blick in Modell und Stützstruktur. Für unterstützte Funktionen können Bereiche am Modell markiert werden.

| Querschnitt | Bereiche bemalen |
| --- | --- |
| ![Querschnittsansicht](bilder/querschnitt.png) | ![Bemalen von Modellbereichen](bilder/bemalen.png) |

G-Code wird nach der Vorbereitung ausdrücklich gespeichert oder an einen entsprechend eingerichteten Drucker hochgeladen. Welche Funktionen verfügbar sind, hängt von Engine, Drucker und gewählter Konfiguration ab.

## Download und Start

### Windows

1. Unter [Releases](../../releases) den Windows-Installer oder das ZIP herunterladen (ZIP vollständig entpacken).
2. **Microsoft Edge WebView2 Runtime** und eine kompatible PrusaSlicer-Version installieren. Für den Entwicklungsstand geprüft ist die Engine **3.0.0-beta1** (alpha15 läuft weiterhin; veröffentlichte Alpha 1: alpha14); PrusaSlicer ist nicht im Paket enthalten und kann vom [offiziellen Projekt](https://github.com/prusa3d/PrusaSlicer/releases) bezogen werden.
3. `simpliy-slicing.exe` starten. Falls erforderlich, den Pfad zur installierten Engine im Programm auswählen.
4. Drucker- und Materialprofil prüfen, Modell importieren, Stützen einstellen und slicen.
5. Schichten, Kontaktstellen und Druckparameter prüfen; danach G-Code speichern oder hochladen.

### Linux (x64)

1. Unter [Releases](../../releases) die AppImage oder das DEB herunterladen.
2. Flatpak installieren, falls noch nicht vorhanden (das DEB empfiehlt es als Paket mit).
3. AppImage ausführbar machen (`chmod +x`) und starten, oder das DEB installieren.
4. PrusaSlicer als Flatpak einrichten: Engine-Seite → „Versionen von GitHub laden“ → Zeile „Flatpak“ → Installieren. Ein bereits installiertes Flatpak wird beim Start erkannt.

Die Linux-Pakete sind nur unter Ubuntu 24.04 in WSL2 geprüft, nicht auf einem echten Desktop. Einzelheiten: [LINUX.md](LINUX.md).

## Status und Grenzen

Dies ist eine **frühe Beta-Version**, keine fertige Produktionssoftware. Funktionen und Oberfläche können sich ändern. Ein erfolgreicher Slice garantiert keinen erfolgreichen oder sicheren Druck; prüfe insbesondere G-Code, Temperaturen, Druckvolumen und Stützstellen und verwende für neue Einstellungen einen überwachten Testdruck. Benutzerdefinierte Zonen sind in dieser Version noch in Entwicklung.

Simpliy Slicing ist ein eigenständiges Projekt und kein offizielles Produkt von Prusa Research. Es verwendet eine separat installierte PrusaSlicer-Engine als Hintergrundprozess. Die Screenshots zeigen eine frühe Oberfläche und können von späteren Versionen abweichen.

## Feedback und Quellcode

Fehler und Verbesserungsvorschläge sind unter [Issues](../../issues) willkommen. Bitte Version, Schritte zur Reproduktion und gegebenenfalls geeignete Bilder angeben; keine Zugangsdaten oder privaten Druckerinformationen veröffentlichen. Herkunfts- und Lizenzhinweise einschließlich offener Prüfpunkte stehen in [legal/THIRD-PARTY-NOTICES.md](legal/THIRD-PARTY-NOTICES.md).

## Aus dem Quellcode bauen

`npm ci`, dann `npx tauri build --no-bundle`. Voraussetzungen, Tests und Release-Prüfung: [docs/BAUEN.md](docs/BAUEN.md). Aufbau und Engine-Anbindung: [docs/ENTWICKLER-LEITFADEN.md](docs/ENTWICKLER-LEITFADEN.md). Stand und Grenzen: [docs/ENTWICKLUNGSUEBERSICHT.md](docs/ENTWICKLUNGSUEBERSICHT.md).

## Profile importieren

Beim ersten Start legt die Einrichtung Drucker, Düse und Material an (Druckerkatalog). Im Prozessdialog lädt „Profil importieren…“ Simpliy-Profile (`.simpliyprofile`) und „Konfiguration / G-Code laden…“ vorhandene PrusaSlicer-Konfigurationen. Prusa-Originalprofile werden nicht verändert.

## Experimentell

Automatische Knotenblech- und Fächerauswahl (standardmäßig an, noch nicht durch Probedrucke bestätigt; mit dem Wert 0 abschaltbar), benutzerdefinierte Zonen und die Düsen-Richtwerte für Drucker ohne Herstellerwerte.

## Lizenz

Simpliy Slicing ist freie Software unter [AGPL-3.0-or-later](LICENSE). Ältere Veröffentlichungen behalten die ihnen beigelegten Hinweise.
