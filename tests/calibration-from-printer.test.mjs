import test from 'node:test';
import assert from 'node:assert/strict';
import {bedBox, printerCalibration, convertPrinterCode} from '../frontend/core/calibration-from-printer.js';

test('Bett aus Rechteck, Kreis und Paaren', () => {
  assert.deepEqual(bedBox('0x0, 250x0, 250x210, 0x210'), {minX: 0, maxX: 250, minY: 0, maxY: 210});
  assert.deepEqual(bedBox([[-100, -100], [100, -100], [100, 100]]), {minX: -100, maxX: 100, minY: -100, maxY: 100});
  assert.equal(bedBox('kaputt'), null);
});

test('Vorschläge aus den Werten: nur brauchbare Zahlen, Prozentwerte und Fehlendes bleiben weg', () => {
  const found = printerCalibration({bed_shape: '0x0, 300x0, 300x250, 0x250', nozzle_diameter: [0.6], layer_height: 0.3, perimeter_speed: 45, first_layer_speed: {value: 50, is_percent: true},
    travel_speed: 180, temperature: [215], bed_temperature: [60]});
  assert.deepEqual(found.shared, {bedW: 300, bedD: 250, nozzleDia: 0.6, layerH: 0.3, printSpeed: 45, travelSpeed: 180});
  assert.deepEqual(found.pads, {H: 215, B: 60});
  assert.deepEqual(found.box, {H: 215, B: 60});
  assert.ok(!found.taken.includes('Geschwindigkeit der ersten Schicht'), 'Prozentwert nicht geraten');
  assert.deepEqual(printerCalibration({}).taken, [], 'ohne Werte nichts');
});

test('Code des Druckers: einfache Platzhalter werden umgesetzt, der Rest gemeldet', () => {
  const out = convertPrinterCode('M140 S{first_layer_bed_temperature[0]}\nM104 S[first_layer_temperature]\nG1 X{print_bed_min[0]} Y[first_layer_print_min[1]]\n{if is_extruder_used[1]}T1{endif}\nM109 S{temperature[initial_extruder]}');
  assert.match(out.code, /M140 S\[bed0_temperature\]/);
  assert.match(out.code, /M104 S\[extruder0_temperature\]/);
  assert.match(out.code, /X\[build_min_x\] Y\[build_min_y\]/);
  assert.match(out.code, /M109 S\[extruder0_temperature\]/);
  assert.deepEqual(out.unresolved, ['{if is_extruder_used[1]}', '{endif}']);
  assert.deepEqual(convertPrinterCode('G28\nM104 S{first_layer_temperature[0]}').unresolved, []);
});

test('Kalibrierdialog: Drucker aus der Liste wählen holt erst dann dessen Parameter', async () => {
  const {createCalibration} = await import('../frontend/ui/calibration.js');
  const values = {p1: {bed_shape: '0x0, 300x0, 300x200, 0x200', nozzle_diameter: 0.6, temperature: [230], bed_temperature: [70], start_gcode: 'M140 S{first_layer_bed_temperature[0]}\nSTART_MACRO'}};
  const cal = createCalibration({printers: () => [{id: 'p1', name: 'Mein Drucker'}], printerValues: id => values[id] || {}, processValues: () => ({}), invoke: async () => '', render() {}, openModal() {}, useFile() {}});
  assert.match(cal.render(), /Mein Drucker/);
  const before = cal.model.shared.bedW;
  assert.equal(cal.change({dataset: {cal: 'printerId'}, value: 'p1'}), true);
  assert.equal(cal.model.shared.bedW, 300);
  assert.equal(cal.model.shared.nozzleDia, 0.6);
  assert.equal(cal.model.pads.H, 230);
  assert.notEqual(before, 300);
  cal.actions['cal-take-start']();
  assert.match(cal.model.startCode, /M140 S\[bed0_temperature\]\nSTART_MACRO/);
  cal.change({dataset: {cal: 'printerId'}, value: ''});
  assert.equal(cal.model.printerId, '');
  assert.equal(cal.model.shared.bedW, 300, 'ohne Drucker bleiben die Werte stehen und sind von Hand änderbar');
});
