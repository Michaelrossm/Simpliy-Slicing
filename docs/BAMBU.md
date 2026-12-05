# Bambu-Lab-Unterstützung (0.0.1-alpha.3)

Quelle der Vorbelegung: offizielle Bambu-Studio-Profile, festgelegter Stand `23a3375` (`resources/profiles/BBL`), Vererbung (`inherits`) und Vorlagen (`include`) vollständig aufgelöst. Die Prusa-Engine bleibt unverändert; Simpliy gibt ihr nur Einstellungen und aufgelösten G-Code.

## Grundsatz: herstellerunabhängig, alles einstellbar

Es gibt keine Bambu-Sonderverwaltung. Bambu-Drucker sind normale Katalogeinträge, die beim Anlegen in ein normales Druckerprofil kopiert werden. Danach gehört jeder Wert dem Profil und ist in der Oberfläche änderbar:

| Wert | Wo einstellbar |
|---|---|
| Bauraum, Maschinengrenzen, Rückzug | Druckerprofil / Prozess (wie bei jedem Drucker) |
| Start-, End-, Schicht-, Wechsel-, Pausen-G-Code | Druckerskripte (Text) |
| Sperrflächen (mm, je Zeile `minX, minY, maxX, maxY`) | Druckerverwaltung → Sperrflächen |
| Druckplatten-Liste und gewählte Platte | Druckerverwaltung → Druckplatten / Gewählte Druckplatte |
| Kammertemperatur, Zusatzlüfter (Anlauf, voll ab Schicht), Verglasungstemperatur, höchste Düsentemperatur, Spülwerte | Materialbibliothek → Herstellerwerte (je Material) |
| Filamenttemperaturen, Fluss, Kühlung | normale Materialeinstellungen |

Die Katalogdateien liefern nur die **Vorbelegung** mit den Originalwerten. Beim Laden eines Materials in ein Druckerprofil (`cr3d-load.js`) werden die Herstellerwerte samt druckerspezifischer Abweichung (`vendor.byPrinter[Variante]`) in das Material des Profils kopiert (`vars`). Danach sind die Kopien unabhängig und frei änderbar. Das Feld `variant` am Drucker ist nur die Herstellerbezeichnung (z. B. „P2S“), mit der beim Laden die passenden Abweichungen gewählt werden. Kein Wert steht ausschließlich im Quellcode oder Katalog.

## Resolver (nur Berechnung und Validierung)

* `frontend/core/material-variables.js`: Markierungen `@mat:NAME[AUSDRUCK]@` in den Skripten. Berechnet nur, was dynamisch ist: Maximum der Kammertemperatur über die verwendeten Werkzeuge, `max_additional_fan`, Spülwerte mit Rückfall (0 = größter Volumenstrom / höchste Düsentemperatur), Wert je Werkzeug, Plattenvergleich. Die Formeln folgen dem Bambu-Studio-Quelltext (`GCode.cpp`, `ToolOrdering.cpp`, `PrintConfig.cpp`). Die Werte selbst kommen aus den einstellbaren Materialwerten.
* `frontend/core/orca-variables.js`: bestehender Resolver für `@orca:`-Marken (Verglasungstemperatur, Höchsttemperatur, Zusatzlüfter, Außenwand-Volumenstrom). Er liest jetzt ebenfalls die einstellbaren Herstellerwerte, die Orca-Familientabelle gilt nur ohne Wert.
* Nicht auflösbar (kein Material, Material ohne den Wert, keine Druckplatte): verständliche Fehlermeldung, der Export wird verhindert. Es wird nichts geraten.

## Wiederverwendung

* Lüftersteuerung, Kammer und Wechsel laufen über die vorhandenen G-Code-Felder (`start_gcode`, `layer_gcode`, `toolchange_gcode`, `end_gcode`) mit den Originalbefehlen. Die G-Code-Nachbearbeitung wurde **nicht** erweitert; sie war dafür nicht nötig.
* Sperrflächenprüfung: `geometry.js: excludedAreas`, wie die vorhandene Bauraumprüfung beim Auftragsbau.
* Katalog, Materialverwaltung, Druckerassistent und Prozesslogik sind unverändert in ihrer Struktur.

## Expertenmodus (Herstellerregeln)

