import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveMaterialTokens, resolveMaterialScripts, materialValue, MATERIAL_VARS, plateBedTemperature, withPlateBedTemperature} from '../frontend/core/material-variables.js';
import {ORIGINAL_RULES, mergeRules, validateRules} from '../frontend/core/vendor-rules.js';
import {initialAnswers, applyNozzle} from '../frontend/core/printer-setup.js';
import {parseAreas, formatAreas, parsePlates, formatPlates} from '../frontend/core/printer-extras.js';
import {loadMaterials} from '../frontend/core/cr3d-load.js';
import {orcaMaterialData, orcaRangeHigh} from '../frontend/core/orca-variables.js';
import {excludedAreas} from '../frontend/core/geometry.js';

const materials = JSON.parse(fs.readFileSync(new URL('../frontend/cr3d-materials.json', import.meta.url), 'utf8'));
const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/printer-catalog.json', import.meta.url), 'utf8'));
const withVendor = materials.filter(m => m.vendor);
// Material wie nach dem Laden in ein Druckerprofil: Herstellerwerte (mit druckerspezifischen Abweichungen) als einstellbare vars
const loaded = (m, variant = '') => ({...m, vars: {...m.vendor.values, ...(m.vendor.byPrinter?.[variant] || {})}});
const pla = loaded(withVendor.find(m => m.id === 'bambu-pla-basic'));
const abs = loaded(withVendor.find(m => m.id === 'bambu-abs'));

test('Alle 50 Bambu-Materialien tragen Herstellerwerte samt Quelle', () => {
  assert.equal(withVendor.length, 50);
  for (const m of withVendor) {
    assert.match(m.vendor.source, /@base \(23a3375\)$/, m.name);
    for (const [key] of MATERIAL_VARS.filter(([k]) => k !== 'optional_cooling_fan_speed' && !/_plate_temp|^(cool|eng|hot|textured|supertack)_plate/.test(k))) assert.ok(Number.isFinite(m.vendor.values[key]), `${m.name}: ${key}`);
  }
});

test('Materialwert: eigener Wert (vars) vor Herstellerstandard; ohne festgelegten Standard undefined', () => {
  assert.equal(materialValue(pla, 'additional_cooling_fan_speed'), 70);
  assert.equal(materialValue({...pla, vars: {...pla.vars, additional_cooling_fan_speed: 55}}, 'additional_cooling_fan_speed'), 55, 'vom Nutzer geändert');
  assert.equal(materialValue({vars: {additional_cooling_fan_speed: ''}}, 'additional_cooling_fan_speed'), 0, 'leer = Standard 0');
  assert.equal(materialValue({vars: {}}, 'temperature_vitrification'), 100);
  assert.equal(materialValue({vars: {}}, 'first_x_layer_fan_speed'), undefined);
});

test('Laden ins Druckerprofil: Herstellerwerte werden einstellbare Materialwerte, druckerspezifisch nach Variante', () => {
  const state = {printers: [{id: 'a', name: 'A', variant: 'H2D', materials: [], settings: {nozzle_diameter: 0.4}}, {id: 'b', name: 'B', variant: '', materials: [], settings: {nozzle_diameter: 0.4}}], filaments: []};
  const source = withVendor.find(m => m.id === 'bambu-pla-basic');
  loadMaterials({state, materials: [source], printerIds: ['a', 'b'], byKey: new Map(), pick: () => ({})});
  const [a, b] = state.printers.map(p => p.material_profiles[0]);
  assert.equal(a.vars.additional_cooling_fan_speed, source.vendor.byPrinter.H2D.additional_cooling_fan_speed, 'Variante H2D');
  assert.equal(b.vars.additional_cooling_fan_speed, source.vendor.values.additional_cooling_fan_speed, 'ohne Variante: Grundwert');
  a.vars.additional_cooling_fan_speed = 10;
  assert.notEqual(b.vars.additional_cooling_fan_speed, 10, 'Kopien sind unabhängig');
  assert.match(a.vendor_source, /@base/);
});

