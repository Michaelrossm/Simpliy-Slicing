import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {newSpecs} from '../frontend/core/engine-schema.js';
import {LAYOUT, PLACE, setEngineExtras} from '../frontend/core/settings-layout.js';

const item = (name, type = 'Bool', extra = {}) => ({name, type, value: false, min: null, max: null, overrides_in: [], ...extra});

test('engine-schema: nur unbekannte, darstellbare Einstellungen', () => {
  const schema = {print: {items: [item('fill_density', 'Percentage'), item('brand_new', 'Bool', {overrides_in: ['Object']}), item('new_script', 'String'), item('new_list', 'Array')]},
    printer: {items: [item('printer_technology', 'Enum')]}, sla_print: {items: [item('sla_thing')]}};
  const specs = newSpecs(schema, [{key: 'fill_density'}]);
  assert.deepEqual(specs.map(s => s.key), ['brand_new']);
  assert.equal(specs[0].perObject, true);
  assert.equal(specs[0].label, 'Brand new');
});

test('engine-schema: kaputtes oder fehlendes Schema ergibt nichts', () => {
  for (const schema of [null, {}, {print: 5}, {print: {items: [null, {name: 3}]}}]) assert.deepEqual(newSpecs(schema, []), []);
});

test('engine-schema: mitgelieferter Katalog kennt seine eigenen Schlüssel', () => {
  const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/engine-catalog.json', import.meta.url), 'utf8'));
  assert.deepEqual(newSpecs({print: catalog.filter(c => c.box === 'print').map(c => item(c.key))}, catalog), []);
});

test('engine-schema: Gruppe erscheint nur bei Bedarf und verschwindet wieder', () => {
  const groups = () => LAYOUT['Fortgeschritten'].pages[0].groups.map(g => g.title);
  const before = groups(), size = PLACE.size;
  setEngineExtras([{key: 'brand_new', label: 'Brand new'}]);
  assert.equal(groups().at(-1), 'Neu in deiner Engine');
  assert.equal(PLACE.get('brand_new').tab, 'Fortgeschritten');
  setEngineExtras([{key: 'other_new', label: 'Other new'}]);
  assert.equal(PLACE.has('brand_new'), false);
  setEngineExtras([]);
  assert.deepEqual(groups(), before);
  assert.equal(PLACE.size, size);
});
