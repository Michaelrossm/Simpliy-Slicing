import test from 'node:test';
import assert from 'node:assert/strict';
import {makeVariant, syncVariants, resetToBase, ownKeys, baseOf} from '../frontend/core/process-variants.js';

const setup = () => {
  const base = {id: 'b', name: 'Standard', library_id: 's1', printer_id: 'x', material_id: 'pla', values: {temperature: 210, layer_height: 0.2}, origins: {}};
  const variant = makeVariant(base, 'v', [base]);
  return {base, variant, all: [base, variant]};
};

test('Variante folgt der Basis, eigene Werte bleiben', () => {
  const {base, variant, all} = setup();
  assert.equal(variant.name, 'Standard – Variante');
  assert.equal(variant.library_id, undefined);
  variant.values.layer_height = 0.1;
  syncVariants(all);
  base.values.temperature = 230;
  base.values.layer_height = 0.3;
  base.values.brim_width = 5;
  syncVariants(all);
  assert.deepEqual(variant.values, {temperature: 230, layer_height: 0.1, brim_width: 5});
  assert.deepEqual([...ownKeys(variant)], ['layer_height']);
  delete base.values.brim_width;
  syncVariants(all);
  assert.equal(Object.hasOwn(variant.values, 'brim_width'), false);
});

test('gleichzeitige Änderung: die Variante behält ihren Wert', () => {
  const {base, variant, all} = setup();
  variant.values.temperature = 200;
  base.values.temperature = 240;
  syncVariants(all);
  assert.equal(variant.values.temperature, 200);
});

test('Material der Basis wird mitgenommen, eigenes Material bleibt', () => {
  const {base, variant, all} = setup();
  base.material_id = 'petg';
  syncVariants(all);
  assert.equal(variant.material_id, 'petg');
  variant.material_id = 'abs';
  syncVariants(all);
  base.material_id = 'pla';
  syncVariants(all);
  assert.equal(variant.material_id, 'abs');
});

test('zurücksetzen: einzeln und alles', () => {
  const {base, variant, all} = setup();
  variant.values.temperature = 200;
  variant.values.layer_height = 0.1;
  syncVariants(all);
  resetToBase(variant, all, 'temperature');
  base.values.temperature = 250;
  syncVariants(all);
  assert.equal(variant.values.temperature, 250);
  assert.equal(variant.values.layer_height, 0.1);
  resetToBase(variant, all);
  assert.deepEqual(variant.values, base.values);
  assert.equal(ownKeys(variant).size, 0);
});

test('ohne Basis wird die Variante ein normaler Prozess; Varianten haben nur eine Ebene', () => {
  const {base, variant, all} = setup();
  const sibling = makeVariant(variant, 'v2', all);
  assert.equal(baseOf(sibling, [...all, sibling]), base);
  assert.equal(sibling.name, 'Standard – Variante (2)');
  const left = [variant];
  syncVariants(left);
  assert.equal(variant.variant, undefined);
  assert.equal(variant.values.temperature, 210);
});

test('anderer Drucker in der Variante: Abgleich ruht', () => {
  const {base, variant, all} = setup();
  variant.printer_id = 'y';
  base.values.temperature = 260;
  syncVariants(all);
  assert.equal(variant.values.temperature, 210);
});