Standardmäßig **aus**. Einschalten unter Hilfe → Experte, nach ausdrücklicher Warnung vor fehlerhaftem G-Code und Druckerschäden. Dort sind einsehbar, bearbeitbar, testbar und exportierbar:

| Abschnitt | Inhalt |
|---|---|
| Standardwerte | Werte, wenn ein Material keinen trägt (z. B. Verglasungstemperatur 100) |
| Variablenregeln | Bedeutung der `@mat:`-Markierungen (Regelarten `perTool`, `maxUsed`, `minUsed`, `plate`, `alias`) |
| Orca-Tabellen | Materialfamilien und Höchsttemperaturen für `@orca:`-Markierungen |
| Variablenzuordnungen | Name im Skript → Prusa-Ausdruck, gilt für alle Druckerskripte (auch neu eingerichtete Drucker) |
| Zusatzzeilen | G-Code-Zeilen am Anfang/Ende eines Skriptfelds, optional mit Bedingung (Prusa-Ausdruck). Sie laufen in der Engine wie jedes Skript, nicht als eigenes Programm. |

* Die Originalregeln (`ORIGINAL_RULES`) sind eingefroren. Eigene Änderungen liegen getrennt als Differenz in `state.vendor_rules` und wirken nur bei eingeschaltetem Modus. Zurücksetzen je Abschnitt oder komplett.
* Nur die genannte Regelsprache ist erlaubt; es gibt keine freie Programmausführung. Die Prüfung (`validateRules`) lehnt unbekannte Abschnitte und Regelarten, ungültige Zeichen, unausgeglichene Klammern, Verweiszyklen, Temperaturen außerhalb 0–350 °C (Düse), 0–130 °C (Bett), 0–100 °C (Kammer) sowie `post_process`, Firmware-Reset, Nothalt und Speichern von Einstellungen ab. Ungültige Regeln werden nie angewendet (Rückfall auf Original). Die Engine prüft das Ergebnis wie jedes Skript, ihre Sperre für Nachbearbeitungsskripte bleibt bestehen.
* „Gegen Druckerprofile testen“ löst alle Katalogprofile mit Markierungen mit Beispielmaterialien auf; „Markierung testen“ wertet einen Text mit einem Material aus. Export/Import als `*.simpliyrules.json` mit Prüfung.
* Ausgeführt wird in `print-job.js` (`applyVendorRules`, dann die beiden Resolver mit den aktiven Regeln). Stützen, Prozessverwaltung und Prusa-Engine bleiben unverändert.
* Geprüft mit der echten Engine (Matrix mit `--experte`): Zusatzzeile mit Bedingung und Markierung, Zuordnung in eingefügter Zeile.

## `layer_num` je Skriptfeld (gemessen mit der Engine 3.0.0-alpha15)

Messung: Test `layer_num_probe_real_engine` (ignoriert, Zwei-Werkzeug-Auftrag, Sonde in jedem Feld, `layer_z` zur Kontrolle der Schicht; Aufruf: `SIMPLIY_TEST_ENGINE=<exe> cargo test layer_num_probe_real_engine -- --ignored --nocapture`, `SIMPLIY_PROBE_TOOLS=1` für ein Werkzeug).

| Skriptfeld | Prusa-Engine (gemessen) | Bambu Studio / Orca (Quelltext `GCode.cpp`) | Ergebnis |
|---|---|---|---|
| `start_gcode` | `layer_num` **nicht definiert** (Platzhalterfehler, beide Schreibweisen) | im Maschinenstart nicht benutzt | Katalogprofile verwenden es dort nicht (Test) |
| `before_layer_gcode` | 0-basiert (Index der beginnenden Schicht); **für die erste Schicht wird das Feld nicht aufgerufen** | `layer_num = m_layer_index + 1` vor dem Hochzählen, also ebenfalls Index der beginnenden Schicht (0-basiert); Anycubic-Skripte prüfen die erste Schicht mit `layer_num==0` | gleiche Zählung, keine Umrechnung |
| `layer_gcode` | 0-basiert, **nicht für die erste Schicht** | `layer_num = m_layer_index`, 0-basiert, auch erste Schicht | gleiche Zählung, keine Umrechnung |
| `toolchange_gcode` | 0-basiert; vor der ersten Schicht `-1` (`layer_z` 0), danach Schichtindex | `m_layer_index` (Orca-Skripte prüfen `layer_num <= 0`) | gleiche Zählung |
| `end_gcode` | definiert, Index der letzten Schicht (29 bei 30 Schichten) | wie Orca/Bambu (Snapmaker-Skripte geben es als Gesamtzahl aus) | gleiche Zählung |

