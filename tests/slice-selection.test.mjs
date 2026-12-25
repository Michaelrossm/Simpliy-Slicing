import test from 'node:test';
import assert from 'node:assert/strict';
import {candidatesOf, defaultChoice, usedIds, multiProcess, applyChoice} from '../frontend/core/slice-selection.js';
import {createSliceSelectActions} from '../frontend/actions/slice-select.js';

const processes = () => [
  {id: 'p1', name: 'Process 1', printer_id: 'a', values: {layer_height: 0.2}},
  {id: 'p2', name: 'Process 2', printer_id: 'a', values: {layer_height: 0.1}},
  {id: 'p3', name: 'Anderer Drucker', printer_id: 'b', values: {}},
  {id: 'p4', name: 'Process 4', printer_id: 'a', values: {}},
];
const models = () => [{id: 'm1', process: 'p1'}, {id: 'm2', process: 'p2', zone_processes: ['p4']}, {id: 'm3'}];

test('Auswahl nur bei mehreren Prozessen desselben Druckers; Vorbelegung = verwendete Prozesse, sonst letzte Wahl', () => {
  const procs = processes();
  const cands = candidatesOf(procs, 'a');
  assert.deepEqual(cands.map(c => c.id), ['p1', 'p2', 'p4']);
  assert.deepEqual(candidatesOf(procs, 'b').map(c => c.id), ['p3']);
  assert.deepEqual(usedIds(models(), procs, 'p1'), ['p1', 'p2', 'p4']);
  const standard = defaultChoice(cands, models(), procs, 'p1', undefined);
  assert.deepEqual(standard, {ids: ['p1', 'p2', 'p4'], mode: 'continuous', clearance: ''});
  const saved = defaultChoice(cands, models(), procs, 'p1', {ids: ['p2', 'weg'], mode: 'sequential', clearance: 25});
  assert.deepEqual(saved, {ids: ['p2'], mode: 'sequential', clearance: 25});
});

test('Druckmodus nur bei mehr als einem verwendeten gewählten Prozess', () => {
  const procs = processes();
  assert.equal(multiProcess(models(), procs, 'p1', ['p1', 'p2']), true);
  assert.equal(multiProcess(models(), procs, 'p1', ['p1']), false);
  assert.equal(multiProcess([{id: 'x'}], procs, 'p1', ['p1', 'p2']), false, 'p2 wird von keinem Bauteil verwendet');
});

test('Nicht gewählter Prozess: Bauteile und Zonenprozess fallen für den Auftrag weg, danach alles zurück', () => {
  const procs = processes(), list = models(), all = [...list];
  const snapshot = JSON.stringify(list);
  const applied = applyChoice({models: list, processes: procs, activeId: 'p1', choice: {ids: ['p1'], mode: 'continuous', clearance: 10}});
  assert.equal(applied.excluded, 1);
  assert.equal(list[0].enabled, undefined);
  assert.equal(list[1].enabled, false);
  assert.equal(list[1].zone_processes, undefined);
  assert.equal(list[2].enabled, undefined, 'Bauteil ohne Prozess nutzt den aktiven Prozess p1');
  applied.restore();
  assert.equal(JSON.stringify(list), snapshot);
});

test('Ohne verbleibendes Bauteil: Fehlermeldung und nichts verändert', () => {
  const procs = processes(), list = [{id: 'm1', process: 'p1'}];
  const result = applyChoice({models: list, processes: procs, activeId: 'p1', choice: {ids: ['p2'], mode: 'continuous', clearance: 10}});
  assert.match(result.error, /kein Bauteil/);
  assert.equal(list[0].enabled, undefined);
});

test('Sequentiell: complete_objects und Räumungshöhe im Hauptprozess, danach zurückgesetzt; kontinuierlich ändert keine Werte', () => {
  const procs = processes(), list = models();
  const valuesBefore = JSON.stringify(procs[0].values);
  const applied = applyChoice({models: list, processes: procs, activeId: 'p1', choice: {ids: ['p2', 'p1', 'p4'], mode: 'sequential', clearance: 30}});
  assert.equal(applied.main.id, 'p1');
  assert.deepEqual(procs[0].values, {layer_height: 0.2, complete_objects: true, extruder_clearance_height: 30});
  applied.restore();
  assert.equal(JSON.stringify(procs[0].values), valuesBefore);
  const cont = applyChoice({models: list, processes: procs, activeId: 'p1', choice: {ids: ['p1', 'p2', 'p4'], mode: 'continuous', clearance: 30}});
  assert.equal(procs[0].values.complete_objects, undefined);
  cont.restore();
  // nur ein Prozess in Gebrauch: kein sequentieller Modus
  const single = applyChoice({models: list, processes: procs, activeId: 'p1', choice: {ids: ['p1'], mode: 'sequential', clearance: 30}});
  assert.equal(procs[0].values.complete_objects, undefined);
  single.restore();
});

