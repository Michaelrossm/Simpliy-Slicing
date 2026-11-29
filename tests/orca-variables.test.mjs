import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {orcaMaterialData, orcaRangeHigh, perTool, resolveOrcaTokens, resolveScripts, outerWallVolumetricSpeed, wallWidth, mm3PerMm} from '../frontend/core/orca-variables.js';
import {translateOrcaScript, ORCA_VARIABLES, prusaScriptNames} from '../tools/build-printer-catalog.mjs';

const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/printer-catalog.json', import.meta.url), 'utf8'));
const engineKeys = JSON.parse(fs.readFileSync(new URL('../frontend/engine-catalog.json', import.meta.url), 'utf8')).map(e => e.key);

test('Materialdaten: eigener Wert vor Materialfamilie vor Orca-Standard (Werte aus den Orca-Grundprofilen)', () => {
  assert.deepEqual(orcaMaterialData({type: 'PLA'}), {vitrification: 45, fan: 70});
  assert.deepEqual(orcaMaterialData({type: 'abs'}), {vitrification: 110, fan: 0});
  assert.deepEqual(orcaMaterialData({type: 'PETG'}), {vitrification: 70, fan: 0});
  assert.deepEqual(orcaMaterialData({type: 'TPU'}), {vitrification: 30, fan: 70});
  assert.deepEqual(orcaMaterialData({type: 'PA-CF'}).vitrification, 100, 'unbekannte Familie: Orca-Standard (fdm_filament_common)');
  assert.deepEqual(orcaMaterialData({type: 'PLA', temperature_vitrification: 52, additional_cooling_fan_speed: 20}), {vitrification: 52, fan: 20});
  assert.deepEqual(orcaMaterialData({type: 'PLA', temperature_vitrification: ''}), {vitrification: 45, fan: 70}, 'leeres Feld = nicht gesetzt');
  assert.deepEqual(orcaMaterialData(undefined), {vitrification: 100, fan: 0});
});

test('Werkzeugausdruck: ein Werkzeug direkt, mehrere als Auswahl nach dem Index', () => {
  assert.equal(perTool('initial_extruder', [45]), '45');
  assert.equal(perTool('i', [45, 70, 110]), '(i == 0 ? 45 : (i == 1 ? 70 : 110))');
});

test('Markierungen werden aus den tatsächlichen Materialien berechnet', () => {
  const materials = [{type: 'PLA'}, {type: 'ABS'}];
  const text = 'A @orca:temperature_vitrification[initial_extruder]@ B @orca:additional_cooling_fan_speed[next_extruder]@ C {if @orca:min_vitrification_temperature@ <= 50}x{endif}';
  const {text: out, problems} = resolveOrcaTokens(text, {materials, values: {}});
  assert.deepEqual(problems, []);
  assert.match(out, /A \(initial_extruder == 0 \? 45 : 110\) B \(next_extruder == 0 \? 70 : 0\) C/);
  assert.match(out, /min\(\(is_extruder_used\[0\] \? 45 : 9999\), \(is_extruder_used\[1\] \? 110 : 9999\)\)/);
  assert.ok(!out.includes('@orca'));
  const nested = resolveOrcaTokens('@orca:temperature_vitrification[(a % 2 == 0 ? min(a + a, 63) : max(a - 1, 0))]@', {materials, values: {}});
  assert.match(nested.text, /^\(\(a % 2 == 0 \? min\(a \+ a, 63\) : max\(a - 1, 0\)\) == 0 \? 45 : 110\)$/, 'verschachtelte Klammern im Index bleiben erhalten');
});

