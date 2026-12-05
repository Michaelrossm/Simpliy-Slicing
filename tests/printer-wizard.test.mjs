import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../frontend/core/profiles.js';
import {circleShape, roundBed, filterCatalog, initialAnswers, validateStep, freeName, printerFromAnswers, limitedProblem, setupSettings, STEPS} from '../frontend/core/printer-setup.js';
import {renderWizard, wizardFoot} from '../frontend/ui/printer-wizard.js';
import {createWizardActions, needsFirstRun} from '../frontend/actions/wizard.js';

const CATALOG = JSON.parse(fs.readFileSync(new URL('../frontend/printer-catalog.json', import.meta.url), 'utf8'));
const byKey = new Map([...['start_gcode', 'end_gcode', 'layer_gcode', 'before_layer_gcode', 'toolchange_gcode', 'pause_print_gcode', 'template_custom_gcode', 'use_relative_e_distances', 'autoemit_temperature_commands'].map(k => [k, {box: 'printer'}]), ['machine_max_acceleration_x', {box: 'printer'}], ['extruder_offset', {box: 'printer'}], ['retract_length', {box: 'print'}], ['bed_shape', {box: 'printer'}], ['nozzle_diameter', {box: 'printer'}], ['gcode_flavor', {box: 'printer'}], ['max_print_height', {box: 'printer'}]]);
const deps = (extra = {}) => ({makePrinter: P.makePrinter, base: {bed_shape: '0x0', gcode_flavor: 'reprap'}, byKey, taken: [], names: [], neutralSkeleton: P.neutralSkeleton, ...extra});

test('Katalog: Prusa MK4 und CR-3D I655-IDEX liefern Bauraum, Firmware, Werkzeuge und Verbindungsart', () => {
  const mk4 = initialAnswers(CATALOG.find(c => c.id === 'prusa30-prusa-mk4'));
  assert.equal(mk4.name, 'Prusa MK4');
  assert.deepEqual([mk4.x, mk4.y, mk4.z, mk4.tools], [250, 210, 220, 1]);
  assert.equal(mk4.host, 'prusalink');
  const cr = initialAnswers(CATALOG.find(c => c.id === 'cr3d-i655-idex'));
  assert.equal(cr.name, 'CR-3D I655-IDEX');
  assert.deepEqual([cr.x, cr.y, cr.z, cr.tools, cr.fw], [590, 490, 500, 2, 'klipper']);
  assert.equal(cr.host, 'moonraker');
});

test('Katalog: Umfang, Quellen und Suche', () => {
  assert.ok(CATALOG.length >= 40, `nur ${CATALOG.length} Drucker`);
  assert.ok(CATALOG.filter(c => c.maker === 'CR-3D').length >= 10);
  assert.ok(CATALOG.every(c => c.x > 0 && c.y > 0 && c.z > 0 && c.tools >= 1 && c.id && c.model));
  assert.equal(new Set(CATALOG.map(c => c.id)).size, CATALOG.length, 'doppelte IDs');
  assert.ok(filterCatalog(CATALOG, 'mk4').every(c => /mk4/i.test(c.model)));
  assert.ok(filterCatalog(CATALOG, 'xl 5t').some(c => c.model === 'Prusa XL+ 5T'));
  assert.ok(filterCatalog(CATALOG, 'i655').length === 2);
  assert.ok(filterCatalog(CATALOG, '', 'CR-3D').every(c => c.maker === 'CR-3D'));
  assert.equal(filterCatalog(CATALOG, 'gibtesnicht').length, 0);
});

test('Prüfung der Schritte meldet falsche Eingaben', () => {
  const a = {...initialAnswers(), name: 'Test'};
  assert.match(validateStep(0, {...a, name: '  '}), /Druckernamen/);
  assert.match(validateStep(1, {...a, x: 0}), /Breite/);
  assert.match(validateStep(1, {...a, z: 5000}), /Höhe/);
  assert.match(validateStep(2, {...a, nozzle: 3}), /Düsendurchmesser/);
  assert.match(validateStep(2, {...a, tools: 9}), /Werkzeuge/);
  assert.match(validateStep(4, {...a, connect: true, address: ' '}), /Adresse/);
  for (let i = 0; i < 5; i++) assert.equal(validateStep(i, a), '');
});

test('freeName hängt bei Doppelung eine Zahl an', () => {
  assert.equal(freeName('Mein Drucker', ['mein drucker']), 'Mein Drucker (2)');
  assert.equal(freeName('', []), 'Neuer Drucker');
});

test('Drucker entsteht mit Bauraum, Düse, Firmware und Verbindung', () => {
  const a = {...initialAnswers(CATALOG.find(c => c.id === 'prusa30-prusa-mk4')), connect: true, address: ' 192.168.1.5 ', tools: 2};
  const p = printerFromAnswers(a, deps());
  assert.equal(p.name, 'Prusa MK4');
  assert.equal(p.settings.bed_shape, '0x0, 250x0, 250x210, 0x210');
  assert.equal(p.settings.max_print_height, 220);
  assert.equal(p.settings.nozzle_diameter, 0.4);
  assert.equal(p.settings.gcode_flavor, 'marlin2');
  assert.equal(p.host_type, 'prusalink');
  assert.equal(p.web_url, '192.168.1.5');
  assert.equal(p.engine.tools, 2);
  const offline = printerFromAnswers({...a, connect: false}, deps());
  assert.equal(offline.web_url, '');
});

