# Entwicklungsübersicht (öffentlich)

Stand: Version 0.0.2-alpha.1, 6. Dezember 2026. Frühe Alpha; kein Probedruck belegt die Drucksicherheit.

## Stand
- Oberfläche (ES-Module) und Rust/Tauri-Kern; Slicing durch eine separat installierte, unveränderte PrusaSlicer-3.0-Engine.
- G-Code-Ausgabe läuft über eine zentrale Freigabeprüfung (schwebende und verschmolzene Stützbahnen sperren).
- Düsenwerte: Herstellerwerte, sonst feste Regeln; Temperatur-Offset je Düse als Richtwert.
- Warnungen zu Material, Temperaturen und Achstempo sperren nichts.

## Experimentell oder eingeschränkt
- Automatische Knotenblech- und Fächerauswahl ist standardmäßig an (12 mm, 3000 mm²), aber noch nicht durch Probedrucke bestätigt.
- Eigene Stützen für geschnittene Modelle fehlen.
- Benutzerdefinierte Zonen sind in Entwicklung.
- Linux ist für diesen Stand nicht erneut geprüft (siehe LINUX.md).

## Bekannte Probleme außerhalb von Simpliy
- Die unveränderte Engine stürzt bei manchen Aufträgen mit 8 Werkzeugen (INDX) sporadisch ab; Simpliy meldet das als Fehler, behoben ist es nicht.
- Die Ursache eines selten beobachteten Absturzes der WebView2-Anzeige ist ungeklärt.

## Offene Freigabepunkte
- Weitergaberecht der CR-3D-Profile (Werte und G-Code-Skripte): vom Rechteinhaber des Projekts geklärt (Stand 2026-12-11).
