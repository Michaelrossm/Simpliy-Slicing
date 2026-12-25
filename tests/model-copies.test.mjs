import test from 'node:test';
import assert from 'node:assert/strict';
import {createModelActions} from '../frontend/core/model-actions.js';

const cube = (size = 20) => {
  const v = [];
  for (const x of [0, size]) for (const y of [0, size]) for (const z of [0, size]) v.push(x, y, z);
  return {vertices: v, indices: [0, 1, 2]};
};
function setup(bedSize) {
  const state = {models: [{id: 'a', plate: 'p1', name: 'A', path: 'c', position: [bedSize / 2, bedSize / 2], scale: [100, 100, 100], rotation: [0, 0, 0]}], ui: {active_plate: 'p1', selected_model_id: 'a'}};
  let n = 0;
  const actions = createModelActions({state: () => state, selected: () => state.models[0], mesh: () => cube(), meshes: () => new Map([['c', cube()]]),
    bed: () => ({minX: 0, maxX: bedSize, minY: 0, maxY: bedSize, height: 200}), id: p => `${p}${++n}`, notify() {}, marked: () => ['a']});
  return {state, actions};
}

test('Kopien liegen auf freien Plätzen und überlappen nicht', () => {
  const {state, actions} = setup(200);
  const {made, missing} = actions.copies(['a'], 5);
  assert.equal(made.length, 5);
  assert.equal(missing, 0);
  const spots = state.models.map(m => m.position);
  for (let i = 0; i < spots.length; i++) for (let j = i + 1; j < spots.length; j++)
    assert.ok(Math.abs(spots[i][0] - spots[j][0]) >= 20 || Math.abs(spots[i][1] - spots[j][1]) >= 20, `${i} und ${j} überlappen`);
});

test('passt nicht mehr alles aufs Bett, werden nur die passenden angelegt', () => {
  const {state, actions} = setup(60);
  const {made, missing} = actions.copies(['a'], 50);
  assert.ok(missing > 0);
  assert.equal(made.length + missing, 50);
  assert.equal(state.models.length, made.length + 1);
});
