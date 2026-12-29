# Simpliy Slicing 0.3.1-beta.1

Beta für Windows x64 und Linux x64. Neue Werkzeuge für Prozesse und Modelle, bessere Stützen und eine genauere Flächenerkennung. Die PrusaSlicer-Engine bleibt unverändert. Lizenz: AGPL-3.0-or-later.

**Hinweis:** Auch diese Beta ist nicht durch Probedrucke belegt. Vor jedem Druck Drucker-, Material- und Prozesseinstellungen und den erzeugten G-Code prüfen.

## Neu seit 0.0.2-alpha.1

### Prozesse
- Eine Farbe je Prozess in der 3D-Ansicht, Zuweisen per Klick.
- Prozesse vergleichen und einzelne Werte übernehmen.
- Basisprozess und Varianten; eigene Variante nur für ein Teil (Rechtsklick).

### Modelle und Ansicht
- Mehrere Kopien, in Einzelteile trennen, Netz vereinfachen.
- Automatische Schichthöhe nach der Form.
- Materialkosten in der Vorschau.
- Schnellere 3D-Ansicht mit weniger Grafikspeicher, neuer Detailschatten.

### Stützen
- Äste laufen bei hohen Teilen weiter unten zusammen, Stämme werden nach unten dicker.
- Fächer mit einem Verzweigungspunkt und geradem Stamm.
- Neu: „Brücken frei bis“ und stabile oder schonende Spitzen.
- Pfeiler auf dem Bauteil bleiben senkrecht.
- Genauere Erkennung von Bohrungen, Fasen und gewölbten Flächen.
- Behoben: Im manuellen Modus erzeugte eine geänderte Einstellung die automatischen Stützen neu.
- Behoben: Knotenblech-Stützen konnten den G-Code wegen verschmolzener Bahnen sperren.

### Sonstiges
- Beim Start wird nach Updates gesucht. Beta- und Alpha-Versionen nur, wenn man sie anhakt oder selbst eine nutzt.
- Slicen etwas schneller.
- Der Assistent wartet, bis die Engine-Daten geladen sind.
- Feste Speichergrenze entfallen; die Engine darf den Arbeitsspeicher des Rechners nutzen.
- Behoben: Ein unvollständig kopiertes Profilpaket ließ die Engine bei jedem Slicen abstürzen.
- Behoben: Düsen-Offset auf automatische Linienbreite ergab viel zu breite Bahnen.
- Interner Umbau für bessere Wartbarkeit.

## Prüfung dieses Stands (Windows, Engine 3.0.0-beta1)
- JavaScript: 471 Tests bestanden. Rust: 337 bestanden, 45 ignoriert.
- Linux (Ubuntu 24.04, WSL2): Rust 336 bestanden, Slicen mit der Flatpak-Engine und Programmstart geprüft.
- Volle Regression: 82 Suiten bestanden, 0 fehlgeschlagen.
- Automatisierte Tests ersetzen keine Probedrucke.

## Bekannte Einschränkungen
- Keine Probedrucke. Knotenbleche und Fächer sind in der Automatik aktiv (mit dem Wert 0 abschaltbar).
- Eigene Stützen für geschnittene Modelle fehlen; benutzerdefinierte Zonen sind in Entwicklung.
- Kein USB-Direktdruck; Firmware-Flash nicht mit echter Hardware geprüft.
- Seltene Abstürze der WebView2-Anzeige (Ursache ungeklärt) und der Engine bei 8 Werkzeugen.
- Installer und Programm sind nicht signiert; Windows kann beim Start warnen.
- Linux: nur unter Ubuntu 24.04 in WSL2 geprüft, nicht auf einem echten Desktop und nicht unter Wayland. Slicen geprüft mit der Flatpak-Engine 3.0.0-beta1 aus Flathub-Beta.
- Keine Pakete für macOS. Windows 10 nicht geprüft.

## Downloads
- **Windows x64 Installer** oder **portables ZIP**.
- **Linux x64 AppImage** oder **DEB** (Engine: PrusaSlicer-Flatpak aus Flathub-Beta, in Simpliy installierbar).
- **Quellcode** als ZIP und **SHA256SUMS.txt**.

Unter Windows benötigt: WebView2 und eine PrusaSlicer-3.0-Engine (geprüft 3.0.0-beta1), separat installiert oder über Simpliy Slicing geladen. Kein offizielles Produkt von Prusa Research.
