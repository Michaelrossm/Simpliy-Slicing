import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {NOZZLE_KEYS, applyNozzleSet} from '../frontend/core/nozzle-sets.js';
import {convert} from '../frontend/core/engine-config.js';
import {prusaEntry} from '../frontend/core/bed-match.js';

const read = name => JSON.parse(fs.readFileSync(new URL('../frontend/' + name, import.meta.url)));
const defaults = read('nozzle-defaults.json'), catalog = read('printer-catalog.json');
const specs = new Map(read('engine-catalog.json').map(s => [s.key, s]));

// Jede Form, in der ein Prozesswert vorliegen kann: Zahl, Text, Prozenttext, Wert mit Kennzeichen, Liste.
const shapes = type => type === 'Bool' ? [true, false] : type === 'Int' ? [2, '2'] : type === 'Percentage' ? ['15%', {value: 15, is_percent: true}]
  : type === 'FloatOrPercentage' ? [0.4, '0.4', '120%', {value: 120, is_percent: true}, {value: 0.4, is_percent: false}] : type === 'Array' ? [[1, 1], [1]] : [20, '20'];

test('Düsenwerte behalten bei allen Katalogdruckern und Wertformen ihre Einheit', () => {
  const printers = [...catalog.filter((e, i) => /prusa|CR-3D/i.test(e.maker) || i % 6 === 0).map(e => [e, {manufacturer: e.maker, model: e.model, name: e.model, catalog_id: e.id}]), [null, {}]];
  let checked = 0;
  for (const [e, printer] of printers) for (const size of [0.25, 0.6, 0.8, 1.2]) for (let form = 0; form < 5; form++) {
    const values = {};
    for (const key of NOZZLE_KEYS) { const list = shapes(specs.get(key).type); values[key] = list[form % list.length]; }
    const entry = prusaEntry(printer, catalog) || e;
    const out = applyNozzleSet(values, {}, printer, defaults, entry, size, 0.4);
    const maker = defaults[entry?.id]?.sizes?.[String(size)] || {};
    for (const key of NOZZLE_KEYS) {
      const spec = specs.get(key);
      if (maker[key] === undefined || out[key] === values[key]) continue; // unveränderte Testwerte sind keine echten Werte
      const converted = [convert(out[key], spec)].flat()[0];
      checked++;
      if (spec.type === 'FloatOrPercentage') assert.equal(converted.is_percent, maker[key].endsWith('%'), `${e?.model} ${size} ${key}: ${maker[key]} wurde ${JSON.stringify(converted)}`);
      if (spec.type === 'FloatOrPercentage' || spec.type === 'Percentage') assert.equal(converted.value, parseFloat(maker[key]), key);
      else if (spec.type === 'Float') assert.equal(converted, parseFloat(maker[key]), key);
    }
  }
  assert.ok(checked > 9000, String(checked));
});
