import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../frontend/core/profiles.js';
import {loadMaterials, nozzleOf} from '../frontend/core/cr3d-load.js';
import {renderCr3dDialog} from '../frontend/ui/cr3d-materials.js';
import {createCr3dActions} from '../frontend/actions/cr3d.js';
import {parseIni, resolve, bedBounds, typed, mergeCatalog, orcaPrinterValues} from '../tools/build-printer-catalog.mjs';

const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/engine-catalog.json', import.meta.url), 'utf8'));
const byKey = new Map(catalog.map(e => [e.key, e]));
const MATERIALS = JSON.parse(fs.readFileSync(new URL('../frontend/cr3d-materials.json', import.meta.url), 'utf8'));

test('INI: Abschnitte, Kommentare und mehrfaches Erben', () => {
  const ini = parseIni('# x\n[filament:*a*]\ntemperature = 200\n[filament:*b*]\ninherits = *a*\nbed_temperature = 60\n[filament:C]\ninherits = *b*\ntemperature = 250\n');
  assert.deepEqual(resolve(ini, 'filament:C'), {temperature: '250', bed_temperature: '60', inherits: '*b*'});
});

test('Bett: Grenzen aus der Form, nicht rechteckiger Ursprung wird erkannt', () => {
  assert.deepEqual(bedBounds('0x0,250x0,250x210,0x210'), {minX: 0, minY: 0, maxX: 250, maxY: 210});
  assert.equal(bedBounds('0x0'), null);
});

test('Werte werden nach Katalogtyp umgesetzt (SuperSlicer-Eigenheiten)', () => {
  assert.equal(typed('!30', 'OptInt'), 30);
  assert.equal(typed('260', 'Int'), 260);
  assert.equal(typed('0.91', 'Float'), 0.91);
  assert.equal(typed('1', 'Bool'), true);
  assert.equal(typed('0', 'Bool'), false);
  assert.equal(typed('#0F80FF', 'String'), '#0F80FF');
});

test('Katalog-Zusammenführung: Prusa 3.0 hat Vorrang, 2.9 liefert nur Neues und zusätzliche Düsen', () => {
  const a = [{id: 'a', maker: 'Prusa Research', model: 'Prusa MK4', nozzles: [0.4]}];
  const b = [{id: 'b', maker: 'Prusa Research', model: 'Original Prusa MK4', nozzles: [0.4, 0.6]}, {id: 'c', maker: 'Prusa Research', model: 'Original Prusa Neu', nozzles: [0.4]}];
  const out = mergeCatalog(a, b, []);
  assert.deepEqual(out.map(p => p.id), ['c', 'a'].sort((x, y) => out.findIndex(p => p.id === x) - out.findIndex(p => p.id === y)));
  assert.deepEqual(out.find(p => p.id === 'a').nozzles, [0.4, 0.6]);
  assert.ok(out.some(p => p.id === 'c'));
});

test('CR-3D-Materialien: nur bekannte Felder, richtige Typen, Druckvorsteuerung je Düse', () => {
  assert.ok(MATERIALS.length >= 25);
  for (const m of MATERIALS) {
    assert.match(m.id, /^(cr3d|bambu)-/);
    for (const [key, value] of Object.entries(m.settings)) {
      assert.equal(byKey.get(key)?.box, 'filament', `${m.name}: ${key} ist kein Filamentfeld`);
      if (['Int', 'Float'].includes(byKey.get(key).type)) assert.equal(typeof value, 'number', `${m.name}: ${key}`);
    }
    assert.ok(!('filament_pressure_advance' in m.settings));
  }
  const petg = MATERIALS.find(m => m.name === 'CR-3D+ PETG');
  assert.ok(petg.settings.temperature >= 200 && petg.settings.temperature <= 300);
  assert.ok(petg.pressureByNozzle['0.6'] >= 0);
});

function world() {
  const state = {
    printers: [{id: 'p1', name: 'Alt', materials: [], settings: {nozzle_diameter: 0.4}}, {id: 'cr', name: 'CR-3D', materials: [], settings: {nozzle_diameter: 0.6}}],
    filaments: [{id: 'm-alt', name: 'Eigenes PLA', settings: {}}],
  };
  return state;
}