**Korrektur einer früheren Annahme:** Ich hatte `layer_num` zeitweise auf `(layer_num - 1)` umgerechnet, weil der erste Aufruf von `layer_gcode` den Wert 1 lieferte. Das war falsch: Der erste Aufruf gehört zur zweiten Schicht, weil die erste gar nicht aufgerufen wird. Die Umrechnung ist entfernt (Test `layer_num: Bambu/Orca und Engine zählen 0-basiert`), die Zählung ist in allen Feldern gleich.

**Abweichung der Engine, automatisch ausgeglichen:** `before_layer_gcode` und `layer_gcode` laufen in dieser Engine erst ab der zweiten Schicht; Bambu/Orca rufen sie auch für die erste auf. Simpliy bildet den Code der ersten Schicht deshalb automatisch nach (`frontend/core/first-layer.js`, kein Expertenmodus nötig):

* Die Zeilen beider Felder werden am Ende des Startcodes eingefügt, mit den Werten der ersten Schicht: `layer_num` → 0, `layer_z` → `first_layer_height` (im Startcode ist `layer_z` nicht definiert, `first_layer_height` schon; gemessen). Reihenfolge wie beim Hersteller: erst `before_layer_gcode`, dann `layer_gcode`. Die Originalfelder bleiben unverändert und laufen ab Schicht 2 wie bisher; jede Nachbildung hat eine Kennzeile `; --- Erste Schicht: <Feld> (nachgebildet) ---`.
* Markierungen (`@mat:`, `@orca:`) und Herstellerregeln (Zuordnungen, Zusatzzeilen) wirken auch auf die nachgebildeten Zeilen, weil die Nachbildung vor ihnen läuft (`buildJob`).
* Welche Profile: Katalogfeld `firstLayerScripts` (126 Profile: alle Bambu-Ports und alle Orca-Herstellerprofile von Anycubic, Creality, Elegoo und Snapmaker mit Inhalt in diesen Feldern; `tools/mark-first-layer.mjs`). Prusa-eigene Profile bleiben unberührt. Beim Anlegen wird die Angabe ins Druckerprofil kopiert (`first_layer_scripts`), ältere Drucker bekommen sie beim nächsten Slicen aus dem Katalog.
* Ausschalten: Druckerverwaltung → „Schichtcode der ersten Schicht nachbilden“ (Standard: an).
* **Grenze:** Der Startcode läuft vor dem Wechsel zur ersten Schicht. Der nachgebildete `layer_gcode` läuft deshalb vor statt nach der Z-Bewegung der ersten Schicht; Zählung und Werte stimmen. Wird die Engine einmal so geändert, dass sie die Felder auch für die erste Schicht aufruft, würde der Code doppelt laufen: Der Test `layer_num_probe_real_engine` prüft das Verhalten (erste Sonde in `before_layer_gcode`/`layer_gcode` bei `layer_z` der zweiten Schicht) und schlägt dann an.
* **Geprüft mit der echten Engine** (`node tools/bambu-slice-matrix.mjs DATEI --erste-schicht`, Test `vendor_scripts_real_engine`): Jedes Feld bekommt im Test Sonden (`; PROBE <Feld> BEGIN L{layer_num} Z{layer_z}` und `END`). Je Profil und Feld gilt: Nachbildung genau einmal im Startcode mit `L0 Z<erste Schichthöhe>`, Kennzeile davor; der erste echte Aufruf in der zweiten Schicht hat `L1` und `Z` = erste Schichthöhe + Schichthöhe; Zähler gleicher Zeilenform (`M73 L`, `CURRENT_LAYER=`, `;LAYER:`, …) springen nicht (Ganzzahl +1, Höhe + Schichthöhe); nichts bleibt unaufgelöst; die Engine slict fehlerfrei. Der Lauf wendet **alle** Skriptfelder an (Start, Ende, vor Schicht, Schicht, Werkzeugwechsel, Pause, Vorlage); die 12 Mehrwerkzeug-Profile (Elegoo Neptune 2D, Snapmaker A250/A350 Dual) laufen mit zwei Würfeln auf Werkzeug 1 und 2, sodass in jeder Schicht ein Werkzeugwechsel stattfindet und im G-Code vorkommen muss.