test('Darstellung: Alle Schritte rendern, Eingaben werden maskiert', () => {
  const answers = {...initialAnswers(), name: '<b>x</b>', connect: true};
  for (let step = 0; step < STEPS.length; step++) {
    const html = renderWizard({step, answers, first: step === 0, error: 'Fehler <u>', test: null, catalog: CATALOG, query: '<u>', maker: ''});
    assert.ok(!html.includes('<b>x</b>') && !html.includes('<u>'), `Schritt ${step} maskiert nicht`);
  }
  assert.match(wizardFoot({step: 0, first: true}), /wizard-skip/);
  assert.match(wizardFoot({step: 5, first: false}), /wizard-finish/);
  assert.doesNotMatch(wizardFoot({step: 0, first: false}), /wizard-back/);
});

function world() {
  const calls = {modal: '', active: '', notes: [], renders: 0, secrets: {}};
  const state = {printers: [{id: 'demo-printer', name: 'Demo'}], ui: {}};
  const env = {
    state, baseFlat: {}, catalogByKey: byKey, id: () => 'x', notify: m => calls.notes.push(m), render: () => { calls.renders++; }, update: () => {},
    openModal: n => { calls.modal = n; }, closeModal: () => { calls.modal = ''; }, shell: (...a) => a.join('|'),
    invoke: async () => 'ok', fetchJson: async () => CATALOG, features: {setPrinterSecret: (id, v) => { calls.secrets[id] = v; }},
    activatePrinter: async id => { calls.active = id; },
  };
  return {env, state, calls};
}

test('Ersteinrichtung nur ohne eigenen Drucker und ohne Abschluss', () => {
  assert.equal(needsFirstRun({printers: [{id: 'demo-printer'}], ui: {}}), true);
  assert.equal(needsFirstRun({printers: [{id: 'demo-printer'}], ui: {setup_done: true}}), false);
  assert.equal(needsFirstRun({printers: [{id: 'demo-printer'}, {id: 'p2'}], ui: {}}), false);
});

test('Ablauf: wählen, Weiter mit Prüfung, Anlegen aktiviert den Drucker', async () => {
  const {env, state, calls} = world();
  const wiz = createWizardActions(env);
  await wiz.start({first: true});
  assert.equal(calls.modal, 'wizard');
  wiz.model.answers.name = '';
  wiz.actions['wizard-next']();
  assert.equal(wiz.model.step, 0);
  assert.ok(wiz.model.error);
  wiz.actions['wizard-pick']({el: {dataset: {id: 'cr3d-fieldrack'}}});
  assert.equal(wiz.model.answers.name, 'CR-3D FieldRACK');
  for (let i = 0; i < 5; i++) wiz.actions['wizard-next']();
  assert.equal(wiz.model.step, 5);
  wiz.actions['wizard-back']();
  wiz.actions['wizard-next']();
  await wiz.actions['wizard-finish']();
  assert.equal(state.printers.length, 2);
  assert.equal(calls.active, state.printers[1].id);
  assert.equal(state.ui.setup_done, true);
  assert.equal(calls.modal, '');
});

test('Eingaben werden übernommen, Firmwarewechsel setzt die Verbindungsart, „Später“ merkt sich das Überspringen', async () => {
  const {env, state, calls} = world();
  const wiz = createWizardActions(env);
  await wiz.start({first: true});
  assert.equal(wiz.change({dataset: {wiz: 'x'}, value: '300,5', type: 'number'}), true);
  assert.equal(wiz.model.answers.x, 300.5);
  wiz.change({dataset: {wiz: 'fw'}, value: 'klipper', type: 'select-one'});
  assert.equal(wiz.model.answers.host, 'moonraker');
  assert.equal(wiz.change({dataset: {other: '1'}}), false);
  wiz.actions['wizard-skip']();
  assert.equal(state.ui.setup_done, true);
  assert.equal(calls.modal, '');
});

test('Anlegen ohne bereite Engine meldet das im Dialog', async () => {
  const {env, state} = world();
  env.baseFlat = null;
  const wiz = createWizardActions(env);
  wiz.start();
  wiz.model.answers.name = 'Test';
  await wiz.actions['wizard-finish']();
  assert.match(wiz.model.error, /Engine/);
  assert.equal(state.printers.length, 1);
});

test('Manueller Start über „Einrichtung“ zeigt den Willkommenstext auch mit vorhandenen Druckern', async () => {
  const {env, state, calls} = world();
  state.printers.push({id: 'eigener', name: 'Eigener'});
  const wiz = createWizardActions(env);
  await wiz.actions['wizard-start']();
  assert.equal(calls.modal, 'wizard');
  assert.equal(wiz.model.first, true);
  assert.match(renderWizard(wiz.model), /Willkommen/);
});

