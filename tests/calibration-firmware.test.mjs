import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULTS, padsJob, boxJob, paJob, firmwareKind, fanCommand, paCommand, messageCommand} from '../frontend/core/flow-calibration.js';

const generic = {startCode: 'G28\nM190 S[bed0_temperature]\nM109 S[extruder0_temperature]', endCode: 'M104 S0\nM140 S0'};
const commands = text => text.split('\n').map(l => l.split(';')[0].trim()).filter(Boolean);

test('Firmware aus dem Engine-Wert gcode_flavor', () => {
  assert.equal(firmwareKind('reprapfirmware'), 'reprap');
  for (const f of ['marlin', 'marlin2', 'marlinlegacy']) assert.equal(firmwareKind(f), 'marlin', f);
  assert.equal(firmwareKind('klipper'), 'klipper');
  for (const f of ['smoothie', 'repetier', 'sprinter', '', undefined]) assert.equal(firmwareKind(f), null, String(f));
});

test('Befehle je Firmware', () => {
  assert.equal(fanCommand(40, 'reprap'), 'M106 S0.4');
  assert.equal(fanCommand(40, 'marlin'), 'M106 S102');
  assert.equal(fanCommand(100, 'klipper'), 'M106 S255');
  assert.equal(paCommand(0.045, 0, 'reprap'), 'M572 D0 S0.045');
  assert.equal(paCommand(0.045, 0, 'marlin'), 'M900 K0.045');
  assert.equal(paCommand(0.045, 1, 'marlin'), 'M900 T1 K0.045');
  assert.equal(paCommand(0.045, 0, 'klipper'), 'SET_PRESSURE_ADVANCE ADVANCE=0.045');
  assert.equal(paCommand(0.045, 1, 'klipper'), 'SET_PRESSURE_ADVANCE ADVANCE=0.045 EXTRUDER=extruder1');
  assert.equal(messageCommand('fertig', 'reprap'), 'M118 S"fertig"');
  assert.equal(messageCommand('fer"tig', 'klipper'), 'M117 fertig');
});

test('RepRapFirmware: Dateien unverändert wie bisher', () => {
  const codes = {startCode: DEFAULTS.startCode, endCode: DEFAULTS.endCode};
  assert.equal(padsJob({}, {}, codes), padsJob({}, {}, {...codes, firmware: 'reprap'}));
  const pa = paJob({}, {}, codes);
  assert.ok(pa.includes('M572 D0 S0.005') && pa.includes('M118 S"PA-Test fertig"'));
  assert.ok(boxJob({}, {}, codes).includes('M106 S0.4'));
});

for (const firmware of ['marlin', 'klipper']) {
  test(`${firmware}: keine RepRapFirmware-Befehle in Flow- und PA-Dateien`, () => {
    const codes = {...generic, firmware};
    for (const text of [padsJob({}, {}, codes), boxJob({}, {}, codes), paJob({}, {}, codes)]) {
      const lines = commands(text);
      assert.ok(!lines.some(l => /^M(98|572|118)\b/.test(l)), lines.find(l => /^M(98|572|118)\b/.test(l)));
      for (const fan of lines.filter(l => l.startsWith('M106'))) {
        const s = Number(fan.match(/S([\d.]+)/)[1]);
        assert.ok(Number.isInteger(s) && s >= 0 && s <= 255, fan);
      }
    }
    const pa = commands(paJob({}, {}, codes));
    const set = pa.filter(l => (firmware === 'marlin' ? /^M900 K/ : /^SET_PRESSURE_ADVANCE /).test(l));
    assert.equal(set.length, Math.floor((0.12 - 0) / 0.005 + 0.5) + 1 + 1, 'je Linie ein Wert, am Ende zurück auf 0');
    assert.match(set.at(-1), /(K|ADVANCE=)0$/);
  });
}