### Relative Extrusion und „G92 E0“ (Berichtigung)

Bei relativer Extrusion verlangt die Prusa-Engine `G92 E0` in `layer_gcode` **oder** `before_layer_gcode` (Fehler „Relative extruder addressing requires resetting the extruder position at each layer“, wenn in keinem von beiden). Das gilt in den Engines 3.0.0-alpha14 und -alpha15 gleich (gemessen mit dem ursprünglichen Alpha-2-Katalog).

* **Orca-Profile (Creality, Anycubic, Elegoo, Snapmaker):** keine Korrektur nötig, sie haben `G92 E0` im `before_layer_gcode` und slicen wie in Alpha 2. Eine kurzzeitige „Korrektur“ (Anfügen an `layer_gcode`) war ein Irrtum: Meine Prüfmatrix hat damals `before_layer_gcode` nicht in die Engine übernommen und deshalb einen Fehler gemeldet, den es nicht gibt. Die Änderung ist zurückgenommen, die Orca-Profile stehen wieder wie in Alpha 2.
* **Bambu-Ports (10):** brauchen es wirklich: Bambu setzt die E-Position im Drucker zurück, die Skripte enthalten `G92 E0` nirgends. Ohne Ergänzung bricht die Engine beim Slicen ab (gemessen). `tools/fix-e-reset.mjs` ergänzt es am Ende des `layer_gcode` (nur Bambu).
* Die Prüfmatrizen setzen Dialekt, `use_relative_e_distances` und alle Skriptfelder des Katalogprofils.

## Betttemperatur je Druckplatte

Regelabschnitt `plates` (im Expertenmodus änderbar): Plattenname → Materialwert für Schicht 2 ff. (`bed`) und erste Schicht (`first`). Original (Bambu Studio, `PrintConfig.cpp`): Cool Plate `cool_plate_temp`, Engineering Plate `eng_plate_temp`, High Temp Plate `hot_plate_temp`, Textured PEI Plate `textured_plate_temp`, Supertack Plate `supertack_plate_temp` (je mit `_initial_layer`). Alle 50 Materialien tragen die Werte (Materialbibliothek → Herstellerwerte, einstellbar).

* Beim Slicen gilt die Temperatur der im Druckerprofil gewählten Platte (`withPlateBedTemperature`). Bei mehreren Werkzeugen die höchste (Bambu: `bed_temperature_formula` = höchste Temperatur).
* Eine manuell im Prozess eingestellte Betttemperatur bleibt unverändert (Herkunft „Manuell“).
* Materialien ohne Wert für die Platte, nicht gewählte oder unbekannte Platten: die normale Betttemperatur des Materials bleibt.
* Der Wert 0 des Originals wird unverändert übernommen (Bett aus).
* Geprüft mit der Engine: In allen Matrix-Fällen steht die Betttemperatur der Platte im Startcode (`M140/M190 S…`).

## Düsendurchmesser

Alle 10 portierten Drucker bieten 0,2 / 0,4 / 0,6 / 0,8 mm (die Originalprofile haben alle vier Varianten). Katalog: `nozzles` und `nozzleVariants` mit den **Abweichungen** vom 0,4-mm-Profil, jeweils aus dem Originalprofil der Düse:

