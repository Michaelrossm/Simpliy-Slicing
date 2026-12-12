import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {materialWarning, settingProblem, namedProblem, overhangArea, calibrationFirmwareWarning, OVERHANG_AREA} from '../frontend/core/advice.js';
import * as P from '../frontend/core/profiles.js';

test('ohne Material wird nur gewarnt, mit Temperaturen', () => {
  const values = {first_layer_temperature: [200], first_layer_bed_temperature: [0]};
  const process = {name: 'Modell', values: {}, material_id: 'weg'};
  assert.match(materialWarning({process, printer: {name: 'MK3S'}, materials: [], values}), /kein Material hinterlegt.*Düse 200 °C, Heizbett 0 °C/);
  assert.equal(materialWarning({process, materials: [{id: 'weg'}], values}), '');
});

test('Schichthöhe wird sofort geprüft und mit Namen gemeldet', () => {
  for (const bad of ['abc', 0, -1, 5]) assert.match(settingProblem('layer_height', bad, [0.4]), /^Schichthöhe: /, String(bad));
  assert.equal(settingProblem('layer_height', 0.2, [0.4]), '');
  assert.equal(settingProblem('first_layer_height', '75%', 0.4), '');
  assert.equal(settingProblem('perimeters', 'x', 0.4), '');
  assert.equal(namedProblem('layer_height: keine Zahl', k => (k === 'layer_height' ? 'Schichthöhe' : '')), 'Schichthöhe: keine Zahl');
});

test('Überhänge: freie Unterseite zählt, die Standfläche nicht, auch gespiegelt', () => {
  const quad = z => [0, 0, z, 20, 0, z, 0, 20, z];
  const mesh = {vertices: [...quad(0), ...quad(10)], indices: [0, 2, 1, 3, 5, 4]};
  const rows = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  assert.equal(overhangArea(mesh, rows, [0, 0, 0]), 200);
  assert.ok(200 > OVERHANG_AREA);
  assert.equal(overhangArea(mesh, [[-1, 0, 0], [0, 1, 0], [0, 0, 1]], [0, 0, 0]), 200);
});

test('Kalibrierung warnt nur bei nicht unterstützter Firmware', () => {
  for (const flavor of ['reprapfirmware', 'marlin', 'marlin2', 'klipper']) assert.equal(calibrationFirmwareWarning(flavor), '', flavor);
  assert.match(calibrationFirmwareWarning('smoothie'), /RepRapFirmware, Marlin und Klipper/);
});

test('Erststart: Beispielmaterialien PLA und PETG haben Standardtemperaturen', () => {
  const read = n => JSON.parse(fs.readFileSync(new URL('../frontend/' + n, import.meta.url), 'utf8'));
  const state = read('initial_state.json'), byKey = new Map(read('engine-catalog.json').map(s => [s.key, s]));
  const base = Object.fromEntries([...byKey.values()].map(s => [s.key, s.default]));
  P.migrate(state, {byKey, base, resolveOld: () => ({})});
  const of = name => state.filaments.find(m => m.name === name).settings;
  const one = v => (Array.isArray(v) ? v[0] : v);
  for (const [name, type, first, temperature, bed] of [['PLA', 'PLA', 215, 215, 60], ['PETG', 'PETG', 230, 240, 85]]) {
    const s = of(name);
    assert.deepEqual([one(s.filament_type), one(s.first_layer_temperature), one(s.temperature), one(s.first_layer_bed_temperature), one(s.bed_temperature)], [type, first, temperature, bed, name === 'PETG' ? 90 : bed], name);
  }
});
