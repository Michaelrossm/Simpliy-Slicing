// Neutraler Testarbeitsbereich für die GUI-Tests. Er entsteht vollständig aus den mitgelieferten Daten (Erststart-Zustand, Druckerkatalog);
// der echte Arbeitsbereich unter %APPDATA% wird nie gelesen.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lies = datei => JSON.parse(fs.readFileSync(path.join(projekt, 'frontend', datei), 'utf8'));
const kopie = v => structuredClone(v);

function drucker(eintrag, {id, name, flavor, nozzle}) {
  const settings = {...kopie(eintrag.params || {}), ...kopie(eintrag.scripts || {}), bed_shape: `0x0, ${eintrag.x}x0, ${eintrag.x}x${eintrag.y}, 0x${eintrag.y}`,
    max_print_height: eintrag.z, nozzle_diameter: nozzle, gcode_flavor: flavor};
  return {id, name, manufacturer: eintrag.maker, model: eintrag.model, bed_x: eintrag.x, bed_y: eintrag.y, bed_z: eintrag.z, nozzle, extruders: eintrag.tools || 1,
    gcode_flavor: flavor, connection: 'Keine', materials: ['test-pla', 'test-petg'], host_type: eintrag.host || '', web_url: '', settings, process_defaults: kopie(eintrag.process || {})};
}

/** Schreibt eine hohle Kugelschale (Durchmesser 20 mm, Wand 0,39 mm) als STL und liefert den Pfad. */
export function kugelschale() {
  const n = 48, m = 24, zeilen = ['solid schale'];
  const punkt = (r, i, j) => { const a = 2 * Math.PI * i / n, b = Math.PI * j / m; return [r * Math.sin(b) * Math.cos(a), r * Math.sin(b) * Math.sin(a), 10 - r * Math.cos(b)]; };
  const dreieck = (p, q, s) => zeilen.push('facet normal 0 0 0', 'outer loop', ...[p, q, s].map(v => 'vertex ' + v.map(x => x.toFixed(5)).join(' ')), 'endloop', 'endfacet');
  for (const [r, innen] of [[10, false], [9.61, true]]) for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const a = punkt(r, i, j), b = punkt(r, i + 1, j), c = punkt(r, i + 1, j + 1), d = punkt(r, i, j + 1);
    if (j > 0) innen ? dreieck(a, c, b) : dreieck(a, b, c);
    if (j < m - 1) innen ? dreieck(a, d, c) : dreieck(a, c, d);
  }
  const datei = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sk-')), 'kugelschale.stl');
  fs.writeFileSync(datei, zeilen.concat('endsolid schale').join(String.fromCharCode(10)));
  return datei;
}

/** @param {string} engine Pfad zur PrusaSlicer-Engine */
export function neutralerArbeitsbereich(engine = '') {
  const start = lies('initial_state.json'), katalog = lies('printer-catalog.json');
  const nach = id => { const e = katalog.find(e => e.id === id); if (!e) throw Error(`Katalogdrucker fehlt: ${id}`); return e; };
  const mk3s = drucker(nach('prusa30-prusa-mk3s-mk3s'), {id: 'test-mk3s', name: 'MK3S-Reprap', flavor: 'reprapfirmware', nozzle: 0.5});
  mk3s.model = 'MK3';
  // Annahmen der Kollisions-, Reihenfolge- und Zonentests: Räumungsmaße 20 mm, Objektmarken im G-Code.
  Object.assign(mk3s.settings, {extruder_clearance_height: 20, extruder_clearance_radius: 20, gcode_label_objects: 'firmware'});
  const cr = {...drucker(nach('cr3d-c2-idex-xtend'), {id: 'test-cr3d', name: 'CR-3D C2-IDEX-Xtend', flavor: 'klipper', nozzle: 0.6}), catalog_id: 'cr3d-c2-idex-xtend'};
  const filaments = [['test-pla', 'PLA', 'PLA', 215, 60], ['test-petg', 'PETG', 'PETG', 235, 85]].map(([id, name, type, t, bed]) => ({id, name, manufacturer: 'Test', type, colour: '#d9822b',
    settings: {filament_type: type, temperature: t, first_layer_temperature: t, bed_temperature: bed, first_layer_bed_temperature: bed, filament_diameter: 1.75}}));
  // Düsenabhängige Werte: die mitgelieferten Prusa-Herstellerwerte des MK3S für diese Düse.
  const hersteller = lies('nozzle-defaults.json')[nach('prusa30-prusa-mk3s-mk3s').id].sizes;
  const werte = (nozzle, t, bed) => ({...kopie(hersteller[String(nozzle)] || hersteller['0.4']), nozzle_diameter: nozzle, layer_height: 0.2, first_layer_height: 0.2, perimeters: 2, fill_density: '15%', temperature: t, first_layer_temperature: t,
    bed_temperature: bed, first_layer_bed_temperature: bed, filament_type: 'PLA', filament_diameter: 1.75, external_perimeter_speed: 25, thin_walls: false, skirts: 0, overhang_speed_1: '15', overhang_speed_2: '20', overhang_speed_3: '25', over_bridge_speed: '0'});
  const prozess = (id, name, printer, nozzle) => ({id, name, role: 'model', printer_id: printer, material_id: 'test-pla', profile_id: start.active_profile_id, selections: {}, overrides: {}, enabled: true,
    values: werte(nozzle, 215, 60), origins: {}});
  const platte = 'platte-1';
  return {
    ...kopie(start),
    printers: [mk3s, cr, ...kopie(start.printers)], // der Standarddrucker dient als „anderer Drucker“ active_printer_id: mk3s.id,
    filaments, active_filament_id: 'test-pla',
    processes: [prozess('test-prozess', 'MK3S RRF Test', mk3s.id, 0.5), prozess('test-prozess-2', 'Prozess 3', cr.id, 0.6)], active_process_id: 'test-prozess',
    plates: [{id: platte, name: 'Platte 1'}],
    models: [{id: 'test-wuerfel', name: 'Würfel', path: path.join(projekt, 'tools', 'e2e', 'wuerfel-20.stl'), plate: platte, process: 'test-prozess'}],
    engine_path: engine,
    ui: {...kopie(start.ui), active_plate: platte, setup_done: true, engine_auto_update: false},
  };
}

/** Datei mit dem Testarbeitsbereich: die ausdrücklich angegebene, sonst eine frisch erzeugte neutrale. Fehlt etwas, bricht der Test mit Meldung ab. */
export function testArbeitsbereich(angabe = null) {
  if (angabe) {
    if (!fs.existsSync(angabe)) throw Error(`Testarbeitsbereich fehlt: ${angabe}`);
    return angabe;
  }
  const engine = process.env.SIMPLIY_TEST_ENGINE || '';
  if (!engine || !fs.existsSync(engine)) throw Error('Für GUI-Tests die Engine angeben: Umgebungsvariable SIMPLIY_TEST_ENGINE (run-all-tests.mjs: --engine).');
  const datei = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sw-')), 'workspace.json');
  fs.writeFileSync(datei, JSON.stringify(neutralerArbeitsbereich(engine)));
  return datei;
}
