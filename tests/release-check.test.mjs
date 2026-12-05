import test from 'node:test';
import assert from 'node:assert/strict';
import {vertraeglich, privateDaten} from '../tools/release-check.mjs';

test('Release-Check: Lizenzausdrücke und Muster für persönliche Daten', () => {
  assert.ok(vertraeglich('MIT OR Apache-2.0') && vertraeglich('(MIT OR Apache-2.0) AND Unicode-3.0') && vertraeglich('BSD-3-Clause/MIT'));
  assert.ok(!vertraeglich('GPL-2.0-only') && !vertraeglich('') && !vertraeglich('MIT AND Proprietary'));
  const nutzer = ['C:', 'Users', 'jemand', 'x'].join('\\');
  assert.ok(privateDaten(nutzer));
  assert.ok(!privateDaten('%APPDATA%/SimpliySlicing und C:/Program Files/Prusa3D, Beispiel 192.168.1.42'));
});