test('Nicht rechteckiger Bettursprung aus dem Katalog bleibt erhalten, bis Maße geändert werden', () => {
  const entry = {id: 'x', maker: 'Test', model: 'Mittig', fw: 'marlin2', x: 200, y: 200, z: 200, nozzle: 0.4, tools: 1, shape: '-100x-100, 100x-100, 100x100, -100x100'};
  const a = initialAnswers(entry);
  assert.equal(printerFromAnswers(a, deps()).settings.bed_shape, entry.shape);
  assert.equal(printerFromAnswers({...a, x: 210}, deps()).settings.bed_shape, '0x0, 210x0, 210x200, 0x200');
});

test('Mehrere Werkzeuge: Werkzeuganzahl wird übernommen und der Drucker aktiv', async () => {
  const {env, state, calls} = world();
  const wiz = createWizardActions(env);
  await wiz.start({first: true});
  wiz.actions['wizard-pick']({el: {dataset: {id: 'cr3d-i655-idex'}}});
  for (let i = 0; i < 5; i++) wiz.actions['wizard-next']();
  await wiz.actions['wizard-finish']();
  const printer = state.printers.at(-1);
  assert.equal(printer.engine.tools, 2);
  assert.equal(printer.settings.nozzle_diameter, 0.6);
  assert.equal(printer.settings.max_print_height, 500);
  assert.equal(printer.settings.gcode_flavor, 'klipper');
  assert.equal(calls.active, printer.id);
});

test('Düse bleibt eine Zahl, auch bei mehreren Werkzeugen', () => {
  const a = {...initialAnswers(CATALOG.find(c => c.id === 'prusa30-prusa-mk4'))};
  const p = printerFromAnswers(a, deps());
  assert.equal(p.settings.nozzle_diameter, 0.4);
});

test('Weitere Hersteller: Creality, Anycubic, Elegoo und Snapmaker mit Bauraum, Werkzeugen und Originalwerten', () => {
  const makers = new Set(CATALOG.map(c => c.maker));
  for (const maker of ['Creality', 'Anycubic', 'Elegoo', 'Snapmaker', 'Prusa Research', 'CR-3D']) assert.ok(makers.has(maker), maker);
  assert.ok(CATALOG.length >= 140, `nur ${CATALOG.length} Drucker`);
  const u1 = CATALOG.find(c => c.id === 'snapmaker-u1');
  assert.ok(u1, 'Snapmaker U1 fehlt');
  assert.deepEqual([u1.tools, u1.fw, u1.host], [4, 'klipper', 'moonraker']);
  assert.ok(u1.params.machine_max_acceleration_x.length === 2 && u1.params.extruder_offset.length === 4);
  assert.equal(CATALOG.find(c => c.id === 'creality-ender-3-v2').x, 220);
  assert.ok(CATALOG.find(c => c.maker === 'Elegoo' && c.model === 'Neptune 4'), 'Elegoo Neptune 4');
  assert.ok(CATALOG.find(c => c.maker === 'Anycubic' && /Kobra/.test(c.model)));
  assert.ok(filterCatalog(CATALOG, 'u1').some(c => c.id === 'snapmaker-u1'));
});

test('Originalwerte werden übernommen, aber nur in Felder des Druckerkastens', () => {
  const u1 = CATALOG.find(c => c.id === 'snapmaker-u1');
  const a = initialAnswers(u1);
  assert.equal(a.name, 'Snapmaker U1');
  const p = printerFromAnswers({...a, params: {...a.params, retract_length: 99}}, deps());
  assert.deepEqual(p.settings.machine_max_acceleration_x, u1.params.machine_max_acceleration_x);
  assert.equal(p.settings.retract_length, undefined, 'Fremdfelder werden nicht geschrieben');
  assert.equal(p.settings.extruder_offset.length, 4);
  assert.equal(p.settings.bed_shape, u1.shape, 'Bettform mit Versatz bleibt erhalten');
  assert.equal(p.engine.tools, 4);
  const fewer = printerFromAnswers({...a, tools: 2}, deps());
  assert.equal(fewer.settings.extruder_offset, undefined, 'bei geänderter Werkzeuganzahl passt der Versatz nicht mehr');
  assert.ok(fewer.settings.machine_max_acceleration_x, 'übrige Maschinenwerte bleiben');
  assert.match(renderWizard({step: 5, answers: a, first: false, error: '', test: null, catalog: CATALOG, query: '', maker: ''}), /Maschinenwerte aus dem Originalprofil/);
});

