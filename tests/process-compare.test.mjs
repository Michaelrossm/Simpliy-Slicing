import test from 'node:test';
import assert from 'node:assert/strict';
import {differences, adoptValue, restoreValue} from '../frontend/core/process-compare.js';

const byKey = new Map();
const make = values => ({values, origins: {}});

test('nur abweichende Werte, Zahl und Text mit gleichem Inhalt gelten als gleich', () => {
  const a = make({layer_height: 0.2, perimeters: 2, brim_width: 3});
  const b = make({layer_height: '0.2', perimeters: 3});
  assert.deepEqual(differences(a, b, byKey).sort(), ['brim_width', 'perimeters']);
});

test('übernehmen und zurücknehmen stellt Wert und Herkunft wieder her', () => {
  const a = make({perimeters: 4});
  const b = {values: {perimeters: 2}, origins: {perimeters: 'Qualität: Fein'}};
  const before = adoptValue(a, b, 'perimeters');
  assert.equal(b.values.perimeters, 4);
  assert.equal(b.origins.perimeters, 'Manuell');
  restoreValue(b, 'perimeters', before);
  assert.equal(b.values.perimeters, 2);
  assert.equal(b.origins.perimeters, 'Qualität: Fein');
});

test('ein in der Quelle fehlender Wert wird im Ziel entfernt', () => {
  const a = make({});
  const b = make({brim_width: 3});
  const before = adoptValue(a, b, 'brim_width');
  assert.equal(Object.hasOwn(b.values, 'brim_width'), false);
  restoreValue(b, 'brim_width', before);
  assert.equal(b.values.brim_width, 3);
});
