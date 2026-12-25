import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {NOZZLE_KEYS, TEMPERATURE_KEYS, MAKER_ONLY, nozzleSet, baseSet, setNozzleValue, setNozzleOffset, resetNozzle, applyNozzleSet, explainNozzle} from '../frontend/core/nozzle-sets.js';
import {referenceAt, averageSizes, originalNozzle, temperatureOffset} from '../frontend/core/nozzle-derive.js';
import {prusaEntry} from '../frontend/core/bed-match.js';

const read = name => JSON.parse(fs.readFileSync(new URL('../frontend/' + name, import.meta.url)));
const defaults = read('nozzle-defaults.json'), catalog = read('printer-catalog.json');
const mk3s = {manufacturer: 'Prusa', model: 'MK3', name: 'MK3S-Reprap'};
const entry = prusaEntry(mk3s, catalog);

test('Herstellerwerte je Düse: vollständig und passend zur Größe', () => {
  for (const e of catalog.filter(e => /prusa/i.test(e.maker) && !/INDX|Oak/.test(e.model))) for (const size of e.nozzles.filter(n => [0.25, 0.4, 0.6].includes(n))) {
    const set = defaults[e.id]?.sizes[String(size)];
    assert.ok(set, e.model + ' ' + size);
    assert.ok(Number(set.max_layer_height) <= size && Number(set.max_layer_height) > Number(set.min_layer_height), e.model);
    assert.ok(Math.abs(Number(set.perimeter_extrusion_width) - size) < size * 0.3, e.model + ' ' + size + ' ' + set.perimeter_extrusion_width);
  }
  assert.ok(Object.keys(baseSet(defaults, entry, mk3s, 0.6, {}, 0.4).values).every(k => NOZZLE_KEYS.includes(k)));
});

test('an, solange nicht abgeschaltet, eigene Werte und Handänderungen haben Vorrang', () => {
  const values = {perimeter_extrusion_width: {value: 120, is_percent: true}, retract_length: [2, 2], max_layer_height: 0.3, 'simpliy.auto_width': true, layer_height: 0.2};
  const printer = {...structuredClone(mk3s), nozzle_auto: false};
  assert.equal(applyNozzleSet(values, {}, printer, defaults, entry, 0.6), values);
  delete printer.nozzle_auto;
  const out = applyNozzleSet(values, {origins: {max_layer_height: 'Manuell'}}, printer, defaults, entry, 0.6);
  assert.deepEqual(out.perimeter_extrusion_width, {value: 0.65, is_percent: false});
  assert.deepEqual(out.retract_length, [2, 2], 'der Einzug gehört zum Extruder, nicht zur Düse');
  assert.equal(out.max_layer_height, 0.3);
  assert.equal(out['simpliy.auto_width'], false);
  assert.equal(values.perimeter_extrusion_width.value, 120);
  const maker = baseSet(defaults, entry, printer, 0.6, values).values;
  assert.ok(setNozzleValue(printer, maker, 0.6, 'support_material_spacing', '1,1'));
  assert.equal(nozzleSet(printer, maker, 0.6).support_material_spacing, '1.1');
  assert.equal(setNozzleValue(printer, maker, 0.6, 'support_material_spacing', 'abc'), false);
  assert.equal(setNozzleValue(printer, maker, 0.6, 'temperature', '200'), false);
  assert.equal(nozzleSet(printer, maker, 0.6).external_perimeter_speed, '35');
  const speed = origin => applyNozzleSet({external_perimeter_speed: 25}, {origins: {external_perimeter_speed: origin}}, printer, defaults, entry, 0.6).external_perimeter_speed;
  assert.deepEqual(['Manuell', 'Voreinstellung: Leise', 'Qualität: Fein', 'Übernommen', 'Hersteller: Düse 0.6', undefined].map(speed), [25, 25, 25, 35, 35, 35]);
  resetNozzle(printer, 0.6);
  assert.equal(printer.nozzle_sets, undefined);
});

