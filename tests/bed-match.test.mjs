import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {prusaEntry, bedDifference, applyBed} from '../frontend/core/bed-match.js';

const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/printer-catalog.json', import.meta.url)));
const model = printer => prusaEntry(printer, catalog)?.model;

test('eigene Prusa-Drucker werden dem richtigen Modell zugeordnet', () => {
  assert.equal(model({manufacturer: 'Prusa', model: 'MK3', name: 'MK3S-Reprap'}), 'Prusa MK3S & MK3S+');
  assert.equal(model({manufacturer: 'Prusa Research', name: 'Prusa MK3.9S Keller'}), 'Prusa MK3.9S');
  assert.equal(model({manufacturer: 'Prusa', name: 'MK4S'}), 'Prusa MK4S');
  assert.equal(model({manufacturer: 'Prusa', name: 'Original MINI+'}), 'Prusa MINI & MINI+');
  assert.equal(model({manufacturer: 'Prusa', name: 'XL 5T'}), 'Prusa XL+');
  assert.equal(model({manufacturer: 'Creality', name: 'MK3 Nachbau'}), undefined);
  assert.equal(model({manufacturer: 'Benutzerdefiniert', name: 'Mini Cube'}), undefined);
  assert.equal(model({manufacturer: 'Benutzerdefiniert', name: 'Demo-Drucker'}), undefined);
});

test('abweichendes Bett wird gemeldet und erst auf Wunsch übernommen', () => {
  const printer = {manufacturer: 'Prusa', model: 'MK3', name: 'MK3S-Reprap', settings: {bed_shape: '0x0, 220x0, 220x220, 0x220', max_print_height: 250}};
  const size = bedDifference(prusaEntry(printer, catalog), printer.settings);
  assert.deepEqual([size.x, size.y, size.z, size.now], [250, 210, 210, [220, 220, 250]]);
  applyBed(printer, size);
  assert.equal(bedDifference(prusaEntry(printer, catalog), printer.settings), null);
});

test('jeder Katalogdrucker von Prusa zeigt sein eigenes Bett ohne Hinweis', () => {
  for (const e of catalog.filter(e => /prusa/i.test(e.maker))) {
    const found = prusaEntry({manufacturer: e.maker, model: e.model, name: e.model, catalog_id: e.id}, catalog);
    assert.equal(found.id, e.id);
    assert.equal(bedDifference(found, {bed_shape: `0x0, ${e.x}x0, ${e.x}x${e.y}, 0x${e.y}`}), null);
  }
});
