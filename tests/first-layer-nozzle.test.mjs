import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {firstLayerText, emulateFirstLayer, FIRST_LAYER_FIELDS} from '../frontend/core/first-layer.js';
import {initialAnswers, applyNozzle, printerFromAnswers, syncNozzle, nozzleValues, materialVarsFor} from '../frontend/core/printer-setup.js';
import {loadMaterials} from '../frontend/core/cr3d-load.js';
import {buildJob} from '../frontend/core/print-job.js';
import {mergeRules} from '../frontend/core/vendor-rules.js';
import {renderPrinterManager} from '../frontend/ui/profile-ui.js';

const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/printer-catalog.json', import.meta.url), 'utf8'));
const database = JSON.parse(fs.readFileSync(new URL('../frontend/cr3d-materials.json', import.meta.url), 'utf8'));
const specs = JSON.parse(fs.readFileSync(new URL('../frontend/engine-catalog.json', import.meta.url), 'utf8'));
const byKey = new Map(specs.map(s => [s.key, s]));
const clone = v => JSON.parse(JSON.stringify(v));

test('Erste Schicht: layer_num und layer_z werden auf die Werte der ersten Schicht gesetzt, nur in Ausdrücken und Platzhaltern', () => {
  assert.equal(firstLayerText('M73 L{layer_num+1}'), 'M73 L{0+1}');
  assert.equal(firstLayerText('{if layer_num==0}\n;PURGE\n{endif}'), '{if 0==0}\n;PURGE\n{endif}');
  assert.equal(firstLayerText(';[layer_num] @ [layer_z]mm'), ';0 @ [first_layer_height]mm');
  assert.equal(firstLayerText('G1 Z{layer_z + 0.2}'), 'G1 Z{first_layer_height + 0.2}');
  assert.equal(firstLayerText('{if layer_num % 2 == 0 and current_extruder == 1}x{endif}'), '{if 0 % 2 == 0 and current_extruder == 1}x{endif}', 'andere Platzhalter bleiben');
  assert.equal(firstLayerText('{my_layer_num + layer_num_total}'), '{my_layer_num + layer_num_total}', 'nur ganze Namen');
  assert.equal(firstLayerText('; layer_num steht im Kommentar'), '; layer_num steht im Kommentar', 'Text außerhalb von Ausdrücken bleibt');
});

test('Erste Schicht: Nachbildung am Ende des Startcodes, erst before_layer dann layer, Originalfelder unverändert', () => {
  const config = {configuration: {printer_settings: {start_gcode: 'G28', before_layer_gcode: ';B {layer_num}', layer_gcode: 'M73 L{layer_num+1}\n', end_gcode: 'M84'}}};
  assert.deepEqual(emulateFirstLayer(config, FIRST_LAYER_FIELDS), []);
  const s = config.configuration.printer_settings;
  assert.equal(s.start_gcode, 'G28\n; --- Erste Schicht: before_layer_gcode (nachgebildet) ---\n;B {0}\n; --- Erste Schicht: layer_gcode (nachgebildet) ---\nM73 L{0+1}\n');
  assert.equal(s.before_layer_gcode, ';B {layer_num}', 'Original bleibt für Schicht 2 ff.');
  assert.equal(s.layer_gcode, 'M73 L{layer_num+1}\n');
  assert.equal(s.end_gcode, 'M84');
  const only = {configuration: {printer_settings: {start_gcode: 'G28\n', before_layer_gcode: 'A', layer_gcode: 'B'}}};
  emulateFirstLayer(only, ['layer_gcode']);
  assert.equal(only.configuration.printer_settings.start_gcode, 'G28\n; --- Erste Schicht: layer_gcode (nachgebildet) ---\nB\n', 'nur das gewählte Feld');
  const empty = {configuration: {printer_settings: {start_gcode: 'G28', layer_gcode: '  '}}};
  emulateFirstLayer(empty, FIRST_LAYER_FIELDS);
  assert.equal(empty.configuration.printer_settings.start_gcode, 'G28', 'leeres Feld: nichts');
  const none = {configuration: {printer_settings: {layer_gcode: 'X'}}};
  emulateFirstLayer(none);
  assert.equal(none.configuration.printer_settings.start_gcode, '; --- Erste Schicht: layer_gcode (nachgebildet) ---\nX\n', 'ohne Startcode');
  assert.deepEqual(emulateFirstLayer({}, FIRST_LAYER_FIELDS), []);
});