test('Herstellerskripte, Rückzug und Eignung werden mit dem Drucker übernommen', () => {
  const u1 = CATALOG.find(c => c.id === 'snapmaker-u1');
  const a = initialAnswers(u1);
  const p = printerFromAnswers(a, deps());
  assert.ok(p.settings.start_gcode.includes('PRINT_START'), 'Startcode des Herstellers');
  assert.ok(p.settings.end_gcode.includes('PRINT_END'));
  assert.ok(p.settings.layer_gcode.includes('SET_PRINT_STATS_INFO'));
  assert.equal(p.settings.autoemit_temperature_commands, false, 'Klipper: das Makro heizt');
  assert.deepEqual(p.compat, {level: 'voll', notes: []});
  assert.equal(p.process_defaults.retract_length, 1.5, 'Rückzug des Herstellers');
  assert.equal(p.process_defaults.retract_length_toolchange, 10);
  assert.equal(p.process_defaults.retract_lift, 0.4);
});

test('Nur eingeschränkt übernommene Profile müssen ausdrücklich bestätigt werden', async () => {
  // Der Katalog enthält zurzeit keinen eingeschränkten Eintrag mehr; der Mechanismus bleibt für künftige Profile und wird mit einem
  // künstlichen Eintrag geprüft (wird danach wieder entfernt).
  const entry = {...CATALOG.find(c => c.id === 'snapmaker-u1'), id: 'test-eingeschraenkt', model: 'Testdrucker', compat: {level: 'eingeschraenkt', notes: ['Testhinweis']}};
  CATALOG.push(entry);
  try {
  const a = initialAnswers(entry);
  assert.match(limitedProblem(a), /eingeschränkt/);
  assert.equal(limitedProblem({...a, ackLimited: true}), '');
  assert.equal(limitedProblem(initialAnswers(CATALOG.find(c => c.id === 'snapmaker-u1'))), '');
  const {env, state} = world();
  const wiz = createWizardActions(env);
  await wiz.start({first: true});
  wiz.actions['wizard-pick']({el: {dataset: {id: entry.id}}});
  for (let i = 0; i < 5; i++) wiz.actions['wizard-next']();
  await wiz.actions['wizard-finish']();
  assert.match(wiz.model.error, /eingeschränkt/);
  assert.equal(state.printers.length, 1, 'ohne Bestätigung kein neuer Drucker');
  assert.match(renderWizard({step: 5, answers: wiz.model.answers, first: false, error: '', test: null, catalog: CATALOG, query: '', maker: ''}), /Nur eingeschränkt übernommen/);
  wiz.change({dataset: {wiz: 'ackLimited'}, type: 'checkbox', checked: true});
  await wiz.actions['wizard-finish']();
  assert.equal(state.printers.length, 2);
  assert.equal(state.printers.at(-1).compat.level, 'eingeschraenkt');
  assert.ok(state.printers.at(-1).compat.notes.length > 0);
  } finally { CATALOG.splice(CATALOG.indexOf(entry), 1); }
});

test('Düsen je Werkzeug und Rückzugsvorgaben werden erhalten', async () => {
  const mixed = {id: 'x', maker: 'T', model: 'Mix', fw: 'klipper', x: 200, y: 200, z: 200, nozzle: 0.4, tools: 2, toolNozzles: [0.4, 0.6], process: {retract_length: 1.2}, scripts: {start_gcode: 'G28'}};
  const a = initialAnswers(mixed);
  assert.equal(setupSettings(a).nozzle_diameter, '0.4; 0.6');
  assert.equal(setupSettings({...a, nozzle: 0.8}).nozzle_diameter, 0.8, 'geänderte Düse gilt für alle');
  assert.equal(setupSettings({...a, tools: 1}).nozzle_diameter, 0.4);
  const applied = [];
  const {env, state} = world();
  env.applyProcessDefaults = (values, label) => applied.push([values, label]);
  const wiz = createWizardActions({...env, state});
  wiz.model.catalog = [mixed];
  await wiz.start({});
  wiz.model.catalog = [mixed];
  wiz.actions['wizard-pick']({el: {dataset: {id: 'x'}}});
  for (let i = 0; i < 5; i++) wiz.actions['wizard-next']();
  await wiz.actions['wizard-finish']();
  assert.deepEqual(applied, [[{retract_length: 1.2}, 'T Mix']]);
  assert.equal(state.printers.at(-1).settings.start_gcode, 'G28');
});

test('Rundes Bett (Delta): Kreis mit Nullpunkt in der Mitte oder in der Ecke, Erkennung im Katalog', () => {
  const centered = circleShape(200, true, 8).split(', ');
  assert.equal(centered.length, 8);
  assert.equal(centered[0], '100x0');
  assert.equal(centered[2], '0x100');
  assert.equal(circleShape(200, false, 8).split(', ')[4], '0x100', 'Ecke als Nullpunkt: Mitte bei (100, 100)');
  assert.deepEqual(roundBed(circleShape(240, true)), {diameter: 240, centered: true});
  assert.deepEqual(roundBed(circleShape(240, false)), {diameter: 240, centered: false});
  assert.equal(roundBed('0x0, 200x0, 200x200, 0x200'), null, 'Rechteck ist nicht rund');
  const a = {...initialAnswers(null), bedKind: 'round', x: 180, y: 180, z: 250, name: 'Delta'};
  assert.equal(validateStep(1, a), '');
  assert.match(validateStep(1, {...a, x: 0}), /Durchmesser/);
  const shape = setupSettings(a).bed_shape;
  assert.equal(roundBed(shape).diameter, 180);
  assert.equal(setupSettings({...a, originCenter: false}).bed_shape.split(', ')[0], '180x90');
  const html = renderWizard({step: 1, answers: a, first: false, error: '', test: null, catalog: CATALOG, query: '', maker: ''});
  assert.match(html, /Rund \(Delta\)/);
  assert.match(html, /Durchmesser/);
  assert.match(html, /border-radius:50%/);
  assert.doesNotMatch(html, /Tiefe \(Y\)/);
});

