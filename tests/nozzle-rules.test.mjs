import test from 'node:test';
import assert from 'node:assert/strict';
import {withOffsets, effectiveRules, optionNozzle} from '../frontend/core/profiles.js';

const off = {'simpliy.auto_width': false};
const rule = (option, items, extra = {}) => ({cat: 'nozzle', option, items, ...extra});
const base = (nozzle, extra = {}) => ({...off, nozzle_diameter: nozzle, retract_length: 1, temperature: 210, first_layer_speed: 20, ...extra});

test('Düsen-Regeln gelten für die tatsächliche Düse des Prozesses, nicht für andere', () => {
  const rules = [rule('nozzle-60', [{key: 'retract_length', delta: 0.5}])];
  assert.equal(withOffsets(base(0.6), {}, rules).retract_length, 1.5);
  assert.equal(withOffsets(base(0.4), {}, rules).retract_length, 1);
  assert.equal(optionNozzle('nozzle-60'), 0.6);
  assert.equal(optionNozzle('preset-x', id => (id === 'preset-x' ? 0.35 : NaN)), 0.35);
});

test('Modi: Abweichung, Faktor, fester Ersatzwert', () => {
  const rules = [rule('nozzle-60', [{key: 'retract_length', mode: 'factor', delta: 1.5}, {key: 'temperature', mode: 'fixed', delta: 225}, {key: 'first_layer_speed', mode: 'delta', delta: 5}])];
  const out = withOffsets(base(0.6), {}, rules);
  assert.equal(out.retract_length, 1.5);
  assert.equal(out.temperature, 225);
  assert.equal(out.first_layer_speed, 25);
});

test('Ausnahmen (Drucker, Material, Schichthöhe) ersetzen die Standardregel, ohne sie aufzusummieren', () => {
  const rules = [rule('nozzle-60', [
    {key: 'temperature', delta: 5},
    {key: 'temperature', delta: 12, scope: {material: 'pla'}},
    {key: 'temperature', delta: 20, scope: {material: 'pla', layerMin: 0.3}},
  ])];
  assert.equal(withOffsets(base(0.6, {layer_height: 0.2}), {material_id: 'petg'}, rules).temperature, 215, 'Standard');
  assert.equal(withOffsets(base(0.6, {layer_height: 0.2}), {material_id: 'pla'}, rules).temperature, 222, 'Material-Ausnahme statt Standard');
  assert.equal(withOffsets(base(0.6, {layer_height: 0.4}), {material_id: 'pla'}, rules).temperature, 230, 'Material + Schichthöhe');
  assert.equal(withOffsets(base(0.6, {layer_height: 0.2}), {material_id: 'pla', printer_id: 'x'}, [rule('nozzle-60', [{key: 'temperature', delta: 7, scope: {printer: 'y'}}])]).temperature, 210, 'falscher Drucker');
});

test('Deaktivierte Regeln und Regeln ohne Wirkung zählen nicht; wiederholtes Berechnen summiert nicht auf', () => {
  const rules = [rule('nozzle-60', [{key: 'temperature', delta: 5, enabled: false}, {key: 'retract_length', mode: 'factor', delta: 1}, {key: 'first_layer_speed', delta: 5}])];
  const values = base(0.6);
  const first = withOffsets(values, {}, rules);
  const second = withOffsets(values, {}, rules);
  assert.deepEqual(first, second);
  assert.equal(first.temperature, 210);
  assert.equal(first.retract_length, 1);
  assert.equal(values.first_layer_speed, 20, 'Ausgangswerte bleiben unverändert');
  // Düsenwechsel hin und her: immer vom Ausgangswert aus
  for (const n of [0.4, 0.6, 0.4, 0.6]) assert.equal(withOffsets(base(n), {}, rules).first_layer_speed, n === 0.6 ? 25 : 20);
  assert.equal(effectiveRules({}, rules, base(0.6)).size, 1);
});

test('Regeln anderer Auto-Konfigurationen verhalten sich wie bisher', () => {
  const rules = [{cat: 'quality', option: 'layer-20', items: [{key: 'temperature', delta: 4}]}];
  assert.equal(withOffsets(base(0.4), {quality_id: 'layer-20'}, rules).temperature, 214);
  assert.equal(withOffsets(base(0.4), {quality_id: 'layer-10'}, rules).temperature, 210);
});

test('Konfigurationspaket: Düsen-Regeln mit Modus und Gültigkeitsbereich überstehen Export und Import unverändert und wirken danach gleich', async () => {
  const P = await import('../frontend/core/profiles.js');
  const rules = [rule('nozzle-60', [{id: 'r-1', key: 'temperature', mode: 'fixed', delta: '225', scope: {material: 'pla', layerMin: 0.3}, enabled: true}, {key: 'first_layer_speed', mode: 'factor', delta: 0.75}])];
  const bundle = P.configBundle({proc: {name: 'Test', values: {nozzle_diameter: 0.6}}, offsets: rules, app: 'test'});
  const wire = JSON.parse(JSON.stringify(bundle)); // Datei: schreiben und lesen
  assert.deepEqual(wire.auto_offsets, rules);
  const values = base(0.6, {layer_height: 0.4});
  assert.deepEqual(withOffsets(values, {material_id: 'pla'}, wire.auto_offsets), withOffsets(values, {material_id: 'pla'}, rules));
  assert.equal(withOffsets(values, {material_id: 'pla'}, wire.auto_offsets).temperature, 225);
  assert.equal(withOffsets(values, {material_id: 'pla'}, wire.auto_offsets).first_layer_speed, 15);
});