test('Auftrag: Nachbildung nur mit firstLayer; Markierungen und Herstellerregeln wirken auch auf die nachgebildeten Zeilen', () => {
  const base = {configuration: {print_settings: {}, printer_settings: {bed_shape: [[0, 0], [200, 0], [200, 200], [0, 200]], max_print_height: 200, start_gcode: 'G28', layer_gcode: 'M73 L{layer_num+1} @mat:overall_chamber_temperature@ {mein_fluss}'}, filament_settings: {}, toolprint_settings: {}}, preset: {hw_config: {tools: {}}}};
  const rules = mergeRules({substitutions: {mein_fluss: 'filament_max_volumetric_speed[0]'}});
  const material = {name: 'Test', type: 'PLA', settings: {}, vars: {chamber_temperatures: 45}};
  const mesh = {vertices: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10]};
  const model = {id: 'm', name: 'Würfel', path: 'p', enabled: true, x: 100, y: 100};
  const run = firstLayer => buildJob({base: clone(base), values: {}, byKey, models: [model], meshes: new Map([['p', mesh]]), orca: {materials: [material]}, rules, firstLayer});
  const without = run([]);
  assert.deepEqual(without.problems, []);
  assert.equal(without.job.config.configuration.printer_settings.start_gcode, 'G28');
  const withFirst = run(['layer_gcode']);
  assert.deepEqual(withFirst.problems, []);
  const s = withFirst.job.config.configuration.printer_settings;
  assert.equal(s.start_gcode, 'G28\n; --- Erste Schicht: layer_gcode (nachgebildet) ---\nM73 L{0+1} 45 {(filament_max_volumetric_speed[0])}\n');
  assert.equal(s.layer_gcode, 'M73 L{layer_num+1} 45 {(filament_max_volumetric_speed[0])}', 'Original ab Schicht 2 wie bisher');
});

test('Katalog: genau die Bambu-/Orca-Originalprofile mit Schichtcode sind gekennzeichnet, Prusa-Profile nicht', () => {
  const fromVendor = e => Boolean(e.variant) || /Originalprofil/.test(e.source || '');
  let marked = 0;
  for (const e of catalog) {
    const fields = FIRST_LAYER_FIELDS.filter(f => String(e.scripts?.[f] || '').trim());
    if (fromVendor(e) && fields.length) { assert.deepEqual(e.firstLayerScripts, fields, e.id); marked++; } else assert.equal(e.firstLayerScripts, undefined, e.id);
    if (e.maker === 'Prusa Research') assert.equal(e.firstLayerScripts, undefined, 'Prusa unverändert');
  }
  assert.ok(marked >= 120, `${marked} gekennzeichnet`);
  assert.deepEqual(catalog.find(e => e.id === 'bambu-p2s-04-preview').firstLayerScripts, ['layer_gcode']);
  assert.deepEqual(catalog.find(e => e.id === 'anycubic-kobra-s1-max')?.firstLayerScripts?.includes('before_layer_gcode'), true);
});

const makeAnswers = (id, size) => { const a = initialAnswers(catalog.find(e => e.id === id)); a.materials = []; if (size) applyNozzle(a, size); return a; };
const makePrinter = a => printerFromAnswers(a, {makePrinter: ({name}) => ({id: 'p1', name, settings: {}}), base: {}, byKey, taken: [], names: [], neutralSkeleton: () => ({})});