test('Startseite der Einrichtung: Drucker einrichten, verwalten, Prusa-Engine', async () => {
  const engine = {state: {engine_path: '', ui: {}}, engineList: {releases: [{version: '3.0.0-alpha15', url: 'u', tested: true, size: 1048576, installed: false}]}, busy: ''};
  const base = {step: 0, answers: initialAnswers(null), first: false, error: '', test: null, catalog: CATALOG, query: '', maker: '', engine, printerCount: 2};
  const hub = renderWizard({...base, view: 'hub'});
  assert.match(hub, /data-action="wizard-view" data-view="wizard"/);
  assert.match(hub, /data-action="open-printers"/);
  assert.match(hub, /data-action="wizard-view" data-view="engine"/);
  assert.match(hub, /Fehlt noch/);
  assert.match(renderWizard({...base, view: 'hub', engine: {...engine, state: {engine_path: 'C:/x', ui: {}}}}), /Installiert/);
  const page = renderWizard({...base, view: 'engine'});
  assert.match(page, /data-action="install-engine"/);
  assert.match(wizardFoot({...base, view: 'engine'}), /Zurück zur Startseite/);
  assert.match(wizardFoot({...base, view: 'hub'}), /Schließen/);
  assert.match(wizardFoot({...base, view: 'wizard'}), /Startseite/);
  // Ablauf: Startseite -> Einrichtung -> zurück
  const {env} = world();
  const wiz = createWizardActions(env);
  await wiz.actions['wizard-start']();
  assert.equal(wiz.model.view, 'hub');
  wiz.actions['wizard-view']({el: {dataset: {view: 'wizard'}}});
  assert.equal(wiz.model.view, 'wizard');
  await wiz.actions['new-printer']();
  assert.equal(wiz.model.view, 'wizard', 'neuer Drucker öffnet direkt den Assistenten');
});

test('Druckerverwaltung: Materialien gruppiert, durchsuchbar, mit Zugang zur Materialdatenbank', async () => {
  const {renderPrinterManager} = await import('../frontend/ui/profile-ui.js');
  const materials = [{id: 'a', name: 'Prusament PLA', type: 'PLA', manufacturer: 'Prusa'}, {id: 'b', name: 'CR-3D PETG', type: 'PETG'}, {id: 'c', name: 'Nylon X', type: 'PA'}];
  const printer = {id: 'p', name: 'P', settings: {}, qualities: [], materials: ['a', 'b', 'c'], disabled_materials: ['b', 'c']};
  const html = renderPrinterManager({printers: [printer], printer, materials, byKey: new Map(), filter: '', matFilter: '', tools: 1});
  assert.match(html, /1 aktiv · 3 zugeordnet/);
  assert.match(html, /Deaktiviert/);
  assert.match(html, /data-action="open-cr3d-materials"/);
  assert.match(html, /<h5>PETG <span>1<\/span>/);
  assert.match(html, /data-action="printer-material-remove" data-id="a"/);
  const byMaker = renderPrinterManager({printers: [printer], printer, materials, byKey: new Map(), matSort: 'manufacturer'});
  assert.match(byMaker, /<h5>Prusa <span>1<\/span>/);
  const filtered = renderPrinterManager({printers: [printer], printer, materials, byKey: new Map(), filter: '', matFilter: 'nylon', tools: 1});
  assert.match(filtered, /Nylon X/);
  assert.doesNotMatch(filtered, /data-printer-material="a"/);
  assert.match(filtered, /data-query="nylon"/);
  assert.match(renderPrinterManager({printers: [{...printer, materials: [], materials_explicit: true}], printer: {...printer, materials: [], materials_explicit: true}, materials, byKey: new Map(), filter: "", matFilter: "", tools: 1}), /Keine Materialien zugeordnet/);
  assert.match(renderPrinterManager({printers: [printer], printer: {...printer, materials: [], materials_explicit: false}, materials, byKey: new Map(), filter: "", matFilter: "", tools: 1}), /data-printer-material="a" checked/);
});