test('Laden: neue Materialien nur beim gewählten Drucker, andere Drucker behalten ihre Liste', () => {
  const state = world();
  const petg = MATERIALS.find(m => m.name === 'CR-3D+ PETG');
  const out = loadMaterials({state, materials: [petg], printerIds: ['cr'], byKey, pick: P.pick});
  assert.deepEqual(out.added, [petg.id]);
  assert.deepEqual(state.printers[0].materials, ['m-alt'], 'anderer Drucker darf das Material nicht bekommen');
  assert.deepEqual(state.printers[1].materials, ['m-alt', petg.id]);
  const loaded = state.printers[1].material_profiles.find(m => m.id === petg.id);
  assert.ok(!state.filaments.some(m => m.id === petg.id), 'Herstellerprofil gehört nicht in die eigene Bibliothek');
  assert.equal(loaded.settings.pressure_advance, 'enabled');
  assert.equal(loaded.settings.pressure_advance_value, petg.pressureByNozzle['0.6']);
  assert.equal(P.materialsFor(state.printers[0], state.filaments).length, 1);
  assert.equal(P.materialsFor(state.printers[1], state.filaments).length, 2);
});

test('Laden: schon vorhandenes Material wird nicht doppelt angelegt, aber freigegeben', () => {
  const state = world();
  const petg = MATERIALS.find(m => m.name === 'CR-3D+ PETG');
  loadMaterials({state, materials: [petg], printerIds: ['cr'], byKey, pick: P.pick});
  const again = loadMaterials({state, materials: [petg], printerIds: ['p1'], byKey, pick: P.pick});
  assert.deepEqual(again.added, [petg.id]);
  assert.notEqual(state.printers[0].material_profiles[0], state.printers[1].material_profiles[0]);
  assert.equal(state.filaments.filter(m => m.id === petg.id).length, 0);
  assert.ok(state.printers[0].materials.includes(petg.id));
});

test('Datenbank kehrt zum gewählten Drucker zurück und gibt auch vorhandene IDs frei', async () => {
  const state = world();
  state.active_printer_id = 'p1';
  state.printers[0].materials_explicit = true;
  state.printers[1].materials_explicit = true;
  const item = MATERIALS[0];
  state.filaments.push({id: item.id, name: 'Umbenanntes Material', settings: {}});
  let modal = 'printers';
  const env = {state, catalogByKey: byKey, notify() {}, render() {}, update() {},
    getModal: () => modal, selectedLibraryPrinter: () => 'cr', openModal: n => { modal = n; }, closeModal: () => { modal = ''; },
    shell: (...args) => args.join('|'), fetchJson: async () => MATERIALS, prusaMaterials: async () => [], prusaMaterialValues: async () => ({})};
  const cr = createCr3dActions(env);
  await cr.actions['open-cr3d-materials']();
  assert.ok(cr.model.printers.has('cr'));
  cr.change({dataset: {cr3dMaterial: item.id}, checked: true});
  await cr.actions['cr3d-load']();
  assert.ok(state.printers[1].materials.includes(item.id));
  assert.ok(!state.printers[0].materials.includes(item.id));
  assert.match(cr.render(), /Zurück/);
  cr.actions['cr3d-back']();
  assert.equal(modal, 'printers');
});

test('Herstellerprofil bleibt getrennt von gleichnamiger eigener Kopie und je Drucker unverändert', () => {
  const source = MATERIALS.find(m => m.name === 'CR-3D+ PETG');
  const original = structuredClone(source);
  const state = world();
  state.filaments.push({id:'material-100', name:source.name, settings:{temperature:123}});
  loadMaterials({state, materials:[source], printerIds:['p1','cr'], byKey, pick:P.pick});
  const first = state.printers[0].material_profiles[0];
  const second = state.printers[1].material_profiles[0];
  assert.equal(state.filaments.find(m => m.id === 'material-100').settings.temperature, 123);
  assert.ok(!state.filaments.some(m => m.id === source.id));
  first.settings.temperature = 201;
  assert.notEqual(second.settings.temperature, 201);
  assert.deepEqual(source, original);
  loadMaterials({state, materials:[source], printerIds:['p1'], byKey, pick:P.pick});
  assert.equal(first.settings.temperature, 201, 'erneutes Hinzufügen überschreibt keine Druckereinstellungen');
});

test('Migration übernimmt nur gekennzeichnete zugeordnete Profile ohne Farben und Werte zu verlieren', () => {
  const state = {filaments:[{id:'cr3d-x', name:'PETG', source_kind:'manufacturer', settings:{temperature:235}, colors:[{id:'blue',name:'Blau'}]}, {id:'own',name:'PETG',settings:{temperature:220}}, {id:'unused',source_kind:'manufacturer'}], printers:[{id:'p',materials:['cr3d-x'],material_values:{'cr3d-x':{temperature:240}}}], processes:[{printer_id:'p',material_id:'cr3d-x',values:{temperature:240}}]};
  assert.equal(P.migrateManufacturerMaterials(state), 1);
  assert.deepEqual(state.filaments.map(m => m.id), ['own','unused']);
  assert.equal(state.printers[0].material_profiles[0].colors[0].name, 'Blau');
  assert.equal(state.printers[0].material_values['cr3d-x'].temperature, 240);
  assert.equal(state.processes[0].material_id, 'cr3d-x');
  assert.equal(P.materialsFor(state.printers[0], state.filaments)[0].settings.temperature, 235);
});