test('Außenwand-Volumenstrom: Wandgeschwindigkeit mal Linienquerschnitt, begrenzt durch das Material', () => {
  const values = {external_perimeter_speed: 45, layer_height: 0.2, nozzle_diameter: 0.4, filament_max_volumetric_speed: 12};
  assert.equal(wallWidth(values), 0.45, 'Automatik: 1,125 × Düse');
  assert.equal(wallWidth({...values, external_perimeter_extrusion_width: 0.5}), 0.5);
  assert.equal(wallWidth({...values, external_perimeter_extrusion_width: {value: 125, is_percent: true}}), 0.5);
  const flow = 45 * mm3PerMm(0.45, 0.2);
  assert.equal(outerWallVolumetricSpeed(values), +flow.toFixed(3));
  assert.equal(outerWallVolumetricSpeed({...values, filament_max_volumetric_speed: 2}), 2, 'Materialgrenze greift');
  assert.equal(outerWallVolumetricSpeed({layer_height: 0.2}), null, 'ohne Geschwindigkeit keine Zahl');
  const done = resolveOrcaTokens('F{@orca:outer_wall_volumetric_speed@/(0.3*0.5)*60}', {materials: [{}], values});
  assert.match(done.text, /^F\{3\.66\d?\/\(0\.3\*0\.5\)\*60\}$/);
  assert.match(resolveOrcaTokens('@orca:outer_wall_volumetric_speed@', {materials: [{}], values: {}}).problems[0], /Außenwandgeschwindigkeit/);
});

test('Fehlende Angaben und unbekannte Markierungen werden gemeldet, nie geraten', () => {
  assert.match(resolveOrcaTokens('@orca:min_vitrification_temperature@', {materials: [], values: {}}).problems[0], /Material/);
  assert.match(resolveOrcaTokens('@orca:gibtesnicht@', {materials: [{}], values: {}}).problems[0], /Unbekannte Orca-Markierung/);
});

test('Skripte der Druckereinstellungen werden ersetzt', () => {
  const config = {configuration: {printer_settings: {start_gcode: 'M104 S@orca:min_vitrification_temperature@', end_gcode: 'M84'}}};
  assert.deepEqual(resolveScripts(config, {materials: [{type: 'PLA'}], values: {}}), []);
  assert.equal(config.configuration.printer_settings.start_gcode, 'M104 S45');
  assert.equal(config.configuration.printer_settings.end_gcode, 'M84');
});