test('Orca-Resolver nimmt die einstellbaren Herstellerwerte statt der Orca-Familie', () => {
  assert.equal(orcaMaterialData({type: 'ABS'}).vitrification, 110, 'ohne vars: Orca-Familie');
  assert.equal(orcaMaterialData(abs).vitrification, abs.vars.temperature_vitrification, 'Bambu-ABS: Herstellerwert');
  assert.equal(orcaRangeHigh(pla), pla.vars.nozzle_temperature_range_high);
  assert.equal(orcaMaterialData({...abs, temperature_vitrification: 99}).vitrification, 99, 'Feld der Bibliothek hat Vorrang');
});

test('Marker: Kammertemperatur, Zusatzlüfter je Werkzeug, Maximum, Spülwerte', () => {
  const data = {materials: [pla]};
  assert.equal(resolveMaterialTokens('{@mat:overall_chamber_temperature@}', data).text, `{${pla.vars.chamber_temperatures}}`);
  assert.equal(resolveMaterialTokens('@mat:chamber_temperature@', data).text, String(pla.vars.chamber_temperatures), 'Platzhalter [chamber_temperature] des Originals');
  assert.equal(resolveMaterialTokens('@mat:first_x_layer_fan_speed[current_extruder]@', data).text, String(materialValue(pla, 'first_x_layer_fan_speed')));
  assert.equal(resolveMaterialTokens('@mat:max_additional_fan@', data).text, String(Math.max(materialValue(pla, 'additional_cooling_fan_speed'), 0)), 'Maximum aus additional/optional');
  const two = resolveMaterialTokens('@mat:close_additional_fan_first_x_layers[current_extruder]@', {materials: [pla, abs]}).text;
  assert.match(two, /^\(current_extruder == 0 \? \d+ : \d+\)$/);
  // Spülwerte: 0 bedeutet größter Volumenstrom bzw. höchste Düsentemperatur (GCode.cpp)
  const flush = resolveMaterialTokens('@mat:flush_volumetric_speeds[initial_extruder]@ @mat:flush_temperatures[initial_extruder]@', {materials: [{...pla, settings: {filament_max_volumetric_speed: 21}}]});
  assert.equal(flush.problems.length, 0);
  assert.equal(flush.text, `21 ${pla.vars.nozzle_temperature_range_high}`);
  // geänderter Wert wirkt sofort
  assert.equal(resolveMaterialTokens('@mat:overall_chamber_temperature@', {materials: [{...pla, vars: {...pla.vars, chamber_temperatures: 45}}]}).text, '45');
});

test('Druckplatte: ohne Auswahl Fehlermeldung, mit Auswahl (auch selbst angelegte Platte) aufgelöst', () => {
  const none = resolveMaterialTokens('{if @mat:plate_is[Textured PEI Plate]@}x{endif}', {materials: [pla]});
  assert.match(none.problems[0], /keine Druckplatte gewählt/);
  const is = (mark, plate) => resolveMaterialTokens(`{if @mat:${mark}[Textured PEI Plate]@}`, {materials: [pla], plate}).text;
  assert.equal(is('plate_is', 'Textured PEI Plate'), '{if 1==1}');
  assert.equal(is('plate_is', 'Cool Plate'), '{if 0==1}');
  assert.equal(is('plate_isnot', 'Cool Plate'), '{if 1==1}');
  assert.equal(is('plate_is', 'Eigene Platte'), '{if 0==1}');
});

test('Nicht auflösbar: verständliche Meldung statt geratener Wert', () => {
  const generic = {name: 'Eigenes PLA', type: 'PLA', settings: {}};
  const a = resolveMaterialTokens('@mat:first_x_layer_fan_speed[current_extruder]@', {materials: [generic]});
  assert.match(a.problems[0], /Eigenes PLA.*first_x_layer_fan_speed/);
  assert.equal(a.text, '');
  assert.match(resolveMaterialTokens('@mat:overall_chamber_temperature@', {materials: []}).problems[0], /kein Material zugeordnet/);
  assert.match(resolveMaterialTokens('@mat:gibt_es_nicht@', {materials: [pla]}).problems[0], /Unbekannte Markierung/);
});

