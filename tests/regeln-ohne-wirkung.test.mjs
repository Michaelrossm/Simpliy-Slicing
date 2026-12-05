import test from 'node:test';
import assert from 'node:assert/strict';
import {withOffsets, unappliedRules, unappliedText} from '../frontend/core/profiles.js';

// Regeln der Auto-Konfiguration „Material“ (Option m1) auf einen Prozess mit Material m1.
const regel = (items, extra = {}) => ({cat: 'material', option: 'm1', items, ...extra});
const proc = {material_id: 'm1', printer_id: 'p1'};
const grund = {filament_max_volumetric_speed: [0], retract_length: [0.8], fill_density: '15%'};
const engine = key => grund[key];
const keineBreite = {'simpliy.auto_width': false};

test('fehlender Parameter: Regel wirkt auf den Engine-Grundwert statt still zu entfallen', () => {
  const offsets = [regel([{key: 'filament_max_volumetric_speed', mode: 'fixed', delta: '2'}])];
  const out = withOffsets({...keineBreite}, proc, offsets, null, null, engine);
  assert.deepEqual(out.filament_max_volumetric_speed, [2]);
  assert.deepEqual(unappliedRules({...keineBreite}, proc, offsets, null, engine), []);
});

test('Parameter weder im Prozess noch in der Engine: gemeldet; Volumenstrom ist Sicherheitsgrenze', () => {
  const offsets = [regel([{key: 'filament_max_volumetric_speed', mode: 'fixed', delta: '2'}, {key: 'unbekannt_xy', mode: 'delta', delta: 1}])];
  const out = withOffsets({...keineBreite}, proc, offsets);
  assert.equal('filament_max_volumetric_speed' in out, false, 'keine erfundenen Werte');
  const bad = unappliedRules({...keineBreite}, proc, offsets);
  assert.deepEqual(bad.map(x => [x.key, x.safety]), [['filament_max_volumetric_speed', true], ['unbekannt_xy', false]]);
  assert.match(unappliedText(bad, 'P'), /Sicherheitsgrenze.*gesperrt.*Prozess „P“.*filament_max_volumetric_speed \(Ersatzwert\)/);
});

test('vorhandener Parameter und mehrere Regeln: Ersatzwert, dann Faktor, dann Abweichung', () => {
  const offsets = [regel([{key: 'retract_length', mode: 'fixed', delta: '1'}, {key: 'retract_length', mode: 'factor', delta: 1.5}, {key: 'retract_length', mode: 'delta', delta: 0.2}])];
  const out = withOffsets({...keineBreite, retract_length: 0.8}, proc, offsets, null, null, engine);
  assert.equal(out.retract_length, 1.7);
  assert.deepEqual(unappliedRules({...keineBreite, retract_length: 0.8}, proc, offsets, null, engine), []);
});

test('Faktor auf einen Wert ohne Zahl (Prozent) wird gemeldet, nicht still übergangen', () => {
  const offsets = [regel([{key: 'fill_density', mode: 'factor', delta: 2}])];
  const bad = unappliedRules({...keineBreite, fill_density: '15%'}, proc, offsets, null, engine);
  assert.equal(bad.length, 1);
  assert.match(bad[0].reason, /keine Zahl/);
});

test('Materialwechsel: Regel des anderen Materials gilt nicht und wird nicht gemeldet', () => {
  const offsets = [regel([{key: 'filament_max_volumetric_speed', mode: 'fixed', delta: '2'}])];
  const anderes = {...proc, material_id: 'm2'};
  assert.equal('filament_max_volumetric_speed' in withOffsets({...keineBreite}, anderes, offsets, null, null, engine), false);
  assert.deepEqual(unappliedRules({...keineBreite}, anderes, offsets), []);
});

test('Düsenwechsel: Düsenregel gilt nur für die tatsächliche Düse', () => {
  const offsets = [{cat: 'nozzle', option: 'd06', items: [{key: 'filament_max_volumetric_speed', mode: 'fixed', delta: '20'}]}];
  const groesse = option => ({d04: 0.4, d06: 0.6})[option];
  const mit = d => withOffsets({...keineBreite, nozzle_diameter: d}, proc, offsets, null, groesse, engine).filament_max_volumetric_speed;
  assert.deepEqual(mit(0.6), [20]);
  assert.equal(mit(0.4), undefined);
});

test('mehrere Prozesse: jeder mit eigenem Material, nur der betroffene meldet', () => {
  const offsets = [regel([{key: 'unbekannt_xy', mode: 'delta', delta: 1}])];
  const prozesse = [{...proc}, {...proc, material_id: 'm2'}];
  assert.deepEqual(prozesse.map(p => unappliedRules({}, p, offsets, null, engine).length), [1, 0]);
});

test('deaktivierte Regel und deaktivierter Eintrag wirken nicht und werden nicht gemeldet', () => {
  for (const offsets of [[regel([{key: 'unbekannt_xy', mode: 'delta', delta: 1}], {enabled: false})], [regel([{key: 'unbekannt_xy', mode: 'delta', delta: 1, enabled: false}])]]) {
    assert.deepEqual(unappliedRules({}, proc, offsets, null, engine), []);
  }
});

test('Speichern und Laden: Regeln überstehen JSON unverändert und wirken gleich', () => {
  const offsets = JSON.parse(JSON.stringify([regel([{key: 'filament_max_volumetric_speed', mode: 'fixed', delta: '2'}])]));
  assert.deepEqual(withOffsets({...keineBreite}, proc, offsets, null, null, engine).filament_max_volumetric_speed, [2]);
});
