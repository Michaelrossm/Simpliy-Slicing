import test from 'node:test';
import assert from 'node:assert/strict';
import {printerScriptText, s3dToPrusa, moveScriptsToPrinters, PRINTER_SCRIPTS, SCRIPT_KEY_LIST} from '../frontend/core/printer-scripts.js';
import {renderPrinterManager} from '../frontend/ui/profile-ui.js';

const clone = v => JSON.parse(JSON.stringify(v));
const MACRO = 'M98 P"0:/macros/print/start.g" S[first_layer_bed_temperature] H[first_layer_temperature] X{first_layer_print_min[0]} Y{first_layer_print_min[1]} I{first_layer_print_max[0]} J{first_layer_print_max[1]}';

test('Skripttext: Simplify3D-Platzhalter auf Prusa, feste Zahlen im Startmakro durch Platzhalter, Pfad bleibt', () => {
  assert.equal(s3dToPrusa('M140 S[bed0_temperature]\nM104 S[extruder0_temperature]\nM98 P"a.g" X[build_min_x] Y[build_min_y] I[build_max_x] J[build_max_y]'),
    'M140 S[first_layer_bed_temperature]\nM104 S[first_layer_temperature]\nM98 P"a.g" X{first_layer_print_min[0]} Y{first_layer_print_min[1]} I{first_layer_print_max[0]} J{first_layer_print_max[1]}');
  assert.equal(printerScriptText('start_gcode', 'M98 P"0:/macros/print/start.g" S55 H260 X103.05 Y78.602 I155.45 J131.398'), MACRO);
  assert.equal(printerScriptText('start_gcode', 'M98 P"0:/sys/print/start.g" S55 H260 X1 Y2 I3 J4'), MACRO.replace('macros', 'sys'), 'Pfad bleibt');
  assert.equal(printerScriptText('start_gcode', MACRO), MACRO, 'Platzhalter bleiben');
  assert.equal(printerScriptText('end_gcode', 'M98 P"0:/sys/print/End.g"'), 'M98 P"0:/sys/print/End.g"');
  assert.equal(printerScriptText('end_gcode', 'M98 P"0:/macros/print/start.g" S55 H260 X1 Y2 I3 J4'), 'M98 P"0:/macros/print/start.g" S55 H260 X1 Y2 I3 J4', 'Zahlen werden nur im Startcode ersetzt');
});

const workspace = () => ({
  active_process_id: 'p-aktiv',
  printers: [
    {id: 'a', name: 'Drucker A', settings: {start_gcode: 'M862.3 Prusa-Standard', end_gcode: 'M104 S0'}, material_profiles: [{id: 'mp', name: 'Profilmaterial', settings: {start_gcode: 'x', temperature: 200}}]},
    {id: 'b', name: 'Drucker B', settings: {start_gcode: 'B-Start'}},
  ],
  processes: [
    {id: 'p-aktiv', name: 'Prozess A', printer_id: 'a', values: {start_gcode: 'M140 S[bed0_temperature]', layer_height: 0.2}, origins: {start_gcode: 'Import', layer_height: 'Manuell'}},
    {id: 'p-zwei', name: 'Prozess A2', printer_id: 'a', values: {start_gcode: 'ANDERER START', end_gcode: 'M98 P"0:/sys/print/End.g"'}},
    {id: 'p-b', name: 'Prozess B', printer_id: 'b', values: {layer_height: 0.3}},
    {id: 'p-ohne', name: 'Ohne Drucker', printer_id: 'gibt-es-nicht', values: {start_gcode: 'bleibt'}},
  ],
  process_library: [{id: 'lib', name: 'Gespeichert A', data: {printer_id: 'a', values: {start_gcode: 'M98 P"0:/macros/print/start.g" S55 H260 X1 Y2 I3 J4'}}}],
  filaments: [{id: 'f1', name: 'PLA', settings: {start_gcode: MACRO, temperature: 210}}, {id: 'f2', name: 'ABS', settings: {end_gcode: 'E', bed_temperature: 90}}],
});

