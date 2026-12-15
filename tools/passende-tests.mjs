// Regel „nur sinnvolle Tests“: aus den geänderten Dateien die passenden Tests ableiten.
// Verwendet von run-all-tests.mjs --passend <Sicherungsordner>. Reine Auswahl, testbar.
import fs from 'node:fs';
import path from 'node:path';

const RAUCH = ['freigabe', 'prozessauswahl']; // kleinste Probe: Oberfläche startet, slicet und gibt frei

/** Erste passende Zeile je Datei gilt: [Muster, EXE-Tests, Engine-Testfilter]. */
const REGELN = [
  [/ui\/i18n/, ['sprache-englisch', 'freigabe'], []],
  [/calibration|flow-calibration|ui\/features\.js$/, ['pa-druckbett'], []],
  [/wizard|printer-setup|material|initial_state|profiles\.js$/, ['prozessauswahl', 'expert-regeln', 'duese-werte'], []],
  [/advice\.js$|frontend\/app\.js$/, ['freigabe', 'kugel-schichten', 'auswahl-wiederherstellung'], []],
  [/nozzle|duese/, ['duese-linienbreite', 'duese-regeln', 'duese-werte', 'duese-ableitung'], []],
  [/zone/, ['zonen-mehrere-modelle', 'zonen-ueberlappung', 'prozess-kollision'], ['zone']],
  [/src-tauri\/src\/supports\/|frontend\/.*support/, ['stuetzen-gemischt', 'stuetzen-manuell-auto', 'freigabe'], ['supports::']],
  [/src-tauri\/src\/(slicing|release|gcode|project|bgcode)/, ['freigabe', 'gcode-oeffnen', 'kugel-schichten'], ['supports::']],
  [/src-tauri\/src\/|frontend\//, RAUCH, []],
];

/** @param {string[]} dateien Pfade relativ zum Projekt */
export function passendeTests(dateien) {
  const arten = new Set(), e2e = new Set(), engine = new Set(), skripte = new Set();
  for (const datei of dateien.map(d => d.replaceAll('\\', '/'))) {
    if (/\.(md|log|png)$/.test(datei) || datei.includes('/vendor/')) continue;
    arten.add('js'); // schnell, immer bei Codeänderungen
    const eigen = /^tools\/e2e\/(.+)\.mjs$/.exec(datei);
    if (eigen) { skripte.add(eigen[1]); continue; }
    if (datei.startsWith('src-tauri/')) arten.add('rust');
    const regel = REGELN.find(([muster]) => muster.test(datei));
    if (!regel) continue;
    for (const name of regel[1]) e2e.add(name);
    if (datei.startsWith('src-tauri/')) for (const name of regel[2]) engine.add(name);
  }
  for (const name of skripte) e2e.add(name);
  if (e2e.size) arten.add('e2e');
  if (engine.size) arten.add('engine');
  return {arten: [...arten], e2e: [...e2e], engine: [...engine]};
}

/** Dateien unter frontend, src-tauri/src und tools, die sich von der Sicherung unterscheiden. */
export function geaendert(projekt, sicherung) {
  const out = [];
  const lauf = ordner => {
    for (const eintrag of fs.readdirSync(path.join(projekt, ordner), {withFileTypes: true})) {
      const datei = `${ordner}/${eintrag.name}`;
      if (eintrag.isDirectory()) { if (eintrag.name !== 'vendor') lauf(datei); continue; }
      const alt = path.join(sicherung, datei);
      if (!fs.existsSync(alt) || !fs.readFileSync(alt).equals(fs.readFileSync(path.join(projekt, datei)))) out.push(datei);
    }
  };
  for (const ordner of ['frontend', 'src-tauri/src', 'tools']) if (fs.existsSync(path.join(sicherung, ordner))) lauf(ordner);
  return out;
}
