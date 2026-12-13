import test from 'node:test';
import assert from 'node:assert/strict';
import {nozzleStepOf, setNozzleOffset} from '../frontend/core/nozzle-sets.js';

test('Düsen-Änderung als Zahl: gleiche Einheit ja, wechselnde Einheit nein', () => {
  assert.equal(nozzleStepOf({base: ['290'], target: ['285']}), -5);
  assert.equal(nozzleStepOf({base: '0,2', target: '0.28'}), 0.08);
  assert.equal(nozzleStepOf({base: '120%', target: '0.45'}), null);
  assert.equal(nozzleStepOf({base: 'abc', target: 'abd'}), null);
});

test('Feldwert = Düse + eigener Offset: gespeichert wird nur der eigene Anteil', () => {
  const printer = {};
  assert.ok(setNozzleOffset(printer, 0.6, 'temperature', '-3', -5));
  assert.equal(printer.nozzle_offsets['0.6'].temperature, 2);
  assert.ok(setNozzleOffset(printer, 0.6, 'temperature', '−5', -5));
  assert.equal(printer.nozzle_offsets, undefined);
  assert.equal(setNozzleOffset(printer, 0.6, 'temperature', 'abc', -5), false);
});