test('Materialfreigabe entfernen betrifft nur den gewählten Drucker', async () => {
  const {createLibraryActions} = await import('../frontend/actions/library.js');
  const state = {filaments: [{id:'a', name:'PLA'}, {id:'b', name:'PETG'}], printers: [{id:'p', name:'P', materials:['a','b'], materials_explicit:true, default_material:'a', material_values:{a:{temperature:200}}}, {id:'q', materials:['a'], materials_explicit:true}]};
  let confirmed = false;
  const actions = createLibraryActions({state, update() {}, confirmRemove: async () => confirmed});
  actions.view.printerEdit = 'p';
  actions.actions['printer-materials-none']({el:{dataset:{query:'PLA'}}});
  assert.deepEqual(state.printers[0].materials, ['a', 'b']);
  assert.deepEqual(state.printers[0].disabled_materials, ['a']);
  const {materialsFor} = await import('../frontend/core/profiles.js');
  assert.deepEqual(materialsFor(state.printers[0], state.filaments).map(m => m.id), ['b']);
  await actions.actions['printer-material-remove']({el:{dataset:{id:'a'}}});
  assert.deepEqual(state.printers[0].materials, ['a', 'b']);
  confirmed = true;
  await actions.actions['printer-material-remove']({el:{dataset:{id:'a'}}});
  assert.deepEqual(state.printers[0].materials, ['b']);
  assert.equal(state.printers[0].material_values.a, undefined);
  assert.deepEqual(state.printers[0].disabled_materials, []);
  assert.equal(state.printers[0].default_material, '');
  assert.deepEqual(state.printers[1].materials, ['a']);
  assert.equal(state.filaments.length, 2);
});

test('Materialliste: Hersteller aus dem Namen, Speichern mit Hersteller, Art und Farbe', async () => {
  const ML = await import('../frontend/core/material-list.js');
  assert.equal(ML.manufacturerFromName('Prusament PLA @PG'), 'Prusament');
  assert.equal(ML.manufacturerFromName('Generic PETG'), 'Generic');
  assert.equal(ML.manufacturerFromName('Fillamentum Extrafill PLA'), 'Fillamentum Extrafill');
  assert.equal(ML.manufacturerFromName('CR-3D+ PETG'), 'CR-3D');
  assert.equal(ML.manufacturerFromName('Mystery'), 'Sonstige');
  const byKey = new Map([['filament_vendor', {box: 'filament'}], ['filament_type', {box: 'filament'}], ['filament_colour', {box: 'filament'}], ['temperature', {box: 'filament'}], ['perimeters', {box: 'print'}]]);
  const values = {filament_vendor: 'Generic', filament_type: ['PETG'], filament_colour: '#12ab34', temperature: [235], perimeters: 3};
  const state = {filaments: []};
  const made = ML.saveToList({state, values, byKey, name: 'Mein PETG'});
  assert.equal(made.created, true);
  assert.deepEqual([made.material.manufacturer, made.material.type, made.material.colour], ['Generic', 'PETG', '#12ab34']);
  assert.equal(made.material.settings.perimeters, undefined, 'nur Filamentwerte');
  assert.deepEqual(made.material.settings.temperature, [235]);
  const again = ML.saveToList({state, values: {...values, temperature: [240], filament_colour: '#ffffff'}, byKey, existing: made.material});
  assert.equal(again.created, false);
  assert.equal(state.filaments.length, 1);
  assert.deepEqual([again.material.settings.temperature, again.material.colour], [[240], '#ffffff']);
});

test('Materialschritt: eigene Materialien und Datenbank, nur angehakte werden freigegeben, nichts ist vorgewählt', async () => {
  const {env, state, calls} = world();
  state.filaments = [{id: 'm1', name: 'Generic PLA', type: 'PLA', settings: {filament_type: 'PLA'}, manufacturer: 'Generic'}, {id: 'm2', name: 'Mein PETG', type: 'PLA', settings: {filament_type: 'PETG'}}];
  const loaded = [];
  env.materialDatabase = async () => [{id: 'prusa:Prusament PLA', name: 'Prusament PLA', manufacturer: 'Prusament'}, {id: 'dup', name: 'Generic PLA', manufacturer: 'Generic'}];
  env.loadDatabaseMaterials = async (ids, printers) => { loaded.push([ids, printers]); };
  const wiz = createWizardActions(env);
  await wiz.start({});
  wiz.actions['wizard-pick']({el: {dataset: {id: 'snapmaker-u1'}}});
  for (let i = 0; i < 3; i++) wiz.actions['wizard-next']();
  await new Promise(r => setTimeout(r, 5));
  assert.equal(wiz.model.step, 3);
  assert.deepEqual(wiz.model.answers.materials, [], 'nichts vorgewählt');
  const items = wiz.model.db.length ? wiz.model.db : [];
  assert.equal(items.length, 2, 'Datenbank geladen');
  const html = renderWizard({...wiz.model, materialItems: [{id: 'm1', name: 'Generic PLA', manufacturer: 'Generic', own: true}, {id: 'prusa:Prusament PLA', name: 'Prusament PLA', manufacturer: 'Prusament'}]});
  assert.match(html, /<h5 class="meta">Prusament \(1\)/, 'nach Hersteller gegliedert');
  assert.match(html, /data-action="wizard-mat-maker"/);
  assert.doesNotMatch(html, /data-wiz-material="m1" checked/);
  assert.match(html, /Nichts gewählt/);
  wiz.change({dataset: {wizMaterial: 'm2'}, checked: true});
  wiz.actions['wizard-mat-all']();
  assert.deepEqual(wiz.model.answers.materials.sort(), ['dup', 'm1', 'm2', 'prusa:Prusament PLA'], 'gleichnamige eigene und Herstellerprofile bleiben auswählbar');
  wiz.actions['wizard-mat-none']();
  assert.deepEqual(wiz.model.answers.materials, []);
  wiz.change({dataset: {wizMaterial: 'm1'}, checked: true});
  wiz.change({dataset: {wizMaterial: 'prusa:Prusament PLA'}, checked: true});
  for (let i = 0; i < 2; i++) wiz.actions['wizard-next']();
  await wiz.actions['wizard-finish']();
  const printer = state.printers.at(-1);
  assert.deepEqual(printer.materials, ['m1'], 'eigene Materialien sofort');
  assert.deepEqual(loaded, [[['prusa:Prusament PLA'], [printer.id]]], 'Datenbankmaterial wird geladen und nur diesem Drucker freigegeben');
  assert.ok(calls.active);
});

