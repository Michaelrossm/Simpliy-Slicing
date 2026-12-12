import test from 'node:test';
import assert from 'node:assert/strict';
import {createModelActions} from '../frontend/core/model-actions.js';

function setup(order, selected) {
  const state = {models: order.map(([id, plate]) => ({id, plate, name: id})), ui: {selected_model_id: selected, active_plate: 'p1'}};
  const notes = [];
  const env = {state: () => state, selected: () => state.models.find(m => m.id === state.ui.selected_model_id), notify: (...a) => notes.push(a), remember() {}, meshes: () => new Map(), bed: () => ({}), id: p => p, mesh: () => ({}), render() {}};
  const actions = createModelActions(env);
  return {state, notes, actions};
}

test('Druckreihenfolge: Bauteil nach vorn/hinten, nur innerhalb der eigenen Platte', () => {
  const {state, actions} = setup([['a', 'p1'], ['x', 'p2'], ['b', 'p1'], ['c', 'p1']], 'c');
  assert.equal(actions.moveInOrder(-1), true);
  assert.deepEqual(state.models.map(m => m.id), ['a', 'x', 'c', 'b'], 'c vor b, die andere Platte bleibt unberührt');
  assert.equal(actions.moveInOrder(-1), true);
  assert.deepEqual(state.models.filter(m => m.plate === 'p1').map(m => m.id), ['c', 'a', 'b']);
  assert.equal(actions.moveInOrder(-1), false, 'schon an erster Stelle');
  state.ui.selected_model_id = 'b';
  assert.equal(actions.moveInOrder(1), false, 'schon an letzter Stelle');
});

test('Druckreihenfolge: ohne Auswahl Hinweis statt Änderung', () => {
  const {state, notes, actions} = setup([['a', 'p1'], ['b', 'p1']], '');
  assert.equal(actions.moveInOrder(1), false);
  assert.equal(notes.length, 1);
  assert.deepEqual(state.models.map(m => m.id), ['a', 'b']);
});
