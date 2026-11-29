# Materialherkunft und Druckerzuordnung

- Die zentrale `filaments`-Liste enthält ausdrücklich angelegte oder importierte eigene Materialien. Gleichnamige Einträge erhalten eigene IDs.
- Beim Hinzufügen aus der Herstellerdatenbank wird eine Kopie unter `material_profiles` des gewählten Druckers gespeichert. Die mitgelieferten Datenbankdateien und die Prusa-Installation werden nicht verändert. Für jeden Drucker entsteht eine getrennte Kopie.
- Abweichungen aus dem Prozess liegen in `material_values` des Druckers; gespeicherte Prozesswerte bleiben im Prozess. Farbänderungen an einem solchen Herstellerprofil betreffen die druckereigene Kopie.
- Neue Materialoptionen im Prozess werden beim Drucker abgelegt; erst „Zum Materialkatalog hinzufügen“ legt eine zusätzliche eigene Bibliothekskopie an.
- Markierte frühere Datenbankimporte werden nach einer Sicherung in die betreffenden Drucker übernommen. Ältere unmarkierte Einträge werden nur bei gleicher Datenbank-ID und gleichem Namen erkannt. Nicht eindeutig zugeordnete Einträge bleiben erhalten. Nicht zugeordnete markierte Einträge bleiben ebenfalls erhalten.
- Ein Druckerprofil mit internen Materialien muss beim Austausch von Projekten bzw. Konfigurationen mitgeführt werden. Die Übernahme bestehender Projekte und mögliche Sonderfälle sollten vor produktivem Einsatz geprüft werden.

Geprüft: JavaScript-Tests zur getrennten Speicherung, gleichnamigen Materialien, Migration und Erhaltung von Farben/Prozesswerten sowie die gesamte JavaScript-Suite. `cargo check` erfolgreich. Ein physischer Drucktest ist nicht Teil dieser Prüfung.