test('Skripte aus Prozessen und Materialien in die Drucker: aktiver Prozess gewinnt, Platzhalter umgestellt, Rest bleibt, Sicherung vorhanden', () => {
  const state = workspace();
  const report = moveScriptsToPrinters(state, {now: 'JETZT'});
  const a = state.printers[0], b = state.printers[1];
  assert.equal(a.settings.start_gcode, 'M140 S[first_layer_bed_temperature]', 'Skript des aktiven Prozesses, S3D-Platzhalter umgestellt');
  assert.equal(a.settings.end_gcode, 'M98 P"0:/sys/print/End.g"', 'End-Skript aus dem anderen Prozess ersetzt den Standard des Druckers');
  assert.equal(b.settings.start_gcode, 'B-Start', 'Drucker ohne Skripte in Prozessen bleibt unverändert');
  assert.ok(report.conflicts.some(c => /Drucker A: start_gcode in „Prozess A2“ weicht ab/.test(c)));
  assert.ok(report.conflicts.some(c => /„Gespeichert A“/.test(c)));
  // aus Prozessen, gespeicherten Prozessen und Materialien entfernt; Übriges bleibt
  assert.deepEqual(state.processes[0].values, {layer_height: 0.2});
  assert.deepEqual(state.processes[0].origins, {layer_height: 'Manuell'});
  assert.deepEqual(state.processes[1].values, {});
  assert.deepEqual(state.process_library[0].data.values, {});
  assert.deepEqual(state.filaments[0].settings, {temperature: 210});
  assert.deepEqual(state.filaments[1].settings, {bed_temperature: 90});
  assert.deepEqual(a.material_profiles[0].settings, {temperature: 200});
  assert.equal(state.processes[3].values.start_gcode, 'bleibt', 'Prozess ohne vorhandenen Drucker bleibt unberührt');
  assert.equal(report.materials, 3);
  assert.equal(report.cleared, 1 + 2 + 1 + 1 + 1 + 1, 'Prozess A, Prozess A2 (2), Bibliothek, PLA, ABS, Profilmaterial');
  // Sicherung enthält alles Entfernte
  const backup = state.script_backup[0];
  assert.equal(backup.at, 'JETZT');
  assert.deepEqual(backup.processes.map(p => [p.name, Object.keys(p.values).sort()]), [['Prozess A', ['start_gcode']], ['Prozess A2', ['end_gcode', 'start_gcode']]]);
  assert.equal(backup.library[0].values.start_gcode.includes('S55 H260'), true);
  assert.deepEqual(backup.materials.map(m => m.name).sort(), ['ABS', 'PLA', 'Profilmaterial']);
  // zweiter Lauf: nichts mehr zu tun, keine neue Sicherung
  const again = moveScriptsToPrinters(state);
  assert.deepEqual([again.moved.length, again.cleared, again.materials], [0, 0, 0]);
  assert.equal(state.script_backup.length, 1);
});

test('Skripte verschieben: ohne aktiven Prozess der erste des Druckers, gespeicherte Prozesse nur wenn kein Prozess das Feld hat; Sicherung auf 5 Läufe begrenzt', () => {
  const state = workspace();
  state.active_process_id = 'p-zwei';
  moveScriptsToPrinters(state);
  assert.equal(state.printers[0].settings.start_gcode, 'ANDERER START', 'aktiver Prozess zuerst');
  const libraryOnly = {printers: [{id: 'a', name: 'A', settings: {}}], processes: [{id: 'p', printer_id: 'a', values: {layer_height: 0.2}}],
    process_library: [{id: 'l', name: 'L', data: {printer_id: 'a', values: {end_gcode: 'M84'}}}], filaments: []};
  moveScriptsToPrinters(libraryOnly);
  assert.equal(libraryOnly.printers[0].settings.end_gcode, 'M84');
  let many = clone(workspace());
  for (let i = 0; i < 7; i++) { many.printers[0].settings = {}; many.processes[0].values = {start_gcode: `S${i}`}; many.processes[0].printer_id = 'a'; moveScriptsToPrinters(many, {now: `T${i}`}); }
  assert.equal(many.script_backup.length, 5);
  assert.equal(many.script_backup.at(-1).at, 'T6');
});

