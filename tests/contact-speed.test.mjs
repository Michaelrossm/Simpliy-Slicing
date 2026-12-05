import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contactSpeed} from '../frontend/core/native-zone-plan.js';

const config = (support, contact) => ({configuration: {print_settings: {support_material_speed: support, support_material_interface_speed: contact}}});

test('Kontakttempo wird in mm/s umgerechnet', () => {
  assert.equal(contactSpeed(config(60, {value: 50, is_percent: true})), 30);
  assert.equal(contactSpeed(config(60, {value: 100, is_percent: true})), 60);
  assert.equal(contactSpeed(config(60, {value: 25, is_percent: false})), 25);
  assert.equal(contactSpeed(config(60, 25)), 25);
  assert.equal(contactSpeed(config(60, '50%')), 30);
  assert.equal(contactSpeed(config(60, 0)), 60);
  assert.equal(contactSpeed(config(undefined, {value: 50, is_percent: true})), undefined);
  assert.equal(contactSpeed({}), undefined);
});

test('Zonen mit Kontakttempo in Prozent liefern mm/s für die Nachbearbeitung', async () => {
  const {planNativeZones} = await import('../frontend/core/native-zone-plan.js');
  const spec = (key, type, perVolume = false) => ({key, type, box: 'print', perVolume});
  const byKey = new Map([spec('layer_height', 'Float', true), spec('support_material_speed', 'Float'), spec('support_material_interface_speed', 'FloatOrPercentage')].map(s => [s.key, s]));
  const base = {configuration: {print_settings: {layer_height: .2, support_material_speed: 60, support_material_interface_speed: {value: 100, is_percent: true}}, printer_settings: {}, filament_settings: {}}};
  const zone = (values) => planNativeZones({base, byKey, models: [{id: 'a', mainProcessId: 'main', zone_processes: ['z']}], layers: [{process: {id: 'main', name: 'H', tool: 0}, values: {}}],
    zones: [{process: {id: 'z', name: 'z', tool: 0, zone: {fromOn: true, from: 1, toOn: true, to: 5}}, values}], heightOf: () => 20});
  const half = zone({support_material_interface_speed: '50%'});
  assert.deepEqual(half.problems, []);
  assert.equal(half.post.get('a').base.supportInterfaceSpeed, 60);
  assert.equal(half.post.get('a').zones[0].values.supportInterfaceSpeed, 30);
  // Gleicher Anteil, anderes Stützentempo: auch das Kontakttempo ändert sich.
  assert.equal(zone({support_material_speed: 40}).post.get('a').zones[0].values.supportInterfaceSpeed, 40);
});
