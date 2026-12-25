import test from 'node:test';
import assert from 'node:assert/strict';
import {adaptiveRanges, layerLimits} from '../frontend/core/adaptive-layers.js';

const placed = {rows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], offset: [0, 0, 0]};
const limits = {layer: 0.2, min: 0.08, max: 0.28, cusp: 0.1};

test('senkrechte Wand: höchste Schichthöhe', () => {
  const mesh = {vertices: [0, 0, 0, 10, 0, 0, 10, 0, 10], indices: [0, 1, 2]};
  assert.deepEqual(adaptiveRanges(mesh, placed, limits), [{from: 0, to: 10, height: 0.28}]);
});

test('unten senkrecht, oben flach geneigt: oben feiner; ebener Deckel zählt nicht', () => {
  const mesh = {
    vertices: [0, 0, 0, 10, 0, 0, 10, 0, 5, /* Schräge */ 0, 0, 5, 10, 0, 5, 0, 20, 10, /* Deckel */ 0, 0, 10, 10, 0, 10, 0, 10, 10],
    indices: [0, 1, 2, 3, 4, 5, 6, 7, 8],
  };
  const ranges = adaptiveRanges(mesh, placed, limits);
  assert.equal(ranges[0].height, 0.28);
  assert.ok(ranges.at(-1).height < 0.14);
  assert.equal(ranges.at(-1).to, 10);
});

test('Grenzen: aus den Werten, sonst aus der Düse', () => {
  assert.deepEqual(layerLimits({nozzle_diameter: [0.6], layer_height: 0.3, min_layer_height: [0], max_layer_height: '0'}), {layer: 0.3, min: 0.12, max: 0.42});
  assert.deepEqual(layerLimits({min_layer_height: '0.1', max_layer_height: '0.25'}), {layer: 0.2, min: 0.1, max: 0.25});
});