test('Alte Herstellerprofile werden nur mit übereinstimmender ID und Namen erkannt', () => {
  const state = {filaments:[{id:'cr3d-x',name:'PETG',colors:[{name:'Blau'}]}, {id:'material-2',name:'PETG'}, {id:'cr3d-y',name:'Benutzername'}], printers:[{id:'p',materials:['cr3d-x','material-2','cr3d-y']}], processes:[]};
  const database = [{id:'cr3d-x',name:'PETG'}, {id:'cr3d-y',name:'Anderes Material'}];
  assert.equal(P.migrateManufacturerMaterials(state, database), 1);
  assert.deepEqual(state.filaments.map(m=>m.id), ['material-2','cr3d-y']);
  assert.equal(state.printers[0].material_profiles[0].colors[0].name, 'Blau');
  assert.equal(state.printers[0].material_profiles[0].source_kind, 'manufacturer');
});

test('Düse: Zahl, Liste und Fehlwert', () => {
  assert.equal(nozzleOf({settings: {nozzle_diameter: 0.6}}), 0.6);
  assert.equal(nozzleOf({settings: {nozzle_diameter: '0.8,0.8'}}), 0.8);
  assert.equal(nozzleOf(null), 0.4);
});

test('Dialog: Ablauf mit Auswahl, Fehlermeldungen und Laden', async () => {
  const state = world();
  state.active_printer_id = 'cr';
  const calls = {modal: '', notes: [], updates: 0};
  const env = {state, catalogByKey: byKey, notify: m => calls.notes.push(m), render() {}, update() { calls.updates++; }, openModal: n => { calls.modal = n; },
    closeModal() {}, shell: (...a) => a.join('|'), fetchJson: async () => MATERIALS, prusaMaterials: async () => [{name: 'Generic PLA', preset: {}}], prusaMaterialValues: async () => ({filament_type: 'PLA'})};
  const cr = createCr3dActions(env);
  await cr.actions['open-cr3d-materials']();
  assert.equal(calls.modal, 'cr3d-materials');
  assert.ok(cr.model.printers.has('cr'));
  await cr.actions['cr3d-load']();
  assert.match(cr.model.message, /Material/);
  const id = MATERIALS[0].id;
  assert.equal(cr.change({dataset: {cr3dMaterial: id}, checked: true}), true);
  assert.equal(cr.change({dataset: {other: 'x'}}), false);
  await cr.actions['cr3d-load']();
  assert.match(cr.model.message, /1 Material geladen/);
  assert.ok(state.printers[1].material_profiles.some(m => m.id === id));
  assert.ok(!state.filaments.some(m => m.id === id));
  assert.equal(calls.updates, 1);
  cr.model.query = 'petg';
  cr.actions['cr3d-all']();
  assert.ok(cr.model.selected.size > 1 && [...cr.model.selected].every(i => i === id || /petg/i.test(MATERIALS.find(m => m.id === i).name)));
  assert.match(renderCr3dDialog({model: cr.model, printers: state.printers}), /data-cr3d-material/);
});

test('Orca-Herstellerprofil: Originalwerte werden auf Simpliy-Felder umgesetzt', () => {
  const values = orcaPrinterValues({printable_area: ['0x0', '220x0', '220x220', '0x220'], printable_height: '250', nozzle_diameter: ['0.4'], gcode_flavor: 'marlin2',
    machine_max_speed_x: ['500', '200'], machine_max_acceleration_z: ['100'], extruder_offset: ['0x0', '10x5'], retraction_length: ['0.8'], unbekannt: 'x'});
  assert.equal(values.bed_shape, '0x0,220x0,220x220,0x220');
  assert.equal(values.max_print_height, 250);
  assert.equal(values.nozzle_diameter, 0.4);
  assert.deepEqual(values.machine_max_feedrate_x, [500, 200], 'machine_max_speed_x heißt bei Prusa machine_max_feedrate_x');
  assert.deepEqual(values.machine_max_acceleration_z, [100, 100], 'ein Wert gilt für Normal und Leise');
  assert.deepEqual(values.extruder_offset, [[0, 0], [10, 5]]);
  assert.equal(values.retraction_length, undefined);
  assert.deepEqual(orcaPrinterValues({printable_area: '0x0,100x0,100x100,0x100', printable_height: 90}).bed_shape, '0x0,100x0,100x100,0x100');
  assert.deepEqual(orcaPrinterValues({}), {});
});
