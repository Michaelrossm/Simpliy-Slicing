import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {ORIGINAL_RULES, validateRules, mergeRules, diffRules, describeChanges, activeRules, exportRules, importRules, applyVendorRules} from '../frontend/core/vendor-rules.js';
import {testRules, evaluateMarker} from '../frontend/core/vendor-rules-test.js';
import {resolveMaterialTokens, resolveMaterialScripts} from '../frontend/core/material-variables.js';
import {orcaMaterialData, resolveOrcaTokens} from '../frontend/core/orca-variables.js';

const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/printer-catalog.json', import.meta.url), 'utf8'));
const materials = JSON.parse(fs.readFileSync(new URL('../frontend/cr3d-materials.json', import.meta.url), 'utf8'));
const pla = (() => { const m = materials.find(x => x.id === 'bambu-pla-basic'); return {...m, vars: {...m.vendor.values}}; })();
const clone = v => JSON.parse(JSON.stringify(v));

test('Originalregeln sind gültig und eingefroren (geschützt)', () => {
  assert.deepEqual(validateRules(ORIGINAL_RULES), []);
  assert.ok(Object.isFrozen(ORIGINAL_RULES) && Object.isFrozen(ORIGINAL_RULES.variables) && Object.isFrozen(ORIGINAL_RULES.variables.max_additional_fan.keys));
  assert.throws(() => { 'use strict'; ORIGINAL_RULES.defaults.chamber_temperatures = 99; }, TypeError);
  assert.equal(ORIGINAL_RULES.defaults.chamber_temperatures, 0);
});

test('Regelsprache ist begrenzt: unbekannte Abschnitte, Regelarten, Zeichen und Programmaufrufe werden abgelehnt', () => {
  const bad = patch => validateRules(mergeRules(patch));
  assert.match(bad({variables: {x: {kind: 'eval', code: 'rm -rf'}}})[0], /Regelart/);
  assert.match(validateRules({...clone(ORIGINAL_RULES), skript: 'node x.js'})[0], /Unbekannter Abschnitt/);
  assert.match(bad({substitutions: {foo: 'a; system("x")'}})[0], /Ausdruck/);
  assert.match(bad({substitutions: {foo: '{bar}'}})[0], /Ausdruck/);
  assert.match(bad({substitutions: {foo: '((a)'}})[0], /Klammern/);
  assert.match(bad({defaults: {Groß: 1}})[0], /ungültiger Name/);
  assert.match(bad({defaults: {a: Infinity}})[0], /Zahl/);
  assert.match(bad({variables: {a: {kind: 'alias', of: 'b'}, b: {kind: 'alias', of: 'a'}}}).join(), /zyklus/);
  assert.match(bad({variables: {a: {kind: 'perTool', key: 'x', zeroFallback: ['file:/etc/passwd']}}})[0], /zeroFallback/);
  assert.match(bad({orca: {rangeHigh: {PLA: 9000}}})[0], /Höchsttemperatur/);
});

test('Zusatzzeilen: nur erlaubte Skriptfelder, Zeichen, Temperaturgrenzen; gesperrte Befehle', () => {
  const add = (text, extra = {}) => validateRules(mergeRules({additions: [{id: 'a', script: 'layer_gcode', where: 'end', text, ...extra}]}));
  assert.deepEqual(add('M106 P2 S{max_additional_fan}\nM141 S45'), []);
  assert.match(add('M104 S999')[0], /Düsentemperatur 999/);
  assert.match(add('M140 S200')[0], /Betttemperatur/);
  assert.match(add('M141 S150')[0], /Kammertemperatur/);
  assert.deepEqual(add('M104 S200 ; M104 S999 steht im Kommentar'), [], 'Kommentare werden nicht geprüft');
  assert.match(add('G1 X1 ; ok\nM997')[0], /nicht erlaubt/);
  assert.match(add('G1 X1 `rm`')[0], /unzulässige Zeichen/);
  assert.match(add('G1 X1', {script: 'post_process'})[0], /script/);
  assert.match(add('G1 X1', {where: 'mitte'})[0], /where/);
  assert.match(add('G1 {x')[0], /Klammern/);
  assert.match(add('G1 X1', {condition: 'a; b'})[0], /Bedingung/);
  assert.match(add('')[0], /text/);
});

