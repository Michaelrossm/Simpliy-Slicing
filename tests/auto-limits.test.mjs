import {test} from 'node:test';
import assert from 'node:assert/strict';
import {limitAuto, minAutoTemp} from '../frontend/core/auto-limits.js';
import {blocked} from '../frontend/core/nozzle-sets.js';

test('Offsets machen keinen Wert negativ, erlaubt negative Werte bleiben', () => {
  const out = limitAuto({retract_length: 0.8, perimeter_speed: [40, 40], z_offset: 0, fill_density: '15%'}, {retract_length: -0.4, perimeter_speed: [-5, 30], z_offset: -0.1, fill_density: '-5%'}, {});
  assert.deepEqual(out, {retract_length: 0, perimeter_speed: [0, 30], z_offset: -0.1, fill_density: '0%'});
});

test('Mindesttemperatur gilt nur gegen Auto-Konfigurationen', () => {
  const t = (before, after, origin, min) => limitAuto({temperature: before}, {temperature: after}, {origins: {temperature: origin}}, min).temperature;
  assert.equal(t(200, 170, undefined), 185, 'Offset');
  assert.equal(t(200, -20, undefined), 185);
  assert.equal(t(200, 190, undefined), 190);
  assert.equal(t(170, 170, 'Manuell'), 170, 'von Hand bleibt');
  assert.equal(t(170, 160, 'Manuell'), 170, 'Offset senkt eine niedrige Handwahl nicht weiter');
  assert.equal(t(170, 170, 'Material: PCL'), 185, 'Auto-Konfiguration');
  assert.equal(t(170, 170, 'Material: PCL', 150), 170, 'Grenze anpassbar');
  assert.equal(t(0, 0, undefined), 0);
  assert.deepEqual(t([200, 230], [150, 225], undefined), [185, 225]);
  assert.deepEqual([minAutoTemp(undefined), minAutoTemp('150'), minAutoTemp(''), minAutoTemp(-5)], [185, 150, 185, 185]);
});

test('Materialabhängige Untergrenze: kälter verarbeitetes Material senkt die Grenze, wärmeres hebt sie nicht', () => {
  const t = (after, material) => limitAuto({temperature: 200}, {temperature: after}, {origins: {temperature: 'Material: X'}}, 185, material).temperature;
  assert.equal(t(150, 160), 160, 'Material mit 160 °C: Grenze 160');
  assert.equal(t(170, 160), 170);
  assert.equal(t(150, 215), 185, 'PLA 215 °C: allgemeine Grenze bleibt');
  assert.equal(t(150, 0), 185, 'Material unbekannt');
});

test('Düsenwerte: Handwert und Material gehen vor; abgeleitetes Tempo rechnet Schichthöhen-Tempo um', () => {
  const proc = {origins: {a_speed: 'Schichthöhe: 0,10 mm', b_speed: 'Material: TPU', c_speed: 'Manuell'}};
  assert.equal(blocked(proc, 'a_speed', {derived: true}), false);
  assert.equal(blocked(proc, 'a_speed'), true);
  assert.equal(blocked(proc, 'a_speed', {own: true}), false);
  assert.equal(blocked(proc, 'b_speed', {derived: true}), true);
  assert.equal(blocked(proc, 'c_speed', {own: true}), true);
});
