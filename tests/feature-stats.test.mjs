import test from 'node:test';
import assert from 'node:assert/strict';
import {featureStats, parseDuration, shortDuration} from '../frontend/core/feature-stats.js';

test('Engine-Zeitangaben werden gelesen', () => {
  assert.equal(parseDuration('1h 49m 26s'), 6566);
  assert.equal(parseDuration('2d 0h 1m 0s'), 172860);
  assert.equal(parseDuration('--'), null);
  assert.equal(shortDuration(40), '40 s');
  assert.equal(shortDuration(725), '12 min');
  assert.equal(shortDuration(3900), '1 h 05 min');
});

test('Zeit und Material je Bahntyp aus Länge, Geschwindigkeit und Fluss', () => {
  // Wand: 10 mm mit 10 mm/s, Fluss 2 mm³/s → 1 s, 2 mm³; Füllung: 30 mm mit 100 mm/s, Fluss 10 mm³/s → 0,3 s, 3 mm³.
  const data = {
    from: new Float32Array([0, 0, 0, 0, 0, 0, 10, 0, 0]),
    to: new Float32Array([10, 0, 0, 0, 30, 0, 10, 0, 0]),
    speed: new Float32Array([10, 100, 50]), flow: new Float32Array([2, 10, 5]), role: new Uint32Array([0, 1, 1]),
  };
  const rows = featureStats({data, roles: ['External perimeter', 'Internal infill']});
  assert.equal(rows.length, 2, 'Weg der Länge 0 zählt nicht');
  const [wall, infill] = rows;
  assert.equal(wall.role, 'External perimeter');
  assert.ok(Math.abs(wall.seconds - 1) < 1e-6 && Math.abs(infill.seconds - 0.3) < 1e-6);
  assert.ok(Math.abs(wall.volume - 2) < 1e-6 && Math.abs(infill.volume - 3) < 1e-6);
  assert.ok(Math.abs(wall.timeShare - 1 / 1.3) < 1e-9 && Math.abs(infill.materialShare - 0.6) < 1e-9);
  assert.equal(featureStats({data, roles: []}), featureStats({data, roles: []}), 'Ergebnis je Vorschau zwischengespeichert');
  assert.deepEqual(featureStats(null), []);
});
