import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULTS, paJob, paValue} from '../frontend/core/flow-calibration.js';

const codes = {startCode: DEFAULTS.startCode, endCode: DEFAULTS.endCode};

test('PA-Test: steigende M572-Werte, am Ende zurückgesetzt, alles auf dem Bett', () => {
  const g = paJob({}, {}, codes).split('\n');
  const values = g.filter(l => l.startsWith('M572')).map(l => Number(l.split(' S')[1]));
  assert.equal(values.length, 26);
  assert.deepEqual([values[0], values[1], values[24], values[25]], [0, 0.005, 0.12, 0]);
  let e = 0, lines = 0;
  for (const l of g) {
    const x = /^G1 .*X([-\d.]+) Y([-\d.]+)/.exec(l);
    if (x) assert.ok(x[1] >= 0 && x[1] <= 250 && x[2] >= 0 && x[2] <= 210, l);
    const pos = / E([\d.]+)/.exec(l);
    if (pos) { assert.ok(Number(pos[1]) >= e - 0.2001, l); e = Number(pos[1]); lines++; }
  }
  assert.ok(lines > 500);
  assert.ok(g.includes('M221 S90') && g.includes('M221 S100'));
});

test('PA-Test: Grenzen und Auswertung', () => {
  assert.throws(() => paJob({}, {step: 0}, codes), /Schritt/);
  assert.throws(() => paJob({}, {to: 0.5}, codes), /passt nicht|Zu viele/);
  assert.throws(() => paJob({bedW: 100, bedD: 100}, {}, codes), /passt nicht/);
  assert.equal(Math.round(paValue({}, 5) * 1000), 20);
  assert.throws(() => paValue({}, 26), /Linie/);
});
