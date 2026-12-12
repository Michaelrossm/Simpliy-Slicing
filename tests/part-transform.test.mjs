import {test} from 'node:test';
import assert from 'node:assert/strict';
import {placement, volumeMesh} from '../frontend/core/geometry.js';
import {eulerOf, rotationMatrix} from '../frontend/core/part-transform.js';
import {createModelActions} from '../frontend/core/model-actions.js';

// Quader 20 × 10 × 30, Ursprung wie bei geladenen Netzen: XY-Mitte, Unterkante
const vertices = [];
for (const z of [0, 30]) for (const y of [-5, 5]) for (const x of [-10, 10]) vertices.push(x, y, z);
const mesh = {vertices: Float32Array.from(vertices), indices: Uint32Array.from([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6])};
const bed = {minX: 0, maxX: 200, minY: 0, maxY: 200, height: 200};

function setup(models, marked = []) {
  const state = {models, ui: {active_plate: 'x', selected_model_id: models[0].id}};
  let n = 0;
  const actions = createModelActions({state: () => state, selected: () => state.models.find(m => m.id === state.ui.selected_model_id), mesh: () => mesh, meshes: () => new Map([['p', mesh]]), bed: () => bed, id: kind => kind + ++n, notify: () => {}, marked: () => marked});
  return {state, actions, box: i => placement(state.models[i], mesh, bed)};
}
const part = (id, x, extra = {}) => ({id, path: 'p', plate: 'x', position: [x, 100], ...extra});
const centre = b => [0, 1].map(a => (b.min[a] + b.max[a]) / 2);
const near = (a, b, what) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-3, `${what}: ${a} statt ${b}`));

test('Drehen um Y verschiebt das Teil nicht und lässt es auf dem Bett', () => {
  const {actions, box, state} = setup([part('a', 50)]);
  actions.transform('rotation', 1, '90');
  assert.deepEqual(state.models[0].rotation, [0, 90, 0]);
  near(centre(box(0)), [50, 100], 'Mitte');
  near([box(0).min[2], ...box(0).size], [0, 30, 10, 20], 'Lage');
  actions.turn(0, 90);
  actions.transform('rotation', 2, '37');
  near(centre(box(0)), [50, 100], 'Mitte nach weiteren Drehungen');
  near([box(0).min[2]], [0], 'Unterkante');
  actions.resetRotation();
  near([...centre(box(0)), ...box(0).size], [50, 100, 20, 10, 30], 'zurück');
});

test('lose markierte Teile: gleiche Änderung, jedes an seinem Platz', () => {
  const {actions, box, state} = setup([part('a', 50), part('b', 120, {rotation: [0, 0, 90]}), part('c', 170)], ['a', 'b']);
  actions.transform('scale', 0, '200', true);
  assert.deepEqual(state.models.map(m => m.scale?.[0]), [200, 200, undefined]);
  near(centre(box(0)), [50, 100], 'a'); near(centre(box(1)), [120, 100], 'b');
  actions.transform('rotation', 0, '90');
  near(centre(box(1)), [120, 100], 'b bleibt'); near([box(1).min[2]], [0], 'b auf dem Bett');
  assert.equal(state.models[2].rotation, undefined);
  actions.resetScale();
  assert.deepEqual(state.models.map(m => m.scale), [undefined, undefined, undefined]);
});

test('Gruppe verhält sich wie ein Teil: Abstände skalieren und drehen mit', () => {
  const {actions, box} = setup([part('a', 60, {group: 'g'}), part('b', 100, {group: 'g'})]);
  actions.transform('scale', 0, '50', true);
  near([...centre(box(0)), ...centre(box(1))], [70, 100, 90, 100], 'halbiert');
  actions.turn(2, 90);
  near([...centre(box(0)), ...centre(box(1))], [80, 90, 80, 110], 'gedreht');
  actions.turn(1, 90);
  near([box(0).min[2], box(1).min[2]], [20, 0], 'eine Einheit: nur das untere Teil liegt auf');
  actions.mirror(1);
  near([box(0).min[2], box(1).min[2]], [20, 0], 'gespiegelt');
});

test('Verschieben über Felder nimmt die Markierung mit', () => {
  const {actions, box} = setup([part('a', 50), part('b', 120)], ['a', 'b']);
  actions.transform('position', 0, '60');
  actions.transform('position', 2, '4');
  near([...centre(box(0)), ...centre(box(1)), box(1).min[2]], [60, 100, 130, 100, 4], 'verschoben');
});

test('Eulerwinkel und Drehmatrix passen zusammen', () => {
  for (const angles of [[10, 20, 30], [-170, 45, 120], [30, 90, 40], [0, -90, 15]]) near(rotationMatrix(eulerOf(rotationMatrix(angles))).flat(), rotationMatrix(angles).flat(), String(angles));
});

test('Modelltyp ändern: Netz bleibt an seiner Stelle, Rückweg stellt das Modell wieder her', () => {
  const {actions, box, state} = setup([part('ziel', 80, {rotation: [0, 0, 30], scale: [-100, 150, 100]}), part('mod', 90, {rotation: [90, 0, 0], name: 'Mod'})]);
  const source = box(1);
  assert.ok(actions.changeType('mod', 'ziel', 'ParameterModifier'));
  assert.equal(state.models.length, 1);
  const volume = state.models[0].volumes[0];
  const target = box(0);
  const world = volumeMesh(volume).vertices.map(v => target.rows.map((row, a) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2] + target.offset[a]));
  for (const a of [0, 1, 2]) near([Math.min(...world.map(v => v[a])), Math.max(...world.map(v => v[a]))], [source.min[a], source.max[a]], 'Hülle ' + a);
  const back = actions.restoreType('ziel', 0);
  assert.equal(back.id, 'mod');
  assert.equal(state.models[0].volumes.length, 0);
  near(box(1).offset, source.offset, 'zurück');
});
