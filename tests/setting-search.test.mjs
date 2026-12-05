import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {searchSettings} from '../frontend/ui/process-dialog.js';
import {applyEngineTexts, OWN_TIPS} from '../frontend/core/option-labels.js';
import {PLACE} from '../frontend/core/settings-layout.js';

const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/engine-catalog.json', import.meta.url)));
const byKey = new Map(catalog.map(c => [c.key, c]));
const keys = query => searchSettings(query, byKey).map(h => h.key);

test('gebräuchliche Begriffe und Schreibweisen führen zur Einstellung', () => {
  for (const [query, expected] of [['Rückzug', /retract/], ['rueckzug', /retract/], ['Stringing', /retract/], ['Fäden', /retract/], ['Haftung', /brim|raft/],
    ['Heizbett', /bed_temperature/], ['Linear Advance', /pressure_advance/], ['Glätten', /ironing/], ['Toleranz', /compensation/], ['Schichthoehe', /layer_height/]]) {
    assert.ok(keys(query).some(k => expected.test(k)), query + ': ' + keys(query).slice(0, 5));
  }
  assert.deepEqual(keys('xyzzy'), []);
  assert.deepEqual(keys('   '), []);
});

test('Wortanfang steht vor Treffern mitten im Wort', () => {
  const first = searchSettings('Ruck', byKey)[0];
  assert.doesNotMatch(first.label.toLowerCase(), /druck/);
});

test('eigene Hilfetexte füllen nur Lücken', () => {
  for (const key of Object.keys(OWN_TIPS)) assert.ok(PLACE.has(key), key);
  const list = applyEngineTexts([{key: 'machine_max_jerk_x'}, {key: 'bed_shape', tipHash: 'h'}], {h: 'Engine-Text'}, 'de');
  assert.match(list[0].tip, /Jerk/);
  assert.equal(list[1].tip, 'Engine-Text');
  assert.ok(!applyEngineTexts([{key: 'machine_max_jerk_x'}], {}, 'en')[0].tip);
});
