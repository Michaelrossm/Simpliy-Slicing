import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {convert, extruderList} from '../frontend/core/engine-config.js';
import {percentOnce, iniValue, yamlValue} from '../tools/build-printer-catalog.mjs';

const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/engine-catalog.json', import.meta.url), 'utf8'));
const byKey = new Map(catalog.map(c => [c.key, c]));
const printers = JSON.parse(fs.readFileSync(new URL('../frontend/printer-catalog.json', import.meta.url), 'utf8'));

test('Liste je Extruder in einem Einzelwert-Parameter wird erkannt und verständlich gemeldet (nichts wird still umgeschrieben)', () => {
  const spec = byKey.get('retract_before_wipe');
  assert.deepEqual(extruderList('0%,0%'), ['0', '0']);
  assert.equal(extruderList('0,5'), null, 'Dezimalkomma ist keine Liste');
  assert.throws(() => convert('0%,0%', spec), /Liste je Extruder .* alle Werte sind gleich, bitte nur „0%“ eintragen/);
  assert.throws(() => convert('0%,10%', spec), /Liste je Extruder .* nur einen Wert/);
  assert.throws(() => convert('abc', spec), /keine Zahl/);
  assert.deepEqual(convert('10%', spec), {value: 10, is_percent: true});
});

test('Katalog-Builder: Prozent-Listen mit gleichen Werten werden zum Einzelwert, unterschiedliche bleiben sichtbar', () => {
  assert.equal(percentOnce('0%,0%'), '0%');
  assert.equal(percentOnce('70%; 70%'), '70%');
  assert.equal(percentOnce('0%,10%'), '0%,10%');
  assert.equal(iniValue('0%,0%', {type: 'Percentage'}), '0%');
  assert.equal(yamlValue(['0%', '0%'], {type: 'FloatOrPercentage'}), '0%');
  assert.equal(yamlValue('15%', {type: 'Percentage'}), '15%');
});

test('Der mitgelieferte Druckerkatalog enthält keine Listen mehr in Prozent-Parametern', () => {
  const bad = [];
  for (const e of printers) for (const [where, obj] of [['process', e.process], ['params', e.params], ...Object.entries(e.nozzleVariants || {}).map(([n, v]) => ['variant ' + n, v.process])]) {
    for (const [k, v] of Object.entries(obj || {})) {
      const spec = byKey.get(k);
      if (spec && ['Percentage', 'FloatOrPercentage'].includes(spec.type) && typeof v === 'string' && /[;,]/.test(v)) bad.push([e.id, where, k, v]);
    }
  }
  assert.deepEqual(bad, []);
});