test('bei der Originaldüse gilt das Originalprofil; andere Düsen werden davon ausgehend gesetzt', () => {
  const cr = {manufacturer: 'CR-3D', name: 'C2', settings: {nozzle_diameter: 0.6}, original_nozzle: 0.4};
  const values = {layer_height: 0.2, external_perimeter_speed: 30, perimeter_acceleration: 0, retract_length: 0.8, max_layer_height: 0.3};
  for (const [printer, e] of [[cr, null], [{...mk3s, settings: {nozzle_diameter: 0.4}}, entry]]) {
    assert.deepEqual(baseSet(defaults, e, printer, 0.4, values).values, {});
    assert.equal(applyNozzleSet(values, {}, printer, defaults, e, 0.4), values);
  }
  const mean = averageSizes(defaults, false);
  const wide = baseSet(defaults, null, cr, 0.8, values);
  assert.equal(wide.derived, true);
  assert.equal(wide.values.external_perimeter_speed, '30', 'unter der Volumengrenze bleibt das eigene Tempo');
  assert.equal(wide.values.external_perimeter_extrusion_width, '0.9');
  assert.equal(wide.values.perimeter_speed, mean['0.8'].perimeter_speed, 'fehlender Wert kommt aus dem Durchschnitt');
  assert.ok(Number(applyNozzleSet(values, {}, cr, defaults, null, 0.25).layer_height) <= 0.15, 'zu dicke Schicht wird angepasst');
  assert.ok(Number(averageSizes(defaults, true)['0.4'].retract_length) > 2);
  assert.deepEqual(referenceAt({}, 0.4), {});
});

test('alle Katalogdrucker und Düsen außer dem Original: jedes Feld hat einen Wert, Schichtgrenzen und Breiten sind plausibel', () => {
  let checked = 0;
  for (const e of catalog) for (const size of [...new Set([...(e.nozzles || []), 0.25, 0.4, 0.5, 0.6, 0.8, 1])].filter(n => n !== originalNozzle({catalog_id: e.id}, e))) {
    const printer = {manufacturer: e.maker, model: e.model, name: e.model, catalog_id: e.id};
    const {values: set} = baseSet(defaults, prusaEntry(printer, catalog) || e, printer, size, {});
    const empty = NOZZLE_KEYS.filter(k => set[k] === undefined || set[k] === '');
    assert.deepEqual(empty.filter(k => !TEMPERATURE_KEYS.includes(k) && !MAKER_ONLY.includes(k)), [], e.model + ' ' + size);
    assert.ok(Number(set.min_layer_height) < Number(set.max_layer_height) && Number(set.max_layer_height) <= size * 0.8 + 1e-9, e.model + ' ' + size + ' ' + set.min_layer_height + '-' + set.max_layer_height);
    assert.ok(Number(set.perimeter_extrusion_width) >= size * 0.85 && Number(set.perimeter_extrusion_width) <= size * 1.4, e.model + ' ' + size + ' ' + set.perimeter_extrusion_width);
    checked++;
  }
  assert.ok(checked > 900, String(checked));
});

test('gleiche Liste je Extruder aus altem Import erscheint als ein Wert, ungleiche bleibt zur Prüfung', () => {
  const cr = {settings: {nozzle_diameter: 0.6}};
  const set = values => baseSet(defaults, null, cr, 0.6, values).values.support_material_xy_spacing;
  assert.equal(set({support_material_xy_spacing: '80%,80%'}), '80%');
  assert.equal(set({support_material_xy_spacing: '80%,70%'}), undefined);
});

test('Sondergrößen: Längen werden linear mit der Düse hochgerechnet, Anzahlen und Tempo bleiben bei der nächsten Düse', () => {
  const mean = averageSizes(defaults, false);
  const largest = String(Math.max(...Object.keys(mean).map(Number)));
  const big = referenceAt(mean, 1.2), small = referenceAt(mean, 0.15);
  for (const key of ['perimeter_extrusion_width', 'max_layer_height', 'first_layer_height']) {
    assert.ok(Math.abs(Number(big[key]) - Number(mean[largest][key]) * 1.2 / Number(largest)) < 0.011, key);
    assert.ok(Number(small[key]) < Number(mean['0.25'][key]), key);
  }
  assert.equal(big.perimeter_speed, mean[largest].perimeter_speed);
  assert.equal(big.perimeters, mean[largest].perimeters);
  for (const size of [0.15, 1.2, 1.8]) {
    const set = baseSet(defaults, null, {}, size, {layer_height: 0.2}).values;
    assert.ok(Number(set.max_layer_height) <= size * 0.8 + 1e-9 && Number(set.min_layer_height) < Number(set.max_layer_height), size + ' ' + set.min_layer_height + '-' + set.max_layer_height);
    const layer = Number(applyNozzleSet({layer_height: 0.2, max_layer_height: 0.3, min_layer_height: 0.07}, {}, {}, defaults, null, size).layer_height);
    assert.ok(layer <= size * 0.8 + 1e-9, size + ' Schicht ' + layer);
  }
});