test('Änderungen werden getrennt als Differenz gespeichert; Zurücksetzen entfernt sie', () => {
  const full = clone(ORIGINAL_RULES);
  full.defaults.chamber_temperatures = 40;
  full.orca.families.PLA.vitrification = 50;
  full.substitutions.meine_variable = 'filament_diameter[0]';
  const diff = diffRules(full);
  assert.deepEqual(Object.keys(diff).sort(), ['defaults', 'orca', 'substitutions']);
  assert.deepEqual(diff.defaults, {chamber_temperatures: 40});
  assert.deepEqual(Object.keys(diff.orca.families), ['PLA']);
  assert.deepEqual(mergeRules(diff).defaults.chamber_temperatures, 40);
  assert.equal(ORIGINAL_RULES.defaults.chamber_temperatures, 0, 'Original bleibt unverändert');
  assert.equal(describeChanges(diff).length, 3);
  assert.deepEqual(diffRules(mergeRules({})), {}, 'ohne Änderung kein Unterschied');
  assert.deepEqual(diffRules(mergeRules(diff)), diff, 'Rundlauf');
});

test('Aktive Regeln: ohne Expertenmodus nur Original; eingeschaltet mit gültigen Änderungen; ungültige werden nie angewendet', () => {
  const override = {defaults: {chamber_temperatures: 40}};
  assert.equal(activeRules({ui: {}, vendor_rules: override}), ORIGINAL_RULES, 'Expertenmodus aus (Standard)');
  assert.equal(activeRules({}), ORIGINAL_RULES);
  assert.equal(activeRules({ui: {expert_rules: true}, vendor_rules: override}).defaults.chamber_temperatures, 40);
  assert.equal(activeRules({ui: {expert_rules: true}, vendor_rules: {variables: {x: {kind: 'eval'}}}}), ORIGINAL_RULES, 'ungültig: Rückfall auf Original');
  assert.equal(activeRules({ui: {expert_rules: true}}), ORIGINAL_RULES);
});

test('Resolver folgt den Regeln: geänderter Standard, neue Variable, geänderte Orca-Tabelle', () => {
  const generic = {name: 'Eigenes', type: 'PLA', settings: {}, vars: {}};
  assert.equal(resolveMaterialTokens('@mat:overall_chamber_temperature@', {materials: [generic]}).text, '0');
  const rules = mergeRules({defaults: {chamber_temperatures: 40}});
  assert.equal(resolveMaterialTokens('@mat:overall_chamber_temperature@', {materials: [generic], rules}).text, '40');
  // neue Variable über bestehende Regelart
  const own = mergeRules({variables: {meine_kammer: {kind: 'maxUsed', keys: ['chamber_temperatures'], label: 'Kammer'}}});
  assert.equal(resolveMaterialTokens('@mat:meine_kammer@', {materials: [{...generic, vars: {chamber_temperatures: 55}}], rules: own}).text, '55');
  assert.deepEqual(resolveMaterialTokens('@mat:meine_kammer@', {materials: [generic], rules: own}), {text: '0', problems: []}, 'Standard 0 ist festgelegt, daher aufgelöst');
  assert.match(resolveMaterialTokens('@mat:meine_kammer@', {materials: [generic]}).problems[0], /Unbekannte Markierung/, 'ohne die eigene Regel: unbekannt');
  // Orca-Tabelle
  assert.equal(orcaMaterialData({type: 'PLA'}).vitrification, 45);
  const orca = mergeRules({orca: {families: {PLA: {vitrification: 50, fan: 70}}}});
  assert.equal(orcaMaterialData({type: 'PLA'}, orca.orca).vitrification, 50);
  assert.equal(resolveOrcaTokens('@orca:min_vitrification_temperature@', {materials: [{type: 'PLA'}], rules: orca}).text, '50');
  assert.equal(resolveOrcaTokens('@orca:min_vitrification_temperature@', {materials: [{type: 'PLA'}]}).text, '45', 'ohne Regeln: Original');
});

