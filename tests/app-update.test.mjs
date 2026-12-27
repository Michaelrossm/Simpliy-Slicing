import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAppUpdateActions, showsPreviews, updateChannel} from '../frontend/actions/app-update.js';

test('Ohne eigene Wahl entscheidet die installierte Version', () => {
  assert.equal(updateChannel({}), 'auto');
  assert.equal(showsPreviews({}, '0.3.1-beta.1'), true);
  assert.equal(showsPreviews({}, '1.0.0'), false);
});

test('Der Haken geht vor, die alte Kanalwahl gilt bis dahin weiter', () => {
  assert.equal(updateChannel({update_beta: true}), 'alpha');
  assert.equal(updateChannel({update_beta: false, update_channel: 'alpha'}), 'release');
  assert.equal(updateChannel({update_channel: 'beta'}), 'beta');
  assert.equal(showsPreviews({update_channel: 'release'}, '0.3.1-beta.1'), false);
  assert.equal(showsPreviews({update_beta: true}, '1.0.0'), true);
});

function setup({info, answer = false, modal = false, ui = {}}) {
  globalThis.window = {__TAURI__: {}};
  const log = {calls: [], notes: [], asked: 0};
  const env = {
    state: {ui}, notify: text => log.notes.push(text), update() {}, render() {}, setUpdateInfo() {}, resetUpdateInfo() {},
    modalOpen: () => modal, confirmRemove: async () => { log.asked++; return answer; },
    invoke: async (name, args) => { log.calls.push([name, args]); if (info instanceof Error) throw info; return name === 'check_app_update' ? info : 'C:/Downloads/x.exe'; },
  };
  return {env, log, check: createAppUpdateActions(env).check};
}
const found = {newer: true, latest: '9.0.0', current: '1.0.0', asset: {name: 'x.exe', url: 'u'}};

test('Neue Version: erst fragen, „Später“ fragt nicht erneut', async () => {
  const {env, log, check} = setup({info: found});
  await check();
  assert.equal(log.asked, 1);
  assert.equal(env.state.ui.update_declined, '9.0.0');
  assert.deepEqual(log.calls.map(c => c[0]), ['check_app_update']);
  await check();
  assert.equal(log.asked, 1);
  assert.match(log.notes.at(-1), /9\.0\.0/);
});

test('Zustimmung lädt herunter, ein offenes Fenster bekommt keinen Dialog', async () => {
  const yes = setup({info: found, answer: true});
  await yes.check();
  assert.deepEqual(yes.log.calls.map(c => c[0]), ['check_app_update', 'download_app_update']);
  const open = setup({info: found, modal: true});
  await open.check();
  assert.equal(open.log.asked, 0);
  assert.equal(open.log.notes.length, 1);
});

test('Ohne Netz und ohne neue Version bleibt alles still', async () => {
  for (const info of [new Error('kein Netz'), {newer: false}]) {
    const {log, check} = setup({info});
    await check();
    assert.equal(log.asked, 0);
    assert.equal(log.notes.length, 0);
  }
});
