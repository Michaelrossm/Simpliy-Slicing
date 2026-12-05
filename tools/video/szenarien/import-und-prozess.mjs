// Bauteile importieren und Prozesse erklären. Die Dateiauswahl wird im Video durch eine feste Antwort ersetzt (kein Windows-Dialog).
// Alle Erklärungen stammen aus dem Quellcode: Dateifilter (src-tauri/src/dialogs.rs), Zuordnung (ui/feature-panels.js), Auto-Konfigurationen
// (core/profiles.js: QUALITY_KEYS, EXTRAS_KEY, Filamentwerte), Reiter und Gruppen (core/settings-layout.js), Hilfetext (Ansicht).
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const modell = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'Sstützen-teststl', 'Stützen.stl');

export const meta = {
  titel: {de: 'Bauteile importieren und Prozesse verstehen', en: 'Import parts and understand processes'},
  beschreibung: {
    de: 'So lädst du ein Bauteil in Simpliy Slicing, drehst die Ansicht und stellst den Druckprozess ein: Auto-Konfigurationen, Reiter, Speichern.',
    en: 'How to load a part into Simpliy Slicing, rotate the view and set up the print process: auto-configurations, tabs, saving.',
  },
  tags: ['Prozess', 'Modell importieren', 'process', 'import model'],
};

const reiter = async (v, name, de, en) => {
  await v.klick(`[data-action=tab][data-tab="${name}"]`, {pause: 300});
  await v.untertitel(de, en, 3500);
};

export default async function (v) {
  v.kapitel('Bauteil importieren', 'Import a part');
  await v.untertitel('Mit „Modell importieren“ lädst du STL-, 3MF-, OBJ-, STEP- oder AMF-Dateien.', 'Use "Modell importieren" to load STL, 3MF, OBJ, STEP or AMF files.', 0);
  await v.befehlAntwort('choose_models', [{path: modell, name: path.basename(modell)}]);
  await v.klick('[data-action=model-upload]', {pause: 800});
  await v.warteAuf('input[data-model-enabled]', 60000);
  await v.warte(1500);
  await v.untertitel('Das Bauteil steht links in der Liste. Mit dem Haken wird es mitgedruckt.', 'The part appears in the list on the left. The checkbox decides whether it is printed.', 4500);
  await v.zeige('input[data-model-enabled]', 1500);
  await v.untertitel('Unter der Liste ordnest du dem Bauteil einen Prozess und eine Platte zu.', 'Below the list you assign a process and a plate to the part.', 4500);
  await v.zeige('#model-process', 1500);

  v.kapitel('Ansicht bedienen', 'Control the view');
  await v.untertitel('Linke Maustaste dreht die Ansicht, rechte verschiebt, das Mausrad zoomt.', 'Left mouse button rotates the view, right moves it, the wheel zooms.', 0);
  await v.kameraDrehen(160, -50);
  await v.kameraZoom(-2);
  await v.untertitel('Die Schaltflächen oben stellen feste Ansichten ein, „Einpassen“ zeigt alles.', 'The buttons at the top set fixed views; "Einpassen" fits everything on screen.', 5000);
  await v.kameraAnsicht('fit');

  v.kapitel('Prozess und Auto-Konfigurationen', 'Process and auto-configurations');
  await v.untertitel('Ein Prozess legt fest, wie gedruckt wird: Drucker, Material, Schichthöhe und alle weiteren Werte.', 'A process defines how the part is printed: printer, material, layer height and every other value.', 4500);
  await v.klick('[data-action=open-process]', {pause: 1200});
  await v.warteAuf('.process-dialog');
  await v.untertitel('Oben wählst du den Drucker. Darunter stehen die Auto-Konfigurationen.', 'At the top you pick the printer. The auto-configurations are below it.', 4000);
  await v.zeige('.pd-auto', 1500);
  await v.untertitel('„Material“ setzt die Filamentwerte, zum Beispiel Temperaturen, und die Einzugswerte.', '"Material" sets the filament values, for example temperatures, and the retraction values.', 5000);
  await v.untertitel('„Schichthöhe“ setzt Schichthöhen, Wände, Decken, Böden und Geschwindigkeiten.', '"Schichthöhe" sets layer heights, perimeters, top and bottom layers and speeds.', 5000);
  await v.untertitel('„Ergänzungen“ steuert Brim, Skirt und Raft.', '"Ergänzungen" controls brim, skirt and raft.', 3500);

  v.kapitel('Einstellungen in den Reitern', 'Settings in the tabs');
  await reiter(v, 'Schicht', 'Reiter „Schicht“: Schichthöhe und erste Schicht.', 'Tab "Schicht": layer height and first layer.');
  await reiter(v, 'Wände', 'Reiter „Wände“: Anzahl und Art der Wandlinien.', 'Tab "Wände": number and type of perimeters.');
  await reiter(v, 'Füllung', 'Reiter „Füllung“: Dichte und Muster im Inneren, dazu massive Schichten und Brücken.', 'Tab "Füllung": density and pattern inside the part, plus solid layers and bridges.');
  await reiter(v, 'Stützen', 'Reiter „Stützen“: die Prusa-Stützeinstellungen, ihre Kontaktschichten und organische Stützen.', 'Tab "Stützen": the Prusa support settings, their interface layers and organic supports.');
  await reiter(v, 'Temperatur', 'Reiter „Temperatur“: Haupt-Extruder, Druckbett und Bauraum.', 'Tab "Temperatur": main extruder, print bed and chamber.');

  v.kapitel('Prozess speichern', 'Save the process');
  await v.untertitel('Änderungen gelten zuerst nur für diesen Prozess. Dauerhaft speichern über „Prozess speichern“.', 'Changes first apply to this process only. Make them permanent with "Prozess speichern".', 5000);
  await v.zeige('[data-action=save-process]', 1500);
  await v.untertitel('„Als neuen Prozess speichern“ legt eine Kopie an, „Prozess zurücksetzen“ verwirft Änderungen.', '"Als neuen Prozess speichern" creates a copy, "Prozess zurücksetzen" discards changes.', 5000);
  await v.vorschaubild(meta.titel);
  await v.klick('[data-action=accept-process]', {pause: 1000});
  await v.untertitel('Mit „OK“ schließt du den Dialog. Gesliced wird mit „Jetzt slicen“.', 'Close the dialog with "OK". Slicing starts with "Jetzt slicen".', 4500);
  await v.zeige('button.slice', 1500);
  await v.untertitelAus();
}
