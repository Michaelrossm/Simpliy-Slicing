import test from 'node:test';
import assert from 'node:assert/strict';
import {printerConflict, printerConflicts, modelProcessIds} from '../frontend/core/process-printer-rule.js';
import {createAssignmentActions} from '../frontend/actions/model-assignment.js';
import {createFieldChangeActions} from '../frontend/actions/field-changes.js';

const printers = [{id: 'a', name: 'Drucker A'}, {id: 'b', name: 'Drucker B'}];
const zone = (id, printer, name = id) => ({id, name, printer_id: printer, zone: {fromOn: true, from: 5, toOn: true, to: 10}, values: {}});
const processes = [{id: 'p1', name: 'Haupt A', printer_id: 'a', values: {}}, {id: 'p2', name: 'Haupt B', printer_id: 'b', values: {}}, zone('z1', 'a', 'Zone A'), zone('z2', 'b', 'Zone B')];
const printerOf = p => printers.find(x => x.id === p.printer_id);

test('Regel: gleicher Drucker erlaubt, verschiedene Drucker beim selben Bauteil melden einen Fehler', () => {
  const model = {id: 'm', name: 'Gehäuse'};
  assert.equal(printerConflict(model, ['p1', 'z1'], processes, printerOf), '');
  const text = printerConflict(model, ['p1', 'z2'], processes, printerOf);
  assert.match(text, /Gehäuse/);
  assert.match(text, /Drucker A/);
  assert.match(text, /Drucker B/);
});

test('Regel: verschiedene Prozesse mit verschiedenen Druckern auf verschiedenen Bauteilen sind erlaubt', () => {
  const models = [{id: 'm1', name: 'Eins', process: 'p1'}, {id: 'm2', name: 'Zwei', process: 'p2'}];
  assert.deepEqual(printerConflicts(models, processes, printerOf), []);
  assert.equal(printerConflicts([{id: 'm3', name: 'Drei', process: 'p1', zone_processes: ['z2']}], processes, printerOf).length, 1);
  assert.deepEqual(modelProcessIds({process: '', zone_processes: ['z1']}, 'fallback'), ['fallback', 'z1']);
});

function world() {
  const state = {processes, printers, models: [{id: 'm1', name: 'Eins', process: 'p1'}, {id: 'm2', name: 'Zwei', process: 'p2'}], filaments: []};
  const calls = {notes: [], renders: 0, closed: 0, updates: 0};
  const env = {
    get state() { return state; }, printerOf, visibleProcesses: list => list, activeProcess: () => processes[0],
    notify: (m, err) => calls.notes.push({m, err}), render: () => { calls.renders++; }, update: () => { calls.updates++; },
    openModal() {}, closeModal: () => { calls.closed++; }, shell: (...a) => a.join('|'),
  };
  return {state, env, calls};
}

test('Zuordnungsdialog: Zonenprozess eines anderen Druckers wird abgelehnt, gleicher Drucker angenommen', () => {
  const {env, state, calls} = world();
  const assign = createAssignmentActions(env);
  assign.actions['process-models']({proc: processes[0]});
  assert.equal(assign.change({dataset: {zoneAssign: 'm1|z2'}, checked: true}), true);
  assert.equal(calls.notes.length, 1);
  assert.equal(calls.notes[0].err, true);
  assert.equal(assign.change({dataset: {zoneAssign: 'm1|z1'}, checked: true}), true);
  assert.equal(calls.notes.length, 1, 'gleicher Drucker: keine Meldung');
  assign.actions['apply-process-models']();
  assert.deepEqual(state.models[0].zone_processes, ['z1']);
  assert.equal(calls.closed, 1);
});

test('Zuordnungsdialog: Hauptprozess mit anderem Drucker als die gewählte Zone wird abgelehnt', () => {
  const {env, state, calls} = world();
  state.models[0].zone_processes = ['z1'];
  const assign = createAssignmentActions(env);
  assign.actions['process-models']({proc: processes[0]});
  assign.change({dataset: {processModel: 'm1'}, value: 'p2'});
  assert.equal(calls.notes.length, 1);
  assert.match(calls.notes[0].m, /Eins/);
  assign.actions['apply-process-models']();
  assert.equal(state.models[0].process, 'p1', 'unverändert');
  // Anderes Bauteil darf einen Prozess mit anderem Drucker bekommen
  assign.change({dataset: {processModel: 'm2'}, value: 'p1'});
  assert.equal(calls.notes.length, 1);
});

test('Prozess: Drucker wechseln wird zurückgenommen, wenn das Bauteil dadurch Prozesse zweier Drucker hätte', async () => {
  const {env, state, calls} = world();
  state.models[0].zone_processes = ['z1'];
  const field = createFieldChangeActions({...env, printerOf, activeProcess: () => processes[0], notify: env.notify, render: env.render, state,
    prusaPrinters: [], autoList: () => [], applyAuto: () => [], catalogByKey: new Map()});
  const proc = state.processes.find(p => p.id === 'z1');
  await field.actions['proc-printer']({el: {value: 'b'}, proc, bundle: null});
  assert.equal(proc.printer_id, 'a');
  assert.equal(calls.notes.length, 1);
});

test('Prozess: Drucker wechseln ist frei, solange das Bauteil keine Prozesse anderer Drucker hat', async () => {
  const {env, state, calls} = world();
  const field = createFieldChangeActions({...env, printerOf, activeProcess: () => processes[0], notify: env.notify, render: env.render, state,
    prusaPrinters: [], autoList: () => [], applyAuto: () => [], catalogByKey: new Map()});
  const proc = state.processes.find(p => p.id === 'p2'); // gehört nur zu Bauteil „Zwei“
  await field.actions['proc-printer']({el: {value: 'a'}, proc, bundle: null});
  assert.equal(proc.printer_id, 'a');
  assert.ok(calls.notes.every(n => !n.err));
  proc.printer_id = 'b';
});