test('Variablenzuordnungen und Zusatzzeilen wirken auf Skripte (Bedingung, Position), ohne die Originalfelder zu verlieren', () => {
  const rules = mergeRules({
    substitutions: {mein_durchmesser: 'filament_diameter[0]'},
    additions: [{id: 'luefter', script: 'layer_gcode', where: 'end', condition: 'layer_num == 0', text: 'M106 P2 S100'}, {id: 'vorab', script: 'start_gcode', where: 'start', text: 'M117 Start'}],
  });
  assert.deepEqual(validateRules(rules), []);
  const config = {configuration: {printer_settings: {start_gcode: 'G28\nG1 E{mein_durchmesser}', layer_gcode: 'G92 E0\n', toolchange_gcode: '[mein_durchmesser]'}}};
  assert.deepEqual(applyVendorRules(config, rules), []);
  const s = config.configuration.printer_settings;
  assert.equal(s.start_gcode, 'M117 Start\nG28\nG1 E{(filament_diameter[0])}');
  assert.equal(s.layer_gcode, 'G92 E0\n{if layer_num == 0}\nM106 P2 S100\n{endif}\n');
  assert.equal(s.toolchange_gcode, '{filament_diameter[0]}');
  const off = applyVendorRules({configuration: {printer_settings: {start_gcode: 'G28'}}}, ORIGINAL_RULES);
  assert.deepEqual(off, [], 'Originalregeln: keine Änderung');
  const untouched = {configuration: {printer_settings: {start_gcode: 'G28\n'}}};
  applyVendorRules(untouched, ORIGINAL_RULES);
  assert.equal(untouched.configuration.printer_settings.start_gcode, 'G28\n');
});

test('Regeltest gegen alle Katalog-Druckerprofile mit Markierungen: Originalregeln bestehen, kaputte Regeln werden gefunden', () => {
  const mats = [pla];
  const ok = testRules(ORIGINAL_RULES, {catalog, materials: mats});
  assert.equal(ok.errors.length, 0);
  assert.ok(ok.checked >= 10, `nur ${ok.checked} Profile geprüft`);
  assert.deepEqual(ok.problems, []);
  assert.ok(ok.ok);
  // Regel entfernt/ersetzt -> Problem wird gemeldet
  const broken = clone(ORIGINAL_RULES);
  delete broken.variables.overall_chamber_temperature;
  delete broken.variables.chamber_temperature;
  const r = testRules(broken, {catalog, materials: mats});
  assert.equal(r.ok, false);
  assert.ok(r.problems.some(p => /Unbekannte Markierung/.test(p)));
  const invalid = clone(ORIGINAL_RULES); invalid.variables.x = {kind: 'eval'};
  assert.equal(testRules(invalid, {catalog, materials: mats}).errors.length > 0, true);
});

test('Markierung testen und Export/Import mit Prüfung', () => {
  const r = evaluateMarker('@mat:overall_chamber_temperature@ @orca:min_vitrification_temperature@', ORIGINAL_RULES, pla);
  assert.deepEqual(r.problems, []);
  assert.equal(r.text, `${pla.vars.chamber_temperatures} ${pla.vars.temperature_vitrification}`);
  assert.match(evaluateMarker('@mat:gibt_es_nicht@', ORIGINAL_RULES, pla).problems[0], /Unbekannte Markierung/);
  const change = {defaults: {chamber_temperatures: 40}};
  const file = exportRules(change);
  assert.equal(file.format, 'SimpliyVendorRules');
  assert.deepEqual(importRules(JSON.parse(JSON.stringify(file))).changes, change);
  assert.match(importRules({format: 'Anderes'}).errors[0], /Keine/);
  assert.match(importRules({format: 'SimpliyVendorRules', version: 9, changes: {}}).errors[0], /Regelversion/);
  assert.ok(importRules({format: 'SimpliyVendorRules', version: 1, changes: {variables: {x: {kind: 'eval'}}}}).errors.length, 'ungültige Importe werden abgelehnt');
});

test('Alle Skript-Markierungen im Katalog haben eine Regel (Orca-Marken ausgenommen)', () => {
  for (const entry of catalog) {
    for (const text of Object.values(entry.scripts || {})) {
      for (const m of String(text).matchAll(/@mat:([a-z_]+)/g)) assert.ok(ORIGINAL_RULES.variables[m[1]], `${entry.id}: keine Regel für ${m[1]}`);
    }
  }
});