test('Skripte eines Auftrags: Marker in allen Skriptfeldern ersetzt, Meldungen gesammelt', () => {
  const config = {configuration: {printer_settings: {start_gcode: 'M104 S@mat:overall_chamber_temperature@', layer_gcode: '@mat:plate_is[Cool Plate]@'}}};
  const problems = resolveMaterialScripts(config, {materials: [pla]});
  assert.equal(config.configuration.printer_settings.start_gcode, `M104 S${pla.vars.chamber_temperatures}`);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Druckplatte/);
});

test('Katalog: portierte Bambu-Drucker haben Variante und Plattenliste, nur bekannte Marker, Original-Sperrfläche', () => {
  const ported = catalog.filter(e => e.variant);
  assert.deepEqual(ported.map(e => e.variant).sort(), ['A1', 'A1 mini', 'A2L', 'H2S', 'P1P', 'P1S', 'P2S', 'X1', 'X1 Carbon', 'X1E']);
  for (const e of ported) {
    assert.ok(e.plates.includes('Textured PEI Plate'), e.id);
    const text = Object.values(e.scripts).join('\n');
    for (const m of text.matchAll(/@(mat|orca):([a-z_]+)/g)) {
      assert.ok(m[1] === 'mat' || ['temperature_vitrification', 'nozzle_temperature_range_high', 'additional_cooling_fan_speed', 'min_vitrification_temperature', 'outer_wall_volumetric_speed'].includes(m[2]), `${e.id}: ${m[0]}`);
    }
    assert.ok(!/\[\(\d+\)\]/.test(text), `${e.id}: geklammerter Index`);
    assert.ok(!/\[initial_(no_support_)?(filament|nozzle)_id\]/.test(text), `${e.id}: unbekannter Platzhalter`);
    assert.equal(e.bambuModel, undefined, 'keine herstellerspezifischen Felder im Katalog');
  }
  assert.deepEqual(catalog.find(e => e.id === 'bambu-x1-carbon-04-preview').exclude, [[0, 0, 18, 28]]);
  assert.equal(catalog.find(e => e.id === 'bambu-a1-04-preview').exclude, undefined);
});

test('Nicht portierte Bambu-Drucker bleiben Vorschau ohne Extrusion', () => {
  for (const id of ['p3c', 'h3c', 'h2d', 'h2d-pro', 'h2c', 'x2d']) {
    const e = catalog.find(x => x.id === `bambu-${id}-04-preview`);
    assert.equal(e.flavor, 'no-extrusion', id);
    assert.equal(e.variant, undefined, id);
  }
});

test('Druckerangaben: Sperrflächen und Plattenliste als Text bearbeiten und prüfen', () => {
  const {areas, errors} = parseAreas('0, 0, 18, 28\n\n250; 250; 256; 256');
  assert.deepEqual(areas, [[0, 0, 18, 28], [250, 250, 256, 256]]);
  assert.deepEqual(errors, []);
  assert.equal(formatAreas(areas), '0, 0, 18, 28\n250, 250, 256, 256');
  assert.match(parseAreas('1, 2, 3').errors[0], /vier Zahlen/);
  assert.match(parseAreas('10, 10, 5, 20').errors[0], /Minimum/);
  assert.deepEqual(parsePlates(' A \nB\n\nA'), ['A', 'B']);
  assert.equal(formatPlates(['A', 'B']), 'A\nB');
});

