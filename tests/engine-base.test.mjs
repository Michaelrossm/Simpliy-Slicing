import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEngineBase} from '../frontend/actions/engine-base.js';

// Der Assistent wartet auf die Grunddaten, ohne ein laufendes Laden abzubrechen.
test('waitForBase wartet auf das laufende Laden und startet nichts Neues', async () => {
  let fertig;
  const env = {baseFlat: null, baseError: '', baseKey: 'a', state: {ui: {}}};
  env.baseLoading = new Promise(resolve => { fertig = () => { env.baseFlat = {x: 1}; resolve(); }; });
  const warten = createEngineBase(env).waitForBase();
  fertig();
  assert.equal(await warten, '');
  assert.equal(env.baseKey, 'a');
});

test('waitForBase folgt einem neueren Laden, das das erste ablöst', async () => {
  let erstes, zweites;
  const env = {baseFlat: null, baseError: '', baseKey: 'a', state: {ui: {}}};
  env.baseLoading = new Promise(resolve => { erstes = resolve; });
  const warten = createEngineBase(env).waitForBase();
  const neu = new Promise(resolve => { zweites = () => { env.baseFlat = {x: 2}; resolve(); }; });
  env.baseLoading = neu; env.baseKey = 'b';
  erstes();
  setTimeout(zweites, 5);
  await warten;
  assert.deepEqual(env.baseFlat, {x: 2});
  assert.equal(env.baseKey, 'b');
});
