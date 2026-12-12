import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {calibrationProblem} from '../frontend/core/advice.js';
import {createCalibration} from '../frontend/ui/calibration.js';
import {DEFAULTS} from '../frontend/core/flow-calibration.js';
import {temperatureCheck, starterMaterials} from '../frontend/core/material-check.js';
import {createWizardActions} from '../frontend/actions/wizard.js';
import * as P from '../frontend/core/profiles.js';

const ok = {printer: true, flavor: 'reprapfirmware', hotend: 210, bed: 55, codes: [DEFAULTS.startCode, DEFAULTS.endCode]};

test('Kalibrierung: gesperrt ohne Drucker, bei fremder oder unbekannter Firmware, Temperatur und offenen Platzhaltern', () => {
  assert.equal(calibrationProblem(ok), '');
  assert.equal(calibrationProblem({...ok, flavor: 'RepRapFirmware'}), '');
  assert.match(calibrationProblem({...ok, printer: false}), /Drucker wählen/);
  for (const flavor of ['reprap', 'smoothie', '']) assert.match(calibrationProblem({...ok, flavor}), /Gesperrt.*Marlin und Klipper/);
  // Marlin und Klipper: zugelassen, aber nicht mit den RepRapFirmware-Makros des Standardcodes.
  for (const flavor of ['marlin2', 'marlin', 'klipper']) {
    assert.match(calibrationProblem({...ok, flavor}), /M98/);
    assert.equal(calibrationProblem({...ok, flavor, codes: ['G28\nM190 S[bed0_temperature]\nM109 S[extruder0_temperature]', 'M104 S0\nM140 S0']}), '');
  }
  assert.match(calibrationProblem({...ok, hotend: 0}), /Hotend/);
  assert.match(calibrationProblem({...ok, hotend: ''}), /Hotend/);
  assert.match(calibrationProblem({...ok, bed: 300}), /Bett/);
  assert.match(calibrationProblem({...ok, codes: ['M104 S{first_layer_temperature[1]}']}), /Platzhalter/);
  assert.match(calibrationProblem({...ok, codes: ['G1 X[unbekannt]']}), /Platzhalter/);
  assert.equal(calibrationProblem({...ok, codes: ['M104 S{hotendTemp} ; [nur Kommentar]']}), '');
});

test('Kalibrierung: bei fremder Firmware entsteht keine Datei, mit RepRapFirmware schon', async () => {
  let flavor = 'marlin2';
  const saved = [], sent = [];
  const cal = createCalibration({printers: () => [{id: 'p', name: 'P'}], activePrinterId: () => 'p', printerFlavor: () => flavor, printerValues: () => ({}), render: () => {}, openModal: () => {}, useFile: p => sent.push(p), invoke: async (name, args) => { saved.push(args.name); return args.name; }});
  assert.match(cal.render(), /data-action="cal-save" disabled/);
  for (const tab of ['pads', 'box', 'pa']) {
    cal.model.tab = tab;
    await cal.actions['cal-save']();
    await cal.actions['cal-send']();
  }
  assert.deepEqual([saved, sent], [[], []]);
  assert.match(cal.model.text, /Gesperrt/);
  flavor = 'reprapfirmware';
  cal.model.tab = 'pads';
  assert.doesNotMatch(cal.render(), /cal-save" disabled/);
  await cal.actions['cal-save']();
  assert.equal(saved.length, 1);
});

test('Temperaturprüfung: Beispielwerte sauber, unübliche warnen, unbrauchbare sperren', () => {
  const m = (type, t, b) => ({name: type, type, settings: {filament_type: type, temperature: t, bed_temperature: b}});
  assert.deepEqual([temperatureCheck(m('PLA', 215, 60)).errors, temperatureCheck(m('PLA', 215, 60)).warnings], [[], []]);
  assert.deepEqual(temperatureCheck(m('PETG', [240], '90')).warnings, []);
  assert.ok(temperatureCheck(m('PETG', 200, 0)).warnings.length >= 2);
  assert.ok(temperatureCheck(m('PLA', 0, 60)).errors.length);
  assert.ok(temperatureCheck(m('PLA', 'abc', 60)).errors.length);
  assert.ok(temperatureCheck({name: 'x', settings: {}}).warnings.length);
});

test('Ersteinrichtung: PLA und PETG vorgewählt, Standardmaterial gilt im Prozess, schlechte Temperatur sperrt', async () => {
  const initial = JSON.parse(fs.readFileSync(new URL('../frontend/initial_state.json', import.meta.url), 'utf8'));
  const options = initial.profiles[0].profile.categories.find(c => c.id === 'material').options;
  const filaments = options.map(o => ({id: o.id, name: o.name, settings: {...o.assignments}}));
  assert.deepEqual(starterMaterials(filaments), ['pla', 'petg']);
  const keys = Object.keys(options[1].assignments);
  const byKey = new Map(keys.map(k => [k, {box: 'filament'}]));
  const process = {values: {temperature: 200, bed_temperature: 0}, origins: {}};
  const notes = [];
  const env = {state: {printers: [{id: 'demo-printer'}], filaments, ui: {}}, baseFlat: {}, catalogByKey: byKey, id: () => 'x', notify: n => notes.push(n), render: () => {}, update: () => {},
    openModal: () => {}, closeModal: () => {}, shell: () => '', invoke: async () => '', fetchJson: async () => [], features: {setPrinterSecret: () => {}}, activatePrinter: async () => {}, mainProcess: () => process};
  const wiz = createWizardActions(env);
  await wiz.start({first: true});
  wiz.model.view = 'wizard';
  wiz.model.answers.name = 'Neu';
  for (let i = 0; i < 3; i++) wiz.actions['wizard-next']();
  assert.deepEqual(wiz.model.answers.materials, ['pla', 'petg']);
  wiz.change({dataset: {wiz: 'defaultMaterial'}, value: 'petg', type: 'select-one'});
  filaments[1].settings.temperature = 20;
  wiz.actions['wizard-next']();
  assert.equal(wiz.model.step, 3);
  assert.match(wiz.model.error, /PETG/);
  filaments[1].settings.temperature = 240;
  wiz.actions['wizard-next']();
  wiz.actions['wizard-next']();
  await wiz.actions['wizard-finish']();
  assert.equal(env.state.printers.at(-1).default_material, 'petg');
  assert.deepEqual([process.material_id, process.values.temperature, process.values.bed_temperature], ['petg', 240, 90]);
  assert.match(notes.at(-1), /Düse 230 °C, Heizbett 85 °C/);
});