test('Übersetzung: Namen, Listen mit Index, Druckvorsteuerung, Markierungen', () => {
  const known = prusaScriptNames(engineKeys);
  const t = (text, ctx = {}) => translateOrcaScript(text, known, ctx);
  assert.equal(t('M104 S[nozzle_temperature_initial_layer]').text, 'M104 S[first_layer_temperature]');
  assert.equal(t('M190 S{first_layer_bed_temperature}').text, 'M190 S{first_layer_bed_temperature[initial_extruder]}', 'Orca schreibt Listenwerte ohne Index');
  assert.equal(t('{if size(filament_type) > 1}x{endif}').text, '{if size(filament_type) > 1}x{endif}', 'size() braucht die ganze Liste');
  assert.equal(t('{printable_height}').text, '{max_print_height}');
  assert.equal(t('{if (a>1)||(b>1)}x{endif}').text.includes('||'), true);
  // Druckvorsteuerung: Orca-Wert K -> pressure_advance_value, Schalter -> Auswahl der Engine
  const pa = t('SET_PRESSURE_ADVANCE ADVANCE=[pressure_advance]\n{if enable_pressure_advance[initial_extruder] == "true"}x{endif}\nM900 K{pressure_advance[0]}').text;
  assert.match(pa, /ADVANCE=\{pressure_advance_value\[initial_extruder\]\}/);
  assert.match(pa, /\{if \(pressure_advance\[initial_extruder\] != "disabled" \? "true" : "false"\) == "true"\}/);
  assert.match(pa, /K\{pressure_advance_value\[0\]\}/);
  assert.equal(t('F{outer_wall_volumetric_speed}').text, 'F{@orca:outer_wall_volumetric_speed@}');
  assert.equal(t('{temperature_vitrification[initial_extruder]}').text, '{@orca:temperature_vitrification[initial_extruder]@}');
  assert.equal(t('{if min_vitrification_temperature <= 50}x{endif}').unknown.length, 0);
  // Werkzeugwechsel: Größen von Orca (GCode.cpp) aus Daten der Engine
  const flush = t('G1 E{flush_length} F{new_filament_e_feedrate}').text;
  assert.match(flush, /multimaterial_purging \* filament_purge_multiplier\[next_extruder\]/, 'Spülvolumen wie beim Reinigungsturm der Engine');
  assert.match(flush, /max\(.*, 100\)/, 'Orca hebt jede Spülung auf mindestens 100 mm³');
  assert.match(flush, /int\(60 \* filament_max_volumetric_speed\[next_extruder\]/, 'Vorschub in mm/min, abgeschnitten');
  assert.match(t('{old_filament_e_feedrate}').text, /previous_extruder < 0 \? 200/, 'ohne vorheriges Filament 200');
  assert.match(t('{old_filament_temp}').text, /previous_extruder < 0 \? 210/, 'ohne vorheriges Filament 210');
  assert.match(t('{new_filament_temp}').text, /layer_num <= 0 \? first_layer_temperature/, 'erste Schicht: Starttemperatur');
  assert.equal(t('{flush_length_3}').unknown.length, 0);
  assert.match(t('{flush_length_2}').text, /min\(4, round\(.* \/ 135\)\) >= 2/, 'höchstens 4 Teile zu je etwa 135 mm³');
  assert.match(t('{local x = flush_length}').text, /^\{local x = 0 \+ \(/, '„local x = (…)“ scheitert in der Engine');
  assert.equal(t('M104 S[nozzle_temperature_range_high[previous_extruder]]').text, 'M104 S{@orca:nozzle_temperature_range_high[previous_extruder]@}');
  assert.equal(t('{toolchange_count}').text, '{(toolchange_count + 1)}', 'Orca zählt ab 1');
  const cut = {cut: {long_retractions_when_cut: ['(1 == 1)', '(1 == 0)'], retraction_distances_when_cut: [28, 18]}};
  assert.equal(t('{if long_retractions_when_cut[previous_extruder]}E{retraction_distances_when_cut[0]}{endif}', cut).text, '{if (previous_extruder == 0 ? (1 == 1) : (1 == 0))}E{(0 == 0 ? 28 : 18)}{endif}', 'Schnittrückzug: Werte des Herstellerprofils je Extruder');
  // IDEX-Betriebsarten über den Dateinamen werden abgeschaltet
  const idex = t('A\n{if plate_name =~ /.*IDEXMirr.*/}\n  M605 S3 ;IDEX Mirror\n{elsif plate_name =~ /.*IDEXBack.*/}\n  M605 S4\n{endif}\nB');
  assert.equal(idex.text, 'A\nB');
  assert.deepEqual(idex.removed, ['IDEX-Spiegel', 'IDEX-Sicherung']);
  assert.deepEqual(t('{if a =~ /x/}Y{endif}').removed, [], 'andere Bedingungen bleiben');
  assert.equal(ORCA_VARIABLES.nozzle_temperature, 'temperature');
});

test('Katalog: Eignung ist ehrlich – kein Eintrag mit nicht übersetzten Skripten gilt als voll', () => {
  const withScripts = catalog.filter(c => c.scripts);
  assert.ok(withScripts.length >= 110);
  for (const entry of withScripts) {
    assert.ok(entry.compat, `${entry.id}: Eignung fehlt`);
    if (entry.scriptIssues) {
      assert.equal(entry.compat.level, 'eingeschraenkt', `${entry.id}: nicht übersetzte Skripte, aber als voll gemeldet`);
      assert.ok(entry.compat.notes.length > 0);
      for (const key of Object.keys(entry.scriptIssues)) assert.ok(entry.originalScripts?.[key], `${entry.id}: Original von ${key} fehlt`);
    } else {
      assert.ok(Object.values(entry.scripts).every(s => !s.includes('@orca:') || /@orca:(temperature_vitrification|nozzle_temperature_range_high|additional_cooling_fan_speed|min_vitrification_temperature|outer_wall_volumetric_speed)/.test(s)), `${entry.id}: unbekannte Markierung`);
    }
  }
  assert.equal(catalog.find(c => c.id === 'snapmaker-u1').compat.level, 'voll');
  // Die früher eingeschränkten Profile: Skripte übersetzt, Betriebsarten ohne Gegenstück abgeschaltet statt aktivierbar
  for (const id of ['anycubic-kobra-s1-max', 'anycubic-kobra-x', 'creality-sparkx-i7', 'elegoo-centauri-2', 'elegoo-centauri-carbon', 'elegoo-centauri-carbon-2', 'snapmaker-j1']) {
    assert.equal(catalog.find(c => c.id === id).compat.level, 'voll', id);
    assert.equal(catalog.find(c => c.id === id).scriptIssues, undefined, id);
  }
  const j1 = catalog.find(c => c.id === 'snapmaker-j1');
  assert.deepEqual(j1.compat.disabled, ['IDEX-Duplikat', 'IDEX-Spiegel', 'IDEX-Sicherung']);
  assert.ok(!/M605\s+S[234]|IDEX(Dupl|Copy|Mirr|Back)/.test(Object.values(j1.scripts).join(' ')), 'kein Dateiname darf eine IDEX-Betriebsart einschalten');
  assert.ok(catalog.filter(c => c.multiSlot).every(c => c.tools === 1 && c.params.single_extruder_multi_material === true), 'Mehrfarbsysteme: eine Düse, Plätze wählbar');
});

test('Katalog: Klipper heizt nicht selbst vor, Maschinengrenzen nach Herstellerprofil, Versätze passend zur Werkzeuganzahl', () => {
  // Gilt für die aus Orca-Profilen übersetzten Einträge; Profile im Prusa-Format (Prusa, CR-3D) behalten ihre Originalwerte
  for (const entry of catalog.filter(c => c.source?.includes('Originalprofil') && c.params?.use_relative_e_distances !== undefined)) {
    if (entry.fw === 'klipper') assert.equal(entry.params.autoemit_temperature_commands, false, `${entry.id}: Klipper-Skripte heizen selbst`);
    if (entry.fw === 'klipper') assert.equal(entry.params.machine_limits_usage, 'time_estimate_only', entry.id);
    if (entry.params.extruder_offset) assert.equal(entry.params.extruder_offset.length, entry.tools, `${entry.id}: Versätze ≠ Werkzeuge`);
  }
  const emitting = catalog.filter(c => c.source?.includes('Originalprofil') && c.params?.machine_limits_usage === 'emit_to_gcode');
  assert.ok(emitting.length >= 10, 'Profile, die ihre Grenzen in den G-Code schreiben');
  assert.ok(emitting.every(c => c.fw !== 'klipper'));
});

test('Höchsttemperatur: eigener Wert vor Materialart, unbekannte Art wird gemeldet statt geraten', () => {
  assert.equal(orcaRangeHigh({type: 'PLA'}), 240);
  assert.equal(orcaRangeHigh({type: 'abs'}), 280);
  assert.equal(orcaRangeHigh({type: 'PLA', nozzle_temperature_range_high: 255}), 255);
  assert.equal(orcaRangeHigh({type: 'Gibtesnicht'}), undefined);
  const done = resolveOrcaTokens('S@orca:nozzle_temperature_range_high[next_extruder]@', {materials: [{type: 'PLA'}, {type: 'PETG'}], values: {}});
  assert.equal(done.text, 'S(next_extruder == 0 ? 240 : 260)');
  const bad = resolveOrcaTokens('@orca:nozzle_temperature_range_high[i]@', {materials: [{type: 'PLA'}, {type: 'X'}], values: {}});
  assert.match(bad.problems[0], /Werkzeug 2/);
});