test('Druckerverwaltung: Skripte des Druckers sind bearbeitbar (Textfelder je Skriptfeld) mit Übernahme-Schaltfläche', () => {
  const printer = {id: 'p', name: 'MK3S-Reprap', materials: [], settings: {start_gcode: 'M98 P"0:/macros/print/start.g" S[first_layer_bed_temperature]', end_gcode: 'M84', pause_print_gcode: ''}};
  const html = renderPrinterManager({printers: [printer], printer, materials: [], byKey: new Map(), filter: '', tools: 1});
  for (const key of SCRIPT_KEY_LIST) assert.ok(html.includes(`data-printer-setting="${key}" data-type="script"`), key);
  assert.equal(PRINTER_SCRIPTS.length, 8);
  assert.match(html, /<textarea[^>]*data-printer-setting="start_gcode"[^>]*>M98 P&quot;0:\/macros\/print\/start\.g&quot; S\[first_layer_bed_temperature\]<\/textarea>/);
  assert.match(html, /data-action="printer-scripts-adopt"/);
  assert.match(html, /Skripte gehören zum Drucker/);
});

test('Druckerwerte im Prozess (G-Code-Variante, Düse …) wandern in den Drucker; Materialien behalten ihre Werte', () => {
  const state = {
    active_process_id: 'p1',
    printers: [{id: 'a', name: 'A', settings: {gcode_flavor: 'marlin', nozzle_diameter: [0.4]}}],
    processes: [{id: 'p1', name: 'P1', printer_id: 'a', values: {gcode_flavor: 'reprapfirmware', nozzle_diameter: [0.6], layer_height: 0.2, gcode_comments: false}, origins: {gcode_flavor: 'Import'}},
      {id: 'p2', name: 'P2', printer_id: 'a', values: {gcode_flavor: 'klipper', layer_height: 0.3}}],
    filaments: [{id: 'f', name: 'F', settings: {gcode_flavor: 'x', temperature: 200}}],
  };
  const report = moveScriptsToPrinters(state, {isPrinterKey: k => ['gcode_flavor', 'nozzle_diameter', 'gcode_comments'].includes(k)});
  assert.equal(state.printers[0].settings.gcode_flavor, 'reprapfirmware', 'aktiver Prozess gewinnt');
  assert.deepEqual(state.printers[0].settings.nozzle_diameter, [0.6]);
  assert.equal(state.printers[0].settings.gcode_comments, false);
  assert.deepEqual(state.processes[0].values, {layer_height: 0.2});
  assert.deepEqual(state.processes[1].values, {layer_height: 0.3});
  assert.ok(report.conflicts.some(c => /gcode_flavor in „P2“/.test(c)));
  assert.deepEqual(state.filaments[0].settings, {gcode_flavor: 'x', temperature: 200}, 'Material bleibt (nur Skripte werden dort entfernt)');
});

import {processGroups} from '../frontend/ui/workbench.js';
test('Prozessliste nach Drucker getrennt, Prozesse ohne Drucker gesondert zum Zuordnen', () => {
  const printers = [{id: 'a', name: 'A'}, {id: 'b', name: 'B'}];
  const one = [{id: '1', printer_id: 'a'}, {id: '2', printer_id: 'a'}];
  assert.deepEqual(processGroups(one, printers), [{title: null, items: one}], 'eine Gruppe: keine Überschriften');
  const mixed = [{id: '1', printer_id: 'b'}, {id: '2', printer_id: 'a'}, {id: '3', printer_id: 'weg'}];
  const groups = processGroups(mixed, printers);
  assert.deepEqual(groups.map(g => [g.title, g.items.map(x => x.id)]), [['A', ['2']], ['B', ['1']], ['Ohne Drucker – bitte zuordnen', ['3']]]);
  assert.equal(groups[2].orphan, true);
  assert.equal(processGroups([{id: '3', printer_id: 'weg'}], printers)[0].orphan, true, 'allein verwaist: trotzdem markiert');
});
