# Auftragsvorlagen für Claude Code und Codex

Vorlage kopieren, `<…>` ausfüllen, absenden. Die Regeln aus `AGENTS.md` gelten automatisch und müssen nicht wiederholt werden.

Ein guter Auftrag nennt **Ziel**, **Anlass**, **Grenzen** und **woran man „fertig“ erkennt**.

## Fehler beheben
```
Fehler: <was passiert> statt <was erwartet ist>.
Schritte: <1, 2, 3>. Version/Engine: <…>. Meldung oder Bild: <…>.
Finde zuerst die Ursache und belege sie, am besten mit einem Test, der vorher fehlschlägt.
Behebe nur diese Ursache. Fertig, wenn der Test und die passenden Tests grün sind.
```

## Neue Funktion
```
Ich möchte <Funktion>, damit <Nutzen für den Anwender>.
Bedienung: <wo, welche Schritte, was sieht man>.
Nicht Teil davon: <…>.
Zeige erst einen kurzen Plan (betroffene Dateien, Datenmodell, Tests, Risiken) und warte auf mein OK.
```

## Prüfung ohne Änderung
```
Prüfe <Bereich oder Dateien> auf echte Fehler: falsche Ergebnisse, Abstürze, Datenverlust, unsicherer G-Code.
Ändere nichts. Je Befund: Datei und Zeile, auslösendes Szenario, Auswirkung, Vorschlag.
Nach Schwere sortiert; Vermutungen als solche kennzeichnen.
```

## Stützenqualität
```
Verbessere <Befund> beim Modell <Datei>, Ziel <off|balanced|material>, Düse/Schicht/Material <…>.
Miss vorher und nachher: Befunde, Druckzeit, Filament, Slicezeit.
Prüfgrenzen nicht verändern. Wird irgendein Referenzfall schlechter, die Änderung zurücknehmen
und das Ergebnis trotzdem dokumentieren.
```

## Leistung
```
<Vorgang> dauert <Zeit> mit <Szene>. Ziel: <Zeit>.
Erst messen und den größten Anteil belegen, dann nur diesen optimieren.
Ergebnis (G-Code bzw. Geometrie) muss gleich bleiben; zeige den Vergleich.
```

## Oberfläche
```
Im Bereich <Dialog/Panel> ist <Problem: unklar, zu viele Klicks, abgeschnitten>.
Verbessere Aufbau und Beschriftung, ohne Einstellungen zu entfernen.
Prüfe helles und dunkles Design, Deutsch und Englisch. Zeige vorher und nachher als Bild.
```

## Aufräumen
```
Vereinfache <Datei/Modul> ohne Verhaltensänderung. Reine Logik nach core/ mit Test.
In kleinen Schritten; nach jedem Schritt müssen die Tests grün sein.
```

## Freigabe vorbereiten
```
Bereite Version <x.y.z> vor: Versionsangaben, Release Notes (DE und EN), tools/release-check.mjs,
volle Regression auf dem eingefrorenen Stand. Nicht committen und nicht veröffentlichen.
Liste alle offenen Punkte.
```

## Nützliche Zusätze
- „Wenn etwas unklar ist, frag, bevor du baust.“
- „Sag deutlich, was du nicht prüfen konntest.“
- „Widersprich mir, wenn mein Vorschlag technisch schlechter ist als eine Alternative.“
