import {test} from 'node:test';
import assert from 'node:assert/strict';
import {marked, pick, withGroups} from '../frontend/core/selection.js';
import {createFileWatch} from '../frontend/actions/file-watch.js';
import {createModelActions} from '../frontend/core/model-actions.js';

const ids = ['a', 'b', 'c', 'd'];

test('Strg und Umschalt markieren mehrere Einträge, ein Wechsel von außen hebt die Markierung auf', () => {
  const set = new Set();
  let main = pick(set, 'a', ids, 'c', {ctrl: true});
  assert.deepEqual(marked(set, main, ids), ['a', 'c']);
  main = pick(set, main, ids, 'c', {ctrl: true});
  assert.deepEqual([main, marked(set, main, ids)], ['a', ['a']]);
  main = pick(set, 'a', ids, 'c', {shift: true});
  assert.deepEqual(marked(set, main, ids), ['a', 'b', 'c']);
  assert.deepEqual(marked(set, 'd', ids), ['d']);
  main = pick(set, main, ids, 'b');
  assert.deepEqual(marked(set, main, ids), ['b']);
  assert.deepEqual(withGroups(['a'], [{id: 'a', group: 'g'}, {id: 'b'}, {id: 'c', group: 'g'}]), ['a', 'c']);
});

test('Gruppe wird gemeinsam verschoben, kopiert und entfernt, alles rückgängig machbar', () => {
  const state = {models: [{id: 'a', path: 'p', plate: 'x', position: [10, 10]}, {id: 'b', path: 'p', plate: 'x', position: [40, 10]}], ui: {active_plate: 'x', selected_model_id: 'a'}};
  const mesh = {vertices: new Float32Array([-1, -1, 0, 1, 1, 2])};
  let n = 0;
  const models = createModelActions({state: () => state, selected: () => state.models[0], mesh: () => mesh, meshes: () => new Map([['p', mesh]]), bed: () => ({minX: 0, maxX: 200, minY: 0, maxY: 200, height: 200}), id: kind => kind + ++n, notify: () => {}});
  assert.equal(models.group(['a']), false);
  assert.ok(models.group(['a', 'b']));
  models.moveTo('a', [20, 30]);
  assert.deepEqual(state.models.map(m => m.position), [[20, 30], [50, 30]]);
  assert.ok(models.arrangeAll());
  assert.equal(state.models[1].position[0] - state.models[0].position[0], 30);
  const made = models.insert(state.models.slice());
  assert.equal(made.length, 2);
  const [, , c, d] = state.models;
  assert.ok(c.group === d.group && c.group !== state.models[0].group);
  assert.ok(models.removeMany(made));
  assert.equal(state.models.length, 2);
  assert.ok(models.undo());
  assert.equal(state.models.length, 4);
});

test('geänderte Datei: erst nach Ruhe fragen, Ablehnung nicht wiederholen, vor dem Slicen erneut', async () => {
  let stamp = '1', answer = false;
  const asked = [], reloaded = [];
  const watch = createFileWatch({stamps: async paths => paths.map(() => stamp), confirm: async text => (asked.push(text), answer), reload: async path => (reloaded.push(path), true), busy: () => false});
  watch.remember('C:/m/teil.stl', '1');
  const check = () => watch.check(['C:/m/teil.stl']);
  await check();
  stamp = null; await check(); // wird gerade ersetzt
  stamp = '2'; await check();
  assert.equal(asked.length, 0);
  await check();
  assert.equal(asked.length, 1);
  assert.match(asked[0], /teil\.stl/);
  await check(); await check();
  assert.equal(asked.length, 1);
  assert.equal(await watch.ensureCurrent(['C:/m/teil.stl']), false);
  answer = true;
  assert.equal(await watch.ensureCurrent(['C:/m/teil.stl']), true);
  assert.deepEqual(reloaded, ['C:/m/teil.stl']);
  stamp = '3'; await check(); await check();
  assert.equal(reloaded.length, 2);
});
