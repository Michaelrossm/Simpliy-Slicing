// Kernbausteine der Slicing-Vorbereitung (aus app.js prepareJob herausgelöst): Lüfter-/Temperaturlisten und Zonen im Auftrag.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fansAndTemps, fitToolLists} from '../frontend/core/print-job.js';
import {installNativeZones} from '../frontend/core/native-zone-plan.js';

test('fansAndTemps: Listen je Werkzeug, fehlende Werte werden leer', () => {
  const out = fansAndTemps({'simpliy.fans': [{index: 0, name: 'Teil', setpoints: [[1, 50]], extra: 'x'}], 'simpliy.temps': {t0: [[1, 200]], t1: [[1, 210]], bed: [[1, 60]]}}, 3);
  assert.deepEqual(out.fans, [{index: 0, name: 'Teil', setpoints: [[1, 50]]}]);
  assert.deepEqual(out.temps, {tools: [[[1, 200]], [[1, 210]], []], bed: [[1, 60]], chamber: []});
  assert.deepEqual(fansAndTemps({}, 1), {fans: [], temps: {tools: [[]], bed: [], chamber: []}});
  assert.deepEqual(fansAndTemps({'simpliy.fans': 'kaputt'}, 1).fans, []);
});

const job = () => ({models: [{id: 'a', name: 'Teil A', ranges: []}], config: {configuration: {print_settings: {}, printer_settings: {gcode_flavor: 'marlin2'}}}, summary: [], parts: [{x: 1}]});
const plan = (extra = {}) => ({problems: [], unsupported: [], notes: ['Hinweis'], count: 1, ranges: new Map([['a', [{from: 5, to: 10, height: 0.1, settings: {}}]]]), post: new Map(), ...extra});

test('installNativeZones: Höhenbereiche, Zusammenfassung und Hinweise', () => {
  const j = job();
  const out = installNativeZones(j, plan());
  assert.deepEqual(out.problems, []);
  assert.deepEqual(j.models[0].ranges, [{from: 5, to: 10, height: 0.1, settings: {}}]);
  assert.deepEqual(j.parts, [], 'kein altes Zusammenführen mehr');
  assert.equal(j.summary[0][0], 'Prozesszonen');
  assert.equal(out.notes[0], 'Hinweis');
  assert.match(out.notes.at(-1), /1 Prozesszone\(n\) nativ/);
  assert.equal(j.zonePost, undefined);
});

test('installNativeZones: Werte per Nachbearbeitung setzen Objektmarken im G-Code', () => {
  const j = job();
  const out = installNativeZones(j, plan({post: new Map([['a', {base: {temperature: 205}, baseTemperatures: [205], zones: [{values: {temperature: 220}}]}]])}));
  assert.equal(j.zonePost.objects[0].name, 'Teil A');
  assert.equal(j.config.configuration.print_settings.gcode_label_objects, 'octoprint');
  assert.ok(out.notes.some(n => n.includes('temperature')));
});

test('installNativeZones: mit Problemen oder nicht abbildbaren Werten bleibt der Auftrag unverändert', () => {
  for (const bad of [{problems: ['x']}, {unsupported: [{model: 'a', zone: 'z', keys: ['k']}]}]) {
    const j = job();
    const out = installNativeZones(j, plan(bad));
    assert.deepEqual(out, {notes: [], problems: []});
    assert.deepEqual(j.models[0].ranges, []);
    assert.deepEqual(j.parts, [{x: 1}]);
  }
});

test('installNativeZones: widersprüchliche Hauptprozesse werden als Problem gemeldet, nicht geworfen', () => {
  const j = job();
  j.models.push({id: 'b', name: 'B', ranges: []});
  const post = new Map([['a', {base: {temperature: 205}, baseTemperatures: [], zones: []}], ['b', {base: {temperature: 215}, baseTemperatures: [], zones: []}]]);
  const out = installNativeZones(j, plan({post, ranges: new Map()}));
  assert.equal(out.problems.length, 1);
  assert.match(out.problems[0], /Hauptprozesse/);
});

test('fitToolLists: Versatz der Extruder wird auf die Werkzeuganzahl aufgefüllt, nichts sonst', () => {
  const config = {configuration: {printer_settings: {extruder_offset: [[1, 2]], nozzle_diameter: 0.6}}};
  fitToolLists(config, 3);
  assert.deepEqual(config.configuration.printer_settings.extruder_offset, [[1, 2], [1, 2], [1, 2]]);
  assert.notEqual(config.configuration.printer_settings.extruder_offset[0], config.configuration.printer_settings.extruder_offset[1], 'keine gemeinsame Referenz');
  const ok = {configuration: {printer_settings: {extruder_offset: [[0, 0], [5, 0]]}}};
  fitToolLists(ok, 2);
  assert.deepEqual(ok.configuration.printer_settings.extruder_offset, [[0, 0], [5, 0]]);
  const long = {configuration: {printer_settings: {extruder_offset: [[0, 0], [5, 5], [9, 9]]}}};
  fitToolLists(long, 2);
  assert.deepEqual(long.configuration.printer_settings.extruder_offset, [[0, 0], [5, 5]], 'zu lange Liste wird gekürzt');
  assert.doesNotThrow(() => fitToolLists({}, 2));
});