test('Originaldüse: bei einem Profil die eigene Düse, bei mehreren 0,4 mm, eigene Wahl zuerst', () => {
  const byId = id => catalog.find(e => e.id === id);
  const cr = {catalog_id: 'cr3d-c2-idex-xtend', settings: {nozzle_diameter: 0.6}};
  assert.equal(originalNozzle(cr, byId(cr.catalog_id)), 0.6);
  assert.equal(originalNozzle(cr, byId(cr.catalog_id), [0.6, 0.6]), 0.6);
  assert.equal(originalNozzle(cr, byId(cr.catalog_id), [0.4, 0.6]), 0.4);
  assert.equal(originalNozzle({settings: {nozzle_diameter: 0.5}}, null, [undefined]), 0.5);
  assert.equal(originalNozzle({settings: {nozzle_diameter: 0.5}}, null, [0.5, 0.8]), 0.5, 'ohne 0,4 bleibt die Druckerdüse');
  assert.equal(originalNozzle({settings: {nozzle_diameter: 0.6}}, byId('prusa30-prusa-mk3s-mk3s')), 0.4);
  assert.equal(originalNozzle({...cr, original_nozzle: 0.8}, byId(cr.catalog_id), [0.4, 0.6]), 0.8);
  assert.equal(originalNozzle({}, null), 0.4);
  assert.deepEqual(baseSet(defaults, null, cr, 0.6, {perimeter_speed: 30}).values, {});
  assert.ok(Object.keys(baseSet(defaults, null, cr, 0.4, {perimeter_speed: 30}).values).length > 20, 'bei Original 0,6 bekommt auch 0,4 Werte');
});

test('Düsenreiter rechnet Grundwert, Düsen-Offset und eigenen Offset; Slicen nimmt dasselbe Ergebnis', () => {
  const printer = {...structuredClone(mk3s), settings: {nozzle_diameter: 0.4}};
  const values = {external_perimeter_speed: 25, retract_length: [0.8, 0.8], layer_height: 0.1, perimeter_extrusion_width: 0.45};
  assert.ok(setNozzleOffset(printer, 0.6, 'external_perimeter_speed', '-5'));
  assert.ok(setNozzleOffset(printer, 0.6, 'perimeter_extrusion_width', '+0,2'));
  assert.equal(setNozzleOffset(printer, 0.6, 'perimeter_extrusion_width', 'x'), false);
  assert.equal(setNozzleOffset(printer, 0.6, 'retract_length', '1'), false);
  const {rows} = explainNozzle(values, {}, printer, defaults, entry, 0.6, 0.4);
  assert.deepEqual([rows.external_perimeter_speed.base, rows.external_perimeter_speed.target, rows.external_perimeter_speed.offset, rows.external_perimeter_speed.result], [25, 35, -5, 30]);
  assert.equal(rows.retract_length, undefined);
  assert.equal(rows.perimeter_extrusion_width.result, 0.85);
  assert.deepEqual(applyNozzleSet(values, {}, printer, defaults, entry, 0.6, 0.4).external_perimeter_speed, 30);
  resetNozzle(printer, 0.6);
  assert.equal(printer.nozzle_offsets, undefined);
});

test('zu dünne Schicht aus einer Auto-Konfiguration passt sich der großen Düse an, Handwert bleibt', () => {
  const printer = {settings: {nozzle_diameter: 0.4}};
  const values = {layer_height: 0.1, perimeter_extrusion_width: 0.45};
  const proc = origin => ({origins: {layer_height: origin, perimeter_extrusion_width: origin}});
  const auto = applyNozzleSet(values, proc('Schichthöhe: 0,10 mm'), printer, defaults, null, 1, 0.4);
  assert.ok(auto.layer_height >= 0.25, String(auto.layer_height));
  assert.ok(auto.perimeter_extrusion_width > 1);
  assert.equal(applyNozzleSet(values, proc('Manuell'), printer, defaults, null, 1, 0.4), values);
});

test('Prozentwerte der Düse bleiben Prozentwerte, auch wenn der Prozess eine Zahl hat', () => {
  const printer = {...structuredClone(mk3s), settings: {nozzle_diameter: 0.4}};
  const out = applyNozzleSet({support_material_xy_spacing: 0.3}, {}, printer, defaults, entry, 0.6, 0.4);
  assert.equal(out.support_material_xy_spacing, '80%');
  assert.equal(applyNozzleSet({support_material_xy_spacing: '80%'}, {}, {}, defaults, null, 0.8, 0.4).support_material_xy_spacing, '80%', 'abgeleitet bleibt der Prozentwert');
});