test('Engine-Update: Warnung vor ungeprüften Versionen, Pfadfeld in der gemeinsamen Engine-Ansicht', async () => {
  const {updateWarning} = await import('../frontend/actions/engine-update.js');
  assert.match(updateWarning('3.1.0', false, '3.0.0-alpha15'), /Warnung.*neuer als die von Simpliy zuletzt geprüfte \(3\.0\.0-alpha15\).*Problemen/s);
  assert.doesNotMatch(updateWarning('3.0.0-alpha15', true, '3.0.0-alpha15'), /Warnung/);
  const {renderEngineBox} = await import('../frontend/ui/help-dialog.js');
  const html = renderEngineBox({state: {engine_path: 'C:/p/PrusaSlicer.exe', ui: {}}, engineList: null, busy: ''});
  assert.match(html, /data-field="engine-path" value="C:\/p\/PrusaSlicer.exe"/);
  assert.match(html, /Beim Start nach neuer Prusa-Engine suchen/);
});

test('Demo-Drucker bietet nur „PLA – Demo“ an, einmalig; Namen ohne Druckerzusatz, Art aus dem Namen', async () => {
  const state = {printers: [{id: 'demo-printer', materials: []}, {id: 'x', materials: []}], filaments: [{id: 'demo-pla'}, {id: 'b'}]};
  assert.equal(P.fixDemoPrinter(state), true);
  assert.deepEqual(state.printers[0].materials, ['demo-pla']);
  assert.deepEqual(state.printers[1].materials, [], 'andere Drucker unberührt');
  state.printers[0].materials = ['b'];
  assert.equal(P.fixDemoPrinter(state), false, 'danach nicht wieder überschrieben');
  assert.deepEqual(state.printers[0].materials, ['b']);
  const ML = await import('../frontend/core/material-list.js');
  assert.equal(ML.cleanProfileName('Prusament PLA @MK4 0.4'), 'Prusament PLA');
  assert.equal(ML.typeFromName('PETG-schwarz jayo'), 'PETG');
  assert.equal(ML.typeFromName('Easy ABS-Sunlu'), 'ABS');
  assert.equal(ML.typeFromName('Nylon'), 'PA');
  assert.equal(ML.materialType({name: 'PETG', type: 'PLA', settings: {filament_type: 'PLA'}}), 'PETG', 'Name vor dem Artfeld');
  assert.equal(ML.materialType({name: 'Fiberflex-cr20-cr', type: 'TPU'}), 'TPU');
});

test('Material: Hersteller und Art mit Vorschlagsliste (frei eintragbar), Auswahl nach Hersteller gegliedert', async () => {
  const L = await import('../frontend/core/material-lists.js');
  assert.ok(L.MANUFACTURERS.includes('Prusa Research (Prusament)') && L.MANUFACTURERS.includes('Das Filament') && L.MANUFACTURERS.includes('Sonstige'));
  assert.ok(L.MATERIAL_TYPES.includes('PETG') && L.MATERIAL_TYPES.includes('TPU'));
  assert.deepEqual(L.vendorSuggestions(['Meine Firma', 'Generic']).filter(v => v === 'Generic' || v === 'Meine Firma').sort(), ['Generic', 'Meine Firma']);
});