test('Sperrfläche: Überlappung wird gemeldet, Randberührung und Abstand nicht', () => {
  const area = [[0, 0, 18, 28]];
  const box = (x0, y0, x1, y1) => ({min: [x0, y0, 0], max: [x1, y1, 10]});
  assert.equal(excludedAreas(box(10, 10, 30, 30), area).length, 1);
  assert.equal(excludedAreas(box(18, 0, 40, 40), area).length, 0, 'Berührung am Rand');
  assert.equal(excludedAreas(box(0, 28, 40, 40), area).length, 0);
  assert.equal(excludedAreas(box(10, 10, 30, 30)).length, 0, 'ohne Sperrfläche');
});

test('layer_num: Bambu/Orca und Engine zählen 0-basiert; portierte Skripte werden nicht umgerechnet', () => {
  for (const e of catalog.filter(x => x.variant)) {
    for (const [key, text] of Object.entries(e.scripts)) {
      assert.ok(!/layer_nums*-s*1/.test(text), `${e.id}/${key}: unerwartete Umrechnung von layer_num`);
      if (key === 'start_gcode') assert.ok(!/layer_num/.test(String(text).replace(/;.*$/gm, '')), `${e.id}: layer_num ist im start_gcode der Engine nicht definiert`);
    }
  }
});

test('Betttemperatur je Druckplatte: Wert der gewählten Platte (1. Schicht getrennt), höchste bei mehreren Werkzeugen, manuelle Werte bleiben', () => {
  const rules = ORIGINAL_RULES;
  const abs = loaded(withVendor.find(m => m.id === 'bambu-abs'));
  const cool = plateBedTemperature(rules, 'Cool Plate', [pla]);
  assert.deepEqual(cool, {bed: pla.vars.cool_plate_temp, first: pla.vars.cool_plate_temp_initial_layer});
  const textured = plateBedTemperature(rules, 'Textured PEI Plate', [pla]);
  assert.equal(textured.bed, pla.vars.textured_plate_temp);
  assert.equal(plateBedTemperature(rules, 'Textured PEI Plate', [pla, abs]).bed, Math.max(pla.vars.textured_plate_temp, abs.vars.textured_plate_temp), 'höchste Temperatur');
  assert.equal(plateBedTemperature(rules, '', [pla]), null, 'keine Platte gewählt');
  assert.equal(plateBedTemperature(rules, 'Unbekannt', [pla]), null);
  assert.equal(plateBedTemperature(rules, 'Cool Plate', [{name: 'Eigenes', vars: {}}]), null, 'Material ohne Plattenwerte: normale Betttemperatur bleibt');
  const values = {bed_temperature: 60, first_layer_bed_temperature: 60, temperature: 210};
  assert.deepEqual(withPlateBedTemperature(values, {}, {rules, plate: 'Cool Plate', materials: [pla]}), {...values, bed_temperature: cool.bed, first_layer_bed_temperature: cool.first});
  assert.equal(withPlateBedTemperature(values, {bed_temperature: 'Manuell'}, {rules, plate: 'Cool Plate', materials: [pla]}).bed_temperature, 60, 'manuell eingestellt');
  assert.equal(values.bed_temperature, 60, 'Original unverändert');
  assert.equal(withPlateBedTemperature(values, {}, {rules, plate: '', materials: [pla]}), values);
  // eigene Plattenregel (Expertenmodus) und eigener Wert am Material
  const own = mergeRules({plates: {'Meine Platte': {bed: 'my_bed', first: 'my_bed_first'}}});
  assert.deepEqual(plateBedTemperature(own, 'Meine Platte', [{vars: {my_bed: 70, my_bed_first: 75}}]), {bed: 70, first: 75});
  assert.deepEqual(plateBedTemperature(own, 'Meine Platte', [{vars: {my_bed: 70}}]), {bed: 70, first: 70}, 'ohne Wert für die 1. Schicht: derselbe Wert');
});