* **Skripte:** X1, X1 Carbon, X1E, P1P, P1S haben einen düsenspezifischen Startcode, die anderen Modelle nicht.
* **Maschinenwerte:** nur A2L (Eilgang X/Y bei anderen Düsen: 200 statt 500 mm/s im zweiten Wert).
* **Prozess-Vorgaben:** Rückzug (`retract_length`: 0,2 mm → 0,4; 0,6 mm → 1,4; 0,8 mm → 3), bei 0,6 zusätzlich `retract_before_travel`, bei 0,8 `retract_length_toolchange`.
* **Materialien:** `vendor.byPrinter["P2S 0.2"]` usw. (Fluss, Lüfter, …); beim Laden ins Druckerprofil gilt die Düse des Druckers.
* Der Assistent übernimmt die Abweichungen beim Wählen der Düse (`applyNozzle`), auch bei eingetippter Größe. Für die Grunddüse gilt das Grundprofil unverändert.
* **Nachträglicher Düsenwechsel:** Ändert man `nozzle_diameter` im Prozess (Prozessdialog → OK) oder startet man ein Slicen, gleicht Simpliy den Drucker ab (`reconcileNozzles`, `syncNozzle` in `printer-setup.js`): Skripte und Maschinenwerte des Druckerprofils, Prozess-Vorgaben (Rückzug usw.) im Druckerprofil **und in den Prozessen dieses Druckers**, die Düse der Prozesse und die Herstellerwerte der geladenen Materialien (`vars`) werden auf die Werte der neuen Düse gesetzt. Das Profil merkt sich die zuletzt angewendete Düse (`nozzle_applied`; Drucker ohne diese Angabe gelten als 0,4 mm, dem Grundprofil).
* **Handänderungen:** Ein Wert wird nur ersetzt, wenn er noch dem Herstellerwert der bisherigen Düse entspricht. Von Hand geänderte Skripte, Maschinenwerte, Rückzugswerte und Materialwerte bleiben; die Meldung nach dem Wechsel nennt, wie viele Werte aktualisiert wurden und welche bleiben. Ein Prozess, der den Herstellerwert nicht trägt, bekommt ihn nicht nachträglich.
* **Abbrechen:** Der Prozessdialog arbeitet auf einem Schnappschuss; bei „Abbrechen“ bleibt der Drucker unverändert (kein Abgleich).
* Zurück auf eine frühere Düse stellt das Grundprofil bzw. deren Werte wieder her; Düsengrößen ohne Herstellerprofil (z. B. 0,5 mm) bekommen die Werte des Grundprofils.
* Geprüft mit der Engine: 60 Kombinationen (10 Drucker × Düsen 0,2 / 0,6 / 0,8 × PLA und ABS, Textured PEI Plate) slicen fehlerfrei; Schichthöhe 0,1 mm bei 0,2 mm Düse.

## Praktische Tests in der EXE

`tools/e2e/expert-regeln.mjs` (Playwright über CDP an die echte EXE, eigener Datenordner): 42 Prüfungen zum Expertenmodus: Standard aus mit Warnung, Einschalten mit Bestätigung (Abbrechen/OK), Bearbeiten, Prüfen, Übernehmen (nur Differenz gespeichert), Regeltest, Markierungstest, 8 fehlerhafte Regeln (unbekannte Regelart, 999 °C Düse, 500 °C Bett, `post_process`, M999, Programmaufruf in Zuordnung, unbekannter Abschnitt, Verweiszyklus) abgelehnt und nicht gespeichert, ungültiges JSON, Export (Datei), Zurücksetzen (Abschnitt/alles), Import (fremde Datei und ungültige Regeln abgelehnt, gültige Datei übernommen), Deaktivieren (Änderungen bleiben gespeichert, wirken nicht).
`tools/e2e/bambu-drucker.mjs`: 14 Prüfungen: Anlegen im Assistenten (X1 Carbon mit 0,6 mm: Düsen-Rückzug, düsenspezifischer Startcode, Plattenliste, Sperrfläche; P2S mit 0,4 mm, Nachbildung der ersten Schicht an) und nachträglicher Düsenwechsel im Prozessdialog (0,6 mm: Drucker, Prozess und Vorgaben folgen; zurück auf 0,4 mm; Abbrechen lässt alles unverändert).

**Bestehende Sicherheitsprüfungen:** Die Sperre für externe Skripte (`post_process`, `LOCKED` in `engine-config.js` und Prüfung in `engine.rs`) wirkt unverändert, auch mit aktiven Expertenregeln (Test `Sicherheitsprüfungen bleiben mit aktiven Expertenregeln wirksam`). Regeln können keine Konfigurationswerte setzen, nur Skripte ergänzen; deren Zeilen werden zusätzlich auf Zeichen, Klammern, Temperaturgrenzen und gesperrte Befehle geprüft.

## Statusstufen

| Stufe | Bedeutung |
|---|---|
| **Vorschau** | Bauraum und Maschinenwerte aus dem Original, Dialekt `no-extrusion`. Kein druckfähiger G-Code. |
| **Gesliced** | Start-, End- und Schichtcode ist übernommen und läuft durch die echte PrusaSlicer-3.0-Engine ohne offene Variablen (Test `bambu_scripts_real_engine`). |
| **Druckgetestet** | Auf einem echten Drucker gedruckt. **Bisher kein Modell.** |