test('Materialien je Drucker: Liste gilt genau, ältere Drucker werden einmalig übernommen, abweichende Werte je Drucker', () => {
  const materials = [{id: 'a'}, {id: 'b'}, {id: 'c'}];
  const fresh = P.makePrinter({name: 'N', base: {}, byKey: new Map(), taken: []});
  assert.equal(P.materialsFor(fresh, materials).length, 0, 'neuer Drucker: nichts, bis Materialien freigegeben werden');
  fresh.materials = ['b'];
  assert.deepEqual(P.materialsFor(fresh, materials).map(m => m.id), ['b']);
  const state = {filaments: materials, printers: [{id: 'old', materials: []}, {id: 'old2', materials: ['c']}, fresh]};
  assert.equal(P.makeMaterialsExplicit(state), true);
  assert.deepEqual(state.printers[0].materials, ['a', 'b', 'c'], 'älterer Drucker ohne Liste behält alle');
  assert.deepEqual(state.printers[1].materials, ['c']);
  assert.deepEqual(state.printers[2].materials, ['b'], 'neuer Drucker unverändert');
  state.printers[0].materials = ['a'];
  assert.equal(P.makeMaterialsExplicit(state), false, 'nur einmal');
  assert.deepEqual(P.materialsFor(state.printers[0], materials).map(m => m.id), ['a']);
  fresh.material_values = {b: {temperature: [245]}};
  assert.deepEqual(P.printerMaterialValues(fresh, 'b'), {temperature: [245]});
  assert.deepEqual(P.printerMaterialValues(state.printers[0], 'b'), {}, 'andere Drucker ohne Abweichung');
});

test('Farbe: zweifarbig und transparent', async () => {
  const {swatchStyle, renderColorDialog} = await import('../frontend/ui/color-dialog.js');
  assert.match(swatchStyle({colour: '#ff0000', colour2: '#0000ff'}), /linear-gradient\(90deg,#ff0000ff 50%,#0000ffff 50%\)/);
  assert.match(swatchStyle({colour: '#ff0000', transparent: true}), /conic-gradient/);
  const color = {id: 'c1', name: 'Dual', colour: '#ff0000', colour2: '#0000ff', transparent: true, offsets: {}};
  const html = renderColorDialog({colors: [color], color, materialName: 'PLA', autoMenu: '', byKey: new Map(), values: {}});
  assert.match(html, /data-field="color-dual" checked/);
  assert.match(html, /data-field="color-hex2"/);
  assert.match(html, /data-field="color-transparent" checked/);
  assert.match(html, /#ff000099 50%,#0000ff99 50%/);
});

test('Auto-Konfiguration „Material“ und „Schichthöhe“ gehören fest dazu und kommen zurück, wenn sie fehlen', () => {
  const full = P.autoCategories({}).map(c => c.id);
  assert.deepEqual(full.slice(0, 3), ['nozzle', 'material', 'quality']);
  const hidden = P.autoCategories({auto_categories: [{id: 'quality'}, {id: 'extras'}]}).map(c => c.id);
  assert.deepEqual(hidden, ['nozzle', 'material', 'quality', 'extras'], 'Düse und Material wieder vorn');
  const custom = P.autoCategories({auto_categories: [{id: 'extras'}, {id: 'cat-1', name: 'Meine'}]});
  assert.ok(custom.some(c => c.id === 'material') && custom.some(c => c.id === 'quality'));
  assert.equal(custom.find(c => c.id === 'cat-1').name, 'Meine');
});

test('Assistent: Startseite und Auswahlliste nennen dieselbe Katalogzahl', () => {
  const html = renderWizard({view: 'hub', first: true, catalog: CATALOG, printerCount: 0, answers: initialAnswers()});
  assert.ok(html.includes(`(${CATALOG.length} Modelle)`), html.slice(0, 400));
});

test('Assistent: Zusammenfassung widerspricht nicht dem Materialschritt und nicht den übernommenen Skripten', () => {
  const entry = CATALOG.find(c => c.id === 'prusa30-prusa-mk3s-mk3s' || /MK3S & MK3S\+$/.test(c.model));
  assert.ok(entry?.scripts?.start_gcode, 'Katalogeintrag mit Startcode');
  const model = {view: 'wizard', step: STEPS.length - 1, first: false, catalog: CATALOG, error: '', answers: initialAnswers(entry)};
  const html = renderWizard(model);
  assert.match(html, /Materialien<\/th><td>keine/);
  assert.doesNotMatch(html, /Start- und Endcode des Herstellers sind nicht enthalten/);
  const without = renderWizard({...model, answers: {...model.answers, scripts: {}}});
  assert.match(without, /Start- und Endcode des Herstellers sind nicht enthalten/);
});

test('Assistent: ohne Engine-Grundlage wird neu geladen und die Meldung der Engine genannt', async () => {
  let retries = 0, shown = '';
  const env = {state: {ui: {}, printers: []}, catalogByKey: byKey, baseFlat: null, render() {}, openModal() {}, closeModal() {}, update() {}, notify() {},
    fetchJson: async () => CATALOG, features: {}, shell: (a, b, body) => { shown = body; },
    retryBase: async () => { retries++; return 'PrusaSlicer meldet:\nError: Copying the system presets failed'; }};
  const wizard = createWizardActions(env);
  await wizard.start({});
  await wizard.actions['wizard-pick']({el: {dataset: {id: CATALOG[0].id}}});
  await wizard.actions['wizard-finish']({el: {dataset: {}}});
  wizard.render();
  assert.equal(retries, 1);
  assert.match(shown, /Copying the system presets failed/);
});
