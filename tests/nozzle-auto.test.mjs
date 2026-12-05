import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../frontend/core/profiles.js';

const ids = state => P.autoCategories(state).map(c => c.id);

test('Düsen-Auto-Konfiguration ist fest und steht vor dem Material', () => {
  assert.deepEqual(ids({}).slice(0, 3), ['nozzle', 'material', 'quality']);
  // gelöscht oder früher hinter der Schichthöhe gespeichert
  assert.deepEqual(ids({auto_categories: [{id: 'material'}, {id: 'quality'}]}), ['nozzle', 'material', 'quality']);
  assert.deepEqual(ids({auto_categories: [{id: 'material'}, {id: 'quality'}, {id: 'nozzle'}, {id: 'extras'}]}), ['nozzle', 'material', 'quality', 'extras']);
  assert.ok(P.BUILTIN_AUTO.includes('nozzle'));
});

test('gelöschte Düsenoptionen werden wiederhergestellt, einzelne bleiben gelöscht', () => {
  const state = {nozzle_scheme: 1, auto_keys: {nozzle_diameter: 'nozzle'}, presets: []};
  assert.equal(P.ensureNozzleAuto(state), true);
  assert.equal(state.presets.length, P.NOZZLE_SIZES.length);
  state.presets.shift();
  assert.equal(P.ensureNozzleAuto(state), false);
  assert.equal(state.presets.length, P.NOZZLE_SIZES.length - 1);
});

test('eigene Düsengröße: anlegen, einsortieren, nicht doppelt, Unsinn ablehnen', () => {
  const state = {};
  P.ensureNozzleAuto(state);
  const {option, existed} = P.addNozzleSize(state, '0,3 mm');
  assert.equal(existed, false);
  assert.equal(option.name, '0,3 mm');
  assert.equal(option.values.nozzle_diameter, 0.3);
  assert.deepEqual(state.presets.map(p => p.values.nozzle_diameter), [0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1]);
  assert.equal(P.addNozzleSize(state, '0.4').existed, true);
  for (const bad of ['', 'abc', '0', '12', '-0,4']) assert.ok(P.addNozzleSize(state, bad).error, bad);
  assert.equal(P.optionNozzle(option.id, id => state.presets.find(p => p.id === id)?.values.nozzle_diameter), 0.3);
});