test('Auflösen der Skripte eines Auftrags mit Regeln bleibt unverändert, solange der Expertenmodus aus ist', () => {
  const config = {configuration: {printer_settings: {start_gcode: 'M141 S@mat:overall_chamber_temperature@'}}};
  assert.deepEqual(resolveMaterialScripts(config, {materials: [pla], rules: activeRules({ui: {}, vendor_rules: {defaults: {chamber_temperatures: 99}}})}), []);
  assert.equal(config.configuration.printer_settings.start_gcode, `M141 S${pla.vars.chamber_temperatures}`);
});

test('Oberfläche: Expertenmodus standardmäßig aus mit deutlicher Warnung; eingeschaltet mit Zurücksetzen, Export, Test und geschützten Originalregeln', async () => {
  const {renderExpert} = await import('../frontend/ui/expert-rules.js');
  const base = {draft: '{}', message: null, test: null, marker: '@mat:x@', markerMaterial: '', materials: [], busy: false};
  const off = renderExpert({...base, state: {ui: {}}});
  assert.match(off, /fehlerhaften G-Code/);
  assert.match(off, /Drucker beschädigen/);
  assert.match(off, /Expertenmodus einschalten/);
  assert.doesNotMatch(off, /data-expert-draft/, 'ausgeschaltet gibt es keinen Editor');
  const on = renderExpert({...base, state: {ui: {expert_rules: true}, vendor_rules: {defaults: {chamber_temperatures: 40}}}});
  for (const part of ['data-expert-draft', 'expert-validate', 'expert-test', 'expert-apply', 'expert-reset-all', 'expert-reset-section', 'expert-export', 'expert-import', 'Originalregeln (geschützt']) assert.ok(on.includes(part), part);
  assert.match(on, /Standardwert „chamber_temperatures“/);
  assert.match(on, /expert-toggle">Expertenmodus ausschalten/);
});

test('Zuordnungen gelten auch in den eingefügten Zusatzzeilen (Reihenfolge: erst einfügen, dann zuordnen)', () => {
  const rules = mergeRules({substitutions: {mein_fluss: 'filament_max_volumetric_speed[0]'}, additions: [{id: 'a', script: 'start_gcode', where: 'start', text: 'M117 Fluss {mein_fluss}'}]});
  const config = {configuration: {printer_settings: {start_gcode: 'G28\n'}}};
  applyVendorRules(config, rules);
  assert.equal(config.configuration.printer_settings.start_gcode, 'M117 Fluss {(filament_max_volumetric_speed[0])}\nG28\n');
});

test('Sicherheitsprüfungen bleiben mit aktiven Expertenregeln wirksam: externe Skripte (post_process) bleiben gesperrt, Regeln können keine Konfigurationswerte setzen', async () => {
  const {buildJob} = await import('../frontend/core/print-job.js');
  const specs = JSON.parse(fs.readFileSync(new URL('../frontend/engine-catalog.json', import.meta.url), 'utf8'));
  const byKey = new Map(specs.map(s => [s.key, s]));
  const base = {configuration: {print_settings: {post_process: []}, printer_settings: {bed_shape: [[0, 0], [200, 0], [200, 200], [0, 200]], max_print_height: 200}, filament_settings: {}, toolprint_settings: {}}, preset: {hw_config: {tools: {}}}};
  const expert = mergeRules({additions: [{id: 'a', script: 'start_gcode', where: 'start', text: 'M117 hallo'}], substitutions: {x: 'layer_num'}});
  for (const rules of [ORIGINAL_RULES, expert]) {
    const built = buildJob({base, values: {post_process: ['evil.exe']}, byKey, models: [], meshes: new Map(), rules});
    assert.ok(built.problems.some(p => /post_process|Externe Skripte/.test(p)), `Sperre wirkt mit ${rules === expert ? 'Expertenregeln' : 'Originalregeln'}: ${built.problems.join(' | ')}`);
  }
  // Zusatzzeilen, die eine Sperre umgehen wollten, werden schon bei der Prüfung abgelehnt
  assert.match(validateRules(mergeRules({additions: [{id: 'b', script: 'end_gcode', where: 'end', text: 'M104 S999'}]}))[0], /Düsentemperatur/);
  assert.match(validateRules(mergeRules({additions: [{id: 'c', script: 'end_gcode', where: 'end', text: '; post_process = evil'}]}))[0], /nicht erlaubt/, 'auch im Kommentar: Befehl nicht erlaubt');
});
