import test from 'node:test';
import assert from 'node:assert/strict';
import {withOffsets, withAutoWidth, autoWidth} from '../frontend/core/profiles.js';

test('Automatische Linienbreite ist standardmäßig an (120 % der Düse)', () => {
  const out = withOffsets({perimeter_extrusion_width: '0.45', layer_height: 0.2}, {}, []);
  assert.equal(out.perimeter_extrusion_width, '120%');
  assert.equal(out.extrusion_width, '120%');
  assert.equal(out.layer_height, 0.2);
});
test('Abschalten und eigener Faktor', () => {
  const off = {'simpliy.auto_width': false, perimeter_extrusion_width: '0.45'};
  assert.equal(withAutoWidth(off).perimeter_extrusion_width, '0.45');
  assert.equal(withAutoWidth({'simpliy.auto_width_percent': 110}).infill_extrusion_width, '110%');
  assert.deepEqual(autoWidth({}), {enabled: true, percent: 120});
});

test('Automatische Breite und Schichthöhen passen zu jeder Düsengröße (0,25 / 0,4 / 0,5 / 1 mm …)', async () => {
  const {defaultQualities} = await import('../frontend/core/profiles.js');
  const names = n => defaultQualities({nozzle_diameter: n}).map(q => q.name);
  assert.deepEqual(names(0.4), ['0,10 mm', '0,15 mm', '0,20 mm', '0,25 mm', '0,30 mm']);
  assert.deepEqual(names(0.25), ['0,05 mm', '0,10 mm', '0,15 mm', '0,20 mm']);
  assert.deepEqual(names(1), ['0,15 mm', '0,20 mm', '0,25 mm', '0,30 mm', '0,40 mm', '0,50 mm', '0,60 mm', '0,80 mm']);
  assert.ok(names(0.5).includes('0,40 mm'));
  for (const n of [0.25, 0.4, 0.5, 1]) assert.equal(withAutoWidth({}).perimeter_extrusion_width, '120%', 'Prozent der jeweiligen Düse: ' + (n * 1.2).toFixed(2) + ' mm');
});

test('Auto-Konfiguration Düsendurchmesser: einmalig, steuert nur nozzle_diameter, Vorhandenes bleibt', async () => {
  const P = await import('../frontend/core/profiles.js');
  const state = {presets: [{id: 'x', kind: 'extras', name: 'E', values: {}}], auto_keys: {brim_width: 'extras'}};
  assert.equal(P.ensureNozzleAuto(state), true);
  assert.equal(P.ensureNozzleAuto(state), false, 'nur einmal');
  assert.deepEqual(P.autoCategories(state).map(c => c.id), ['nozzle', 'material', 'quality', 'extras', 'change']);
  assert.equal(state.auto_keys.nozzle_diameter, 'nozzle');
  assert.equal(state.auto_keys.brim_width, 'extras');
  const nozzles = state.presets.filter(p => p.kind === 'nozzle');
  assert.deepEqual(nozzles.map(p => p.name), ['0,25 mm', '0,4 mm', '0,5 mm', '0,6 mm', '0,8 mm', '1 mm']);
  assert.equal(state.presets.find(p => p.id === 'x').name, 'E');
  const keys = ['nozzle_diameter', 'layer_height', 'brim_width'];
  assert.deepEqual([...P.controlled('nozzle', keys, new Map(), state)], ['nozzle_diameter']);
  const proc = {values: {nozzle_diameter: 0.4, layer_height: 0.2}, origins: {}};
  P.applyControlled(proc, nozzles[0].values, P.controlled('nozzle', keys, new Map(), state), 'Düsendurchmesser: 0,25 mm');
  assert.equal(proc.values.nozzle_diameter, 0.25);
  assert.equal(proc.values.layer_height, 0.2, 'Schichthöhe unberührt');
});