| Modell | Stufe | Anmerkung |
|---|---|---|
| X1, X1 Carbon, X1E, P1P, P1S, A1, A1 mini | gesliced | Sperrfläche des Originals bei X1/X1C/X1E/P1P/P1S: X 0–18, Y 0–28 mm |
| A2L, P2S, H2S | gesliced | Einzeldüsenbetrieb |
| P3C, H3C | Vorschau | Hotend-Rack, siehe unten |
| H2D, H2D Pro, H2C, X2D | Vorschau | zwei Hotends, siehe unten |

## Prüfung

`node tools/bambu-slice-matrix.mjs DATEI` erzeugt je Drucker × Material × Druckplatte die aufgelösten Skripte (140 Fälle: 10 Drucker × 7 Materialien × 2 Platten). Der ignorierte Rust-Test `bambu_scripts_real_engine` slicet jede Kombination mit der echten Engine und prüft: unaufgelöste Ausdrücke, Extrusionsmodus (M82/M83), Düsen-, Bett- und Beschleunigungsgrenzen, Druckbahnen im Bauraum und außerhalb der Sperrfläche, Werkzeugnummern. Das Ergebnis heißt „erfolgreich gesliced“, nicht „druckgetestet“. JS-Tests (`tests/material-variables.test.mjs`) decken Resolver, Laden, Druckerangaben und Katalog ab.

## Einlauflinie und Düsenreinigung

Die Bambu-Einlauflinie ist durch eine gewöhnliche Prusa-Linie ersetzt (Länge aus dem Druckbett). Die Düsenreinigung an der Wischfläche bzw. Bürste (Fahrten mit negativem Z) entspricht dem Original. Firmwarebefehle (M620, M621, M622, M1002, G29.x, G150.x, M970 …) bleiben unverändert; sie laufen am Drucker. Beides ist im Skripttext änderbar.

## Untersuchung P3C / H3C (Hotend-Rack)

Die Originalprofile setzen `handle_hotend_as_extruder = 1` mit 7 (P3C) bzw. 9 (H3C) Hotend-Positionen im Rack. Der Startcode meldet Düseninformationen an die Firmware (`M620.29`, `M620 M`, `M620 T0`), erkennt das Lösen eines Hotends (`M650.8`) und greift mit `G150.x` auf das Rack zu. Welches Hotend montiert ist und welche Durchflussart es hat, gehört zu den Auftragsdaten. Eine Einzeldüsen-Annahme wäre geraten. Beide bleiben Vorschau, bis die Hotend-Zuordnung (Position, Durchmesser, Durchflussart) im Profil modelliert ist.

## Zwei-Hotend-Modelle (H2D, H2D Pro, H2C, X2D)

Der Startcode wählt das Hotend über `filament_map` (`T{filament_map[...] % 2}`, `G151 P…`) und kennt je Hotend einen eigenen Druckbereich (`extruder_printable_area`, H2D links X 0–325, rechts X 25–350). H2C hat zusätzlich ein Rack. Erster Schritt wäre ein fest gewähltes Hotend (Auswahl im Profil, daraus `filament_map` und Druckbereich), danach native Mehrdüsenfunktionen und AMS-Zuordnung. Nicht umgesetzt.

## Bekannte Abweichungen vom Original

* Einlauflinie durch Prusa-Linie ersetzt.
* Der Block, der nach der Kalibrierlinie die Beschleunigung zurücksetzt (`default_acceleration`/`external_perimeter_acceleration`), ist entfernt: Prusa kann Float-oder-Prozent-Werte in Bedingungen nicht vergleichen. Die Engine setzt die Beschleunigung der ersten Schicht selbst.
* Einzeldüsen-Werte für Mehrwerkzeug-Variablen (`filament_ids`, `initial_nozzle_id` = 0 usw.).
* Kein Bambu-Netzwerk: Datei per SD-Karte oder Bambu-Software übertragen.
* Drucker, die vor dieser Version angelegt wurden, haben weder Sperrflächen noch Plattenliste; beides lässt sich in der Druckerverwaltung eintragen. Materialien, die vorher geladen wurden, haben keine Herstellerwerte; sie lassen sich in der Materialbibliothek eintragen oder durch erneutes Laden aus der Materialdatenbank setzen.
