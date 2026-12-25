import test from 'node:test';
import assert from 'node:assert/strict';
import {partModels} from '../frontend/core/split-parts.js';

test('Teile bleiben an ihrer Stelle, auch gedreht; Bemalung und Gruppe entfallen', () => {
  const model = {id: 'm', name: 'Satz', path: 'a.stl', process: 'p', group: 'g', straightSupports: {automatic: []}, paint: {supports: {1: 'x'}}, position: [100, 100]};
  // Um 90° um Z gedreht: x -> y
  const placed = {rows: [[0, -1, 0], [1, 0, 0], [0, 0, 1]], offset: [100, 100, 0]};
  let n = 0;
  const made = partModels(model, placed, [{path: 'b.stl', anchor: [-10, 0, 0]}, {path: 'c.stl', anchor: [10, 5, 0]}], () => `n${++n}`);
  assert.deepEqual(made.map(m => m.position), [[100, 90], [95, 110]]);
  assert.deepEqual(made.map(m => [m.id, m.name, m.path, m.process]), [['n1', 'Satz – Teil 1', 'b.stl', 'p'], ['n2', 'Satz – Teil 2', 'c.stl', 'p']]);
  assert.equal(made[0].paint, undefined);
  assert.equal(made[0].group, undefined);
  assert.equal(made[0].straightSupports, undefined);
});
