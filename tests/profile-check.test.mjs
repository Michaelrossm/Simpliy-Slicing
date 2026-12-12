import test from 'node:test';
import assert from 'node:assert/strict';
import {profileHints} from '../frontend/core/profile-check.js';

const gut = {filament_type: ['PETG'], temperature: [240], first_layer_temperature: [235], bed_temperature: [80], first_layer_bed_temperature: [85], machine_max_feedrate_z: [12, 12], machine_max_feedrate_x: [200, 200]};

test('stimmige Profile melden nichts', () => {
  assert.deepEqual(profileHints({material: {name: 'PETG schwarz'}, values: gut}), []);
  assert.deepEqual(profileHints({values: {}}), []);
});

test('falsche Materialart, kalte Düse, 0 °C nach der ersten Schicht und hohes Achstempo werden benannt', () => {
  const abs = profileHints({material: {name: 'Easy ABS-Sunlu'}, values: {...gut, filament_type: 'PLA'}});
  assert.match(abs[0], /klingt nach ABS, ist aber als PLA/);
  const nylon = profileHints({material: {name: 'Nylon'}, values: {...gut, filament_type: 'PA', temperature: 220, first_layer_temperature: 220}});
  assert.match(nylon.join(' '), /220 °C ist für PA unüblich/);
  const null0 = profileHints({values: {...gut, temperature: [0], machine_max_feedrate_z: '500,12', machine_limits_usage: 'time_estimate_only'}});
  assert.match(null0[0], /0 °C liegt nicht/);
  assert.match(null0[1], /Z 500 mm\/s.*Druckzeit/);
});