test('Drucker aus dem Assistenten: Nachbildung der ersten Schicht an, angewendete Düse gemerkt, Schalter im Druckerprofil', () => {
  const printer = makePrinter(makeAnswers('bambu-p2s-04-preview'));
  assert.deepEqual(printer.first_layer_scripts, ['layer_gcode']);
  assert.equal(printer.first_layer_emulation, true);
  assert.equal(printer.nozzle_applied, 0.4);
  assert.equal(makePrinter(makeAnswers('bambu-x1-carbon-04-preview', 0.6)).nozzle_applied, 0.6);
  assert.equal(makePrinter(makeAnswers('prusa30-prusa-core-one-indx-4t')).first_layer_scripts, undefined, 'Prusa-Profile: keine Nachbildung');
  const html = renderPrinterManager({printers: [printer], printer: {...printer, id: 'p1', materials: [], settings: {}}, materials: [], byKey, filter: '', tools: 1});
  assert.match(html, /data-printer-field="first_layer_emulation" checked/);
  assert.match(html, /layer_gcode auch für die erste Schicht/);
  const off = renderPrinterManager({printers: [printer], printer: {...printer, first_layer_emulation: false, id: 'p1', materials: [], settings: {}}, materials: [], byKey, filter: '', tools: 1});
  assert.doesNotMatch(off, /first_layer_emulation" checked/);
  assert.doesNotMatch(renderPrinterManager({printers: [{id: 'x'}], printer: {id: 'x', name: 'X', materials: [], settings: {}}, materials: [], byKey, filter: '', tools: 1}), /first_layer_emulation/, 'Drucker ohne Katalogangabe: kein Schalter');
});

test('nozzleValues / materialVarsFor: Grundprofil plus Abweichungen der Düse', () => {
  const x1c = catalog.find(e => e.id === 'bambu-x1-carbon-04-preview');
  assert.deepEqual(nozzleValues(x1c, 0.4), {scripts: x1c.scripts, params: x1c.params, process: x1c.process});
  assert.equal(nozzleValues(x1c, 0.6).process.retract_length, 1.4);
  assert.equal(nozzleValues(x1c, 0.5).process.retract_length, x1c.process.retract_length, 'Größe ohne Herstellerprofil: Grundprofil');
  const pla = database.find(m => m.id === 'bambu-pla-basic');
  assert.deepEqual(materialVarsFor(pla, 'P2S', 0.4), {...pla.vendor.values, ...(pla.vendor.byPrinter.P2S || {})});
  assert.deepEqual(materialVarsFor(pla, 'P2S', 0.2), {...pla.vendor.values, ...(pla.vendor.byPrinter.P2S || {}), ...pla.vendor.byPrinter['P2S 0.2']});
});

test('Düsenwechsel: Skripte, Maschinenwerte, Prozess-Vorgaben und Materialwerte folgen der neuen Düse; Handänderungen bleiben', () => {
  const entry = catalog.find(e => e.id === 'bambu-x1-carbon-04-preview');
  const printer = makePrinter(makeAnswers(entry.id));
  printer.settings.nozzle_diameter = 0.4;
  const proc = {id: 'proc1', name: 'Prozess', values: {retract_length: entry.process.retract_length, retract_before_travel: entry.process.retract_before_travel, nozzle_diameter: 0.4, layer_height: 0.2}, origins: {retract_length: 'Hersteller: X'}};
  const manualProc = {id: 'proc2', name: 'Eigener', values: {retract_length: 0.9, nozzle_diameter: 0.4}, origins: {retract_length: 'Manuell'}};
  const state = {printers: [printer], filaments: []};
  loadMaterials({state, materials: [database.find(m => m.id === 'bambu-pla-basic')], printerIds: [printer.id], byKey, pick: () => ({})});
  printer.variant = 'X1 Carbon'; // wie beim Laden (Variante des Katalogs)
  const material = printer.material_profiles[0];
  material.vars = materialVarsFor(database.find(m => m.id === 'bambu-pla-basic'), 'X1 Carbon', 0.4);
  const done = syncNozzle(printer, entry, 0.6, {processes: [proc, manualProc], database});
  assert.equal(done.from, 0.4);
  assert.equal(done.to, 0.6);
  assert.equal(printer.nozzle_applied, 0.6);
  assert.equal(printer.settings.nozzle_diameter, 0.6);
  assert.equal(printer.settings.start_gcode, entry.nozzleVariants['0.6'].scripts.start_gcode, 'düsenspezifischer Startcode');
  assert.equal(printer.process_defaults.retract_length, 1.4);
  assert.equal(printer.process_defaults.retract_before_travel, 3, 'Wert der 0,6-mm-Düse');
  assert.equal(proc.values.retract_length, 1.4, 'Prozess mit Herstellerwert folgt');
  assert.equal(proc.origins.retract_length, 'Hersteller: Düse 0.6');
  assert.equal(proc.values.retract_before_travel, 3);
  assert.equal(proc.values.nozzle_diameter, 0.6);
  assert.equal(manualProc.values.retract_before_travel, undefined, 'Prozess ohne diesen Herstellerwert bekommt ihn nicht');
  assert.equal(manualProc.values.retract_length, 0.9, 'manuell eingestellter Rückzug bleibt');
  assert.ok(done.kept.some(k => /Prozess „Eigener“: retract_length/.test(k)), done.kept.join(' | '));
  // zurück auf 0,4: wieder Grundprofil
  const back = syncNozzle(printer, entry, 0.4, {processes: [proc, manualProc], database});
  assert.equal(back.from, 0.6);
  assert.equal(printer.settings.start_gcode, entry.scripts.start_gcode);
  assert.equal(printer.process_defaults.retract_length, entry.process.retract_length);
  assert.equal(printer.process_defaults.retract_before_travel, entry.process.retract_before_travel, 'Grundprofil-Wert kehrt zurück');
  assert.equal(proc.values.retract_before_travel, entry.process.retract_before_travel);
  assert.equal(proc.values.nozzle_diameter, 0.4);
  assert.equal(manualProc.values.retract_length, 0.9);
});

test('Düsenwechsel: von Hand geänderte Skripte und Maschinenwerte bleiben, Materialwerte folgen der Düsenvariante', () => {
  const entry = catalog.find(e => e.id === 'bambu-p1s-04-preview');
  const printer = makePrinter(makeAnswers(entry.id));
  printer.variant = 'P1S';
  printer.settings.start_gcode += '\nM117 meine Zeile';
  const source = database.find(m => m.vendor?.byPrinter?.['P1S 0.2']);
  assert.ok(source, 'Material mit P1S-Düsenvariante');
  printer.material_profiles = [{id: source.id, name: source.name, vars: materialVarsFor(source, 'P1S', 0.4), vendor_source: source.vendor.source}];
  const key = Object.keys(source.vendor.byPrinter['P1S 0.2'])[0];
  const edited = key === 'additional_cooling_fan_speed' ? 'filament_max_volumetric_speed' : 'additional_cooling_fan_speed';
  printer.material_profiles[0].vars[edited] = 99; // manuell
  const done = syncNozzle(printer, entry, 0.2, {processes: [], database});
  assert.ok(printer.settings.start_gcode.endsWith('M117 meine Zeile'), 'eigener Startcode bleibt');
  assert.ok(done.kept.includes('Skript start_gcode'), done.kept.join(' | '));
  const nextVars = materialVarsFor(source, 'P1S', 0.2);
  assert.equal(printer.material_profiles[0].vars[key], nextVars[key], 'Materialwert der 0,2-mm-Düse');
  if (nextVars[edited] !== materialVarsFor(source, 'P1S', 0.4)[edited]) assert.equal(printer.material_profiles[0].vars[edited], 99, 'manueller Materialwert bleibt');
  assert.equal(syncNozzle(printer, entry, 0.2, {database}), null, 'gleiche Düse: nichts zu tun');
  assert.equal(syncNozzle({settings: {}}, undefined, 0.6), null, 'ohne Katalogeintrag: nichts');
  assert.equal(syncNozzle({settings: {}}, {nozzle: 0.4, scripts: {}}, 0.6), null, 'Katalogeintrag ohne Düsenvarianten: nichts');
  const a2l = catalog.find(e => e.id === 'bambu-a2l-04-preview');
  const p = makePrinter(makeAnswers(a2l.id));
  syncNozzle(p, a2l, 0.6, {});
  assert.deepEqual(p.settings.machine_max_feedrate_x, [500, 200], 'Maschinenwert der Düse');
  syncNozzle(p, a2l, 0.4, {});
  assert.deepEqual(p.settings.machine_max_feedrate_x, a2l.params.machine_max_feedrate_x);
  assert.equal(p.nozzle_applied, 0.4);
});

test('Katalog: bei relativer Extrusion steht „G92 E0“ in layer_gcode oder before_layer_gcode (die Engine verlangt es), bei absoluter in keinem Schichtfeld', () => {
  const code = text => String(text || '').split('\n').map(l => l.split(';')[0]).join('\n');
  const reset = /G92\s+E0/i;
  let relative = 0;
  for (const e of catalog.filter(x => Boolean(x.variant) || /Originalprofil/.test(x.source || ''))) {
    const either = reset.test(`${code(e.scripts?.before_layer_gcode)}\n${code(e.scripts?.layer_gcode)}`);
    if (e.params?.use_relative_e_distances === true) { relative++; assert.ok(either, `${e.id}: G92 E0 fehlt`); }
    else assert.ok(!either, `${e.id}: G92 E0 bei absoluter Extrusion`);
  }
  assert.ok(relative >= 120, `${relative} Profile mit relativer Extrusion`);
  for (const e of catalog.filter(x => x.variant)) assert.ok(reset.test(code(e.scripts.layer_gcode)), `${e.id}: Bambu-Port ohne G92 E0 im layer_gcode`);
});

test('Nicht portierte Bambu-Drucker sind deaktiviert: im Assistenten nicht auswählbar, im Katalog erhalten', async () => {
  const {filterCatalog} = await import('../frontend/core/printer-setup.js');
  const off = ['p3c', 'h3c', 'h2d', 'h2d-pro', 'h2c', 'x2d'].map(m => `bambu-${m}-04-preview`);
  for (const id of off) {
    const e = catalog.find(x => x.id === id);
    assert.equal(e.disabled, true, id);
    assert.match(e.disabledReason, /Nicht portiert/);
  }
  const shown = filterCatalog(catalog, '', 'Bambu Lab').map(e => e.id);
  assert.equal(shown.length, 10, 'nur die 10 portierten Bambu-Drucker');
  for (const id of off) assert.ok(!shown.includes(id), id);
  assert.equal(filterCatalog(catalog, 'h2d').length, 0, 'auch die Suche findet sie nicht');
  assert.equal(catalog.filter(e => e.disabled).length, 6, 'sonst ist nichts deaktiviert');
});