test('Fenster: Alles/Nichts auswählen, OK liefert Auswahl, Abbrechen null, Druckmodus nur bei Mehrfachprozessen', async () => {
  const env = {render() {}, openModal() {}, closeModal() {}, notify() {}};
  const ui = createSliceSelectActions(env);
  const procs = processes(), list = models();
  const cands = candidatesOf(procs, 'a');
  const open = () => ui.ask({cands, choice: {ids: ['p1', 'p2'], mode: 'continuous', clearance: 10}, models: list, processes: procs, activeId: 'p1'});
  let pending = open();
  let html = ui.renderDialog();
  assert.match(html, /Prozesse zur Vorbereitung auswählen/);
  assert.match(html, /Process 1/);
  assert.doesNotMatch(html, /data-slice-mode="continuous" checked[^>]*disabled/);
  ui.actions['slice-select-none']();
  assert.match(ui.renderDialog(), /Bitte mindestens einen Prozess wählen/);
  ui.actions['slice-select-all']();
  ui.change({dataset: {sliceMode: 'sequential'}});
  ui.change({dataset: {sliceClearance: ''}, value: '12,5'});
  ui.actions['slice-select-ok']();
  assert.deepEqual(await pending, {ids: ['p1', 'p2', 'p4'], mode: 'sequential', clearance: 12.5});
  pending = open();
  ui.change({dataset: {sliceProcess: 'p2'}, checked: false});
  ui.change({dataset: {sliceProcess: 'p4'}, checked: false});
  assert.match(ui.renderDialog(), /data-slice-mode="continuous"[^>]*disabled/, 'nur ein Prozess in Gebrauch: kein Druckmodus');
  ui.actions['slice-select-cancel']();
  assert.equal(await pending, null);
});

test('Räumungswerte kommen vom Drucker, nichts wird geraten; Zonen und Ausschlüsse werden gemeldet', async () => {
  const {headOf} = await import('../frontend/core/slice-selection.js');
  assert.deepEqual(headOf({extruder_clearance_height: 33, extruder_clearance_radius: '45'}), {height: 33, radius: 45});
  assert.deepEqual(headOf({}), {height: null, radius: null});
  const procs = processes(), cands = candidatesOf(procs, 'a');
  assert.equal(defaultChoice(cands, models(), procs, 'p1', undefined, {height: 33}).clearance, 33);
  assert.equal(defaultChoice(cands, models(), procs, 'p1', {clearance: 12}, {height: 33}).clearance, 12);
  const list = [{id: 'm1', name: 'A', process: 'p1', zone_processes: ['p4', 'p2']}, {id: 'm2', name: 'B', process: 'p2'}];
  const applied = applyChoice({models: list, processes: procs, activeId: 'p1', choice: {ids: ['p1', 'p4'], mode: 'continuous', clearance: 10}});
  assert.deepEqual(applied.excludedNames, ['B']);
  assert.deepEqual(applied.droppedZones, ['A']);
  assert.deepEqual(list[0].zone_processes, ['p4']);
  applied.restore();
  assert.deepEqual(list[0].zone_processes, ['p4', 'p2']);
  assert.equal(list[1].enabled, undefined);
});

test('Sequentiell: auch mit Zonen-Prozessen (Werte gelten in Haupt- und Zonenprozess), nicht mit nur einem Bauteil', () => {
  const procs = processes();
  procs[3].zone = {from: 5, fromOn: true, to: 0, toOn: false};
  const one = [{id: 'm1', name: 'A', process: 'p1', zone_processes: ['p4']}];
  assert.equal(multiProcess(one, procs, 'p1', ['p1', 'p4']), false, 'ein Bauteil: kein Druckmodus');
  const two = [{id: 'm1', name: 'A', process: 'p1', zone_processes: ['p4']}, {id: 'm2', name: 'B', process: 'p2'}];
  const seq = {ids: ['p1', 'p2', 'p4'], mode: 'sequential', clearance: 20};
  const r = applyChoice({models: two, processes: procs, activeId: 'p1', choice: seq});
  assert.ok(!r.error, 'native Zonen sind mit sequentiellem Druck möglich');
  assert.equal(r.main.values.complete_objects, true);
  assert.equal(procs[3].values.complete_objects, true, 'auch der Zonenprozess trägt den Plattenwert, sonst gäbe es einen nicht abbildbaren Unterschied');
  assert.equal(procs[3].values.extruder_clearance_height, 20);
  assert.deepEqual(two[0].zone_processes, ['p4']);
  r.restore();
  assert.equal(procs[3].values.complete_objects, undefined, 'nach dem Slicen wieder unverändert');
  assert.equal(procs[3].values.extruder_clearance_height, undefined);
  const ok = applyChoice({models: two, processes: procs, activeId: 'p1', choice: {...seq, ids: ['p1', 'p2']}});
  assert.ok(!ok.error);
  assert.equal(ok.main.values.complete_objects, true);
  ok.restore();
});

test('Gemerkte Wahl ohne passendes Bauteil wird verworfen', () => {
  const procs = processes();
  const list = [{id: 'm1', name: 'A', process: 'p1'}];
  const choice = defaultChoice(candidatesOf(procs, 'a'), list, procs, 'p1', {ids: ['p2']});
  assert.deepEqual(choice.ids, ['p1']);
});
