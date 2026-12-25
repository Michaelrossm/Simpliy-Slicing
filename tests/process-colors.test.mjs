import test from 'node:test';
import assert from 'node:assert/strict';
import {processColour, modelColours, changesFor, assignProcess, PROCESS_COLOURS, processFor} from '../frontend/core/process-colors.js';

const processes = [{id: 'a', name: 'A', printer: 'x'}, {id: 'b', name: 'B', printer: 'x'}, {id: 'c', name: 'C', printer: 'y'}];
const printerOf = p => ({id: p.printer, name: p.printer});

test('Farbe folgt der Stelle in der Prozessliste, Bauteile ohne Prozess zeigen den aktiven', () => {
  assert.equal(processColour(processes, 'b'), PROCESS_COLOURS[1]);
  assert.equal(processColour(processes, 'weg'), null);
  assert.deepEqual(modelColours([{id: 'm'}, {id: 'n', process: 'b'}], processes, 'a'), {m: PROCESS_COLOURS[0], n: PROCESS_COLOURS[1]});
});

test('Zuweisen ändert nur betroffene Bauteile und entfernt den gleichen Zonen-Prozess', () => {
  const models = [{id: 'm', name: 'M', process: 'a', zone_processes: ['b']}, {id: 'n', name: 'N', process: 'b'}];
  const result = changesFor(models, ['m', 'n'], 'b', processes, printerOf);
  assert.deepEqual(result.changed.map(m => m.id), ['m']);
  assignProcess(result.changed, 'b');
  assert.deepEqual(models[0], {id: 'm', name: 'M', process: 'b'});
});

test('Prozess eines anderen Druckers neben Zonen-Prozessen wird abgelehnt', () => {
  const models = [{id: 'm', name: 'M', process: 'a', zone_processes: ['b']}];
  assert.match(changesFor(models, ['m'], 'c', processes, printerOf).error, /nur auf einem Drucker/);
  assert.equal(models[0].process, 'a');
});

test('eigener Prozess für ein Teil: unabhängige Kopie mit eindeutigem Namen', () => {
  const source = {id: 'p1', name: 'Standard', library_id: 'saved-1', values: {perimeters: 2}};
  const models = [{id: 'm1', name: 'Halter'}];
  const first = processFor(source, models, [source], 'p2');
  assert.equal(first.name, 'Standard – Halter');
  assert.equal(first.library_id, undefined);
  first.values.perimeters = 5;
  assert.equal(source.values.perimeters, 2);
  assert.equal(processFor(source, models, [source, first], 'p3').name, 'Standard – Halter (2)');
});