test('Temperatur folgt der Düse: Zuschlag aufs Material, je Werkzeug, Handwert und 0 bleiben, eigener Offset zählt dazu', () => {
  assert.deepEqual([0.25, 0.4, 0.5, 0.6, 0.8, 1].map(d => temperatureOffset(d, 0.4)), [-5, 0, 3, 5, 10, 10]);
  assert.equal(temperatureOffset(0.4, 0.6), -5);
  const values = {temperature: [230, 0], first_layer_temperature: '215,215'};
  const origins = {temperature: 'Material: PETG', first_layer_temperature: 'Material: PETG'};
  const printer = {};
  const out = applyNozzleSet(values, {origins}, printer, defaults, null, 0.8, 0.4);
  assert.deepEqual([out.temperature, out.first_layer_temperature], [[240, 0], '225,225']);
  assert.equal(applyNozzleSet(values, {origins: {temperature: 'Manuell', first_layer_temperature: 'Manuell'}}, printer, defaults, null, 0.8, 0.4).temperature, values.temperature);
  assert.equal(applyNozzleSet(values, {}, printer, defaults, null, 0.4, 0.4), values, 'Originaldüse ändert nichts');
  setNozzleOffset(printer, 0.8, 'temperature', '-10');
  assert.deepEqual(applyNozzleSet(values, {origins}, printer, defaults, null, 0.8, 0.4).temperature, [230, 0]);
});

test('abgeleitete Werte sind sinnvoll: Überhänge, Einzug, Beschleunigung und Füllung bleiben; Tempo steigt nie und achtet den Volumenstrom', () => {
  const values = {overhangs: true, fill_density: '20%', retract_length: 0.8, perimeter_acceleration: 900, perimeters: 2,
    external_perimeter_speed: 30, infill_speed: 80, perimeter_speed: 45, support_material_contact_distance: 0.2};
  for (const size of [0.25, 0.6, 0.8, 1]) {
    const out = applyNozzleSet(values, {}, {}, defaults, null, size, 0.4);
    for (const key of ['overhangs', 'fill_density', 'retract_length', 'perimeter_acceleration']) assert.equal(out[key], values[key], key);
    for (const key of ['external_perimeter_speed', 'infill_speed', 'perimeter_speed']) assert.ok(out[key] > 0 && out[key] <= values[key], key + ' ' + size);
    if (size > 0.4) assert.ok(out.infill_speed * 1.125 * size * 0.5 * size <= 15 + 1e-9, 'Volumenstrom ' + size);
    assert.equal(out.perimeters, size < 0.4 ? 3 : 2);
    assert.equal(out.support_material_contact_distance > 0.2, size > 0.4);
  }
  assert.equal(applyNozzleSet({infill_speed: 80, filament_max_volumetric_speed: 6}, {}, {}, defaults, null, 0.8, 0.4).infill_speed, 16);
});

test('gleiche Liste je Extruder bei nicht düsenabhängigen Einzelwerten wird beim Slicen zu einem Wert', () => {
  const out = applyNozzleSet({retract_before_wipe: '0%,0%', retract_length: [0.8, 0.8], nozzle_diameter: '0.6,0.6'}, {}, {}, defaults, null, 0.6, 0.6);
  assert.deepEqual([out.retract_before_wipe, out.retract_length, out.nozzle_diameter], ['0%', [0.8, 0.8], '0.6,0.6']);
});

test('Brücken- und Überhangwerte wechseln nur mit Herstellerwerten; Überhänge erkennen bleibt', () => {
  const values = {thick_bridges: false, bridge_flow_ratio: 1, bridge_speed: 25, overhang_speed_1: '15', overhangs: true};
  const maker = defaults[entry.id].sizes['0.8'];
  const prusa = applyNozzleSet(values, {}, structuredClone(mk3s), defaults, entry, 0.8, 0.4);
  assert.equal(prusa.bridge_flow_ratio, Number(maker.bridge_flow_ratio));
  assert.equal(prusa.bridge_speed, Number(maker.bridge_speed));
  assert.equal(prusa.overhangs, true);
  const other = applyNozzleSet(values, {}, {}, defaults, null, 0.8, 0.4);
  for (const key of Object.keys(values)) assert.equal(other[key], values[key], key);
  assert.equal(explainNozzle(values, {}, {}, defaults, null, 0.8, 0.4).rows.bridge_speed, undefined);
});

test('Abweichung auf eine Linienbreite zählt auf die automatische Breite', () => {
  const printer = {nozzle_offsets: {'0.6': {solid_infill_extrusion_width: 2}}};
  const out = applyNozzleSet({solid_infill_extrusion_width: 0, infill_extrusion_width: 0}, {}, printer, {}, null, 0.6, 0.6);
  assert.equal(out.solid_infill_extrusion_width, '122%');
  assert.equal(out.infill_extrusion_width, '120%', 'die übrigen Breiten bleiben automatisch');
  assert.equal(out['simpliy.auto_width'], false);
});