test('Bambu-Plattenliste entspricht der Quelle (PrintConfig.cpp) und jede Platte hat eine Regel', () => {
  const names = ['Cool Plate', 'Engineering Plate', 'High Temp Plate', 'Textured PEI Plate', 'Supertack Plate'];
  assert.deepEqual(Object.keys(ORIGINAL_RULES.plates), names);
  for (const e of catalog.filter(x => x.variant)) assert.deepEqual(e.plates, names, e.id);
  for (const m of withVendor) for (const rule of Object.values(ORIGINAL_RULES.plates)) { assert.ok(Number.isFinite(m.vendor.values[rule.bed]), `${m.name}: ${rule.bed}`); assert.ok(Number.isFinite(m.vendor.values[rule.first]), `${m.name}: ${rule.first}`); }
  assert.deepEqual(validateRules(mergeRules({plates: {'Meine Platte': {bed: 'a', first: 'b'}}})), []);
  assert.match(validateRules(mergeRules({plates: {'A@B': {bed: 'a', first: 'b'}}}))[0], /Druckplatte/);
  assert.match(validateRules(mergeRules({plates: {X: {bed: 'GROSS', first: 'b'}}}))[0], /gültige/);
});

test('Düsen: portierte Drucker bieten 0,2/0,4/0,6/0,8 mm; Abweichungen kommen aus den Originalprofilen und werden in den Assistenten übernommen', () => {
  const x1c = catalog.find(e => e.id === 'bambu-x1-carbon-04-preview');
  assert.deepEqual(x1c.nozzles, [0.2, 0.4, 0.6, 0.8]);
  assert.deepEqual(Object.keys(x1c.nozzleVariants), ['0.2', '0.6', '0.8']);
  assert.equal(x1c.nozzleVariants['0.2'].process.retract_length, 0.4);
  assert.equal(x1c.nozzleVariants['0.6'].process.retract_length, 1.4);
  assert.notEqual(x1c.nozzleVariants['0.2'].scripts.start_gcode, x1c.scripts.start_gcode, 'X1C: düsenspezifischer Startcode');
  assert.equal(catalog.find(e => e.id === 'bambu-a2l-04-preview').nozzleVariants['0.2'].params.machine_max_feedrate_x[1], 200);
  const a = initialAnswers(x1c);
  assert.equal(a.nozzle, 0.4);
  applyNozzle(a, 0.6);
  assert.equal(a.nozzle, 0.6);
  assert.equal(a.process.retract_length, 1.4);
  assert.equal(a.scripts.start_gcode, x1c.nozzleVariants['0.6'].scripts.start_gcode);
  applyNozzle(a, 0.4);
  assert.equal(a.scripts.start_gcode, x1c.scripts.start_gcode, 'zurück auf das Grundprofil');
  assert.deepEqual(a.process, x1c.process);
  assert.equal(x1c.process.retract_length, catalog.find(e => e.id === 'bambu-x1-04-preview').process.retract_length);
  // Katalog selbst bleibt unverändert (kein Aliasing)
  applyNozzle(a, 0.8); a.scripts.start_gcode = 'x';
  assert.notEqual(x1c.scripts.start_gcode, 'x');
});

test('Materialien folgen der Düse: Herstellerwerte der Düsenvariante beim Laden ins Druckerprofil', () => {
  const source = withVendor.find(m => m.vendor.byPrinter['P2S 0.2']);
  assert.ok(source, 'Material mit P2S-Düsenvariante');
  const state = {printers: [{id: 'a', name: 'A', variant: 'P2S', materials: [], settings: {nozzle_diameter: 0.2}}, {id: 'b', name: 'B', variant: 'P2S', materials: [], settings: {nozzle_diameter: 0.4}}], filaments: []};
  loadMaterials({state, materials: [source], printerIds: ['a', 'b'], byKey: new Map(), pick: () => ({})});
  const [fine, normal] = state.printers.map(p => p.material_profiles[0]);
  const diff = source.vendor.byPrinter['P2S 0.2'];
  for (const [key, value] of Object.entries(diff)) assert.equal(fine.vars[key], value, `0,2 mm: ${key}`);
  for (const key of Object.keys(diff)) assert.equal(normal.vars[key], (source.vendor.byPrinter.P2S || {})[key] ?? source.vendor.values[key], `0,4 mm: ${key}`);
});
