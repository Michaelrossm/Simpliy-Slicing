// Alle mitgelieferten Herstellerprofile (printer-catalog.json) samt Düsenvarianten: Daten, Anlegen eines Druckers, Düsenwechsel.
// Prüft ohne Engine, ob jeder Wert einen bekannten Parameter der Prusa-Engine trifft, in der richtigen Ablage liegt, umwandelbar ist
// und beim Anlegen und beim Düsenwechsel unverändert beim Drucker bzw. Prozess ankommt.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {convert} from '../frontend/core/engine-config.js';
import {initialAnswers, applyNozzle, printerFromAnswers, syncNozzle, nozzleValues} from '../frontend/core/printer-setup.js';

const file = name => JSON.parse(fs.readFileSync(new URL('../frontend/' + name, import.meta.url), 'utf8'));
const catalog = file('printer-catalog.json');
const byKey = new Map(file('engine-catalog.json').map(c => [c.key, c]));
const BOX = {params: 'printer', scripts: 'printer', process: 'print'};
const sizesOf = entry => [Number(entry.nozzle ?? 0.4), ...Object.keys(entry.nozzleVariants || {}).map(Number)];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

test('Daten: jeder Wert jedes Herstellerprofils und jeder Düsenvariante trifft einen bekannten Engine-Parameter in der richtigen Ablage und ist umwandelbar', () => {
  const problems = [];
  let checked = 0;
  for (const entry of catalog) {
    if (!(entry.x > 0 && entry.y > 0 && entry.z > 0)) problems.push(`${entry.id}: Bauraum fehlt`);
    if (!(entry.nozzle > 0)) problems.push(`${entry.id}: Düse fehlt`);
    if (entry.nozzles && !entry.nozzles.includes(entry.nozzle)) problems.push(`${entry.id}: Grunddüse ${entry.nozzle} fehlt in der Düsenliste`);
    for (const size of sizesOf(entry)) {
      const values = nozzleValues(entry, size);
      for (const group of Object.keys(BOX)) {
        for (const [key, value] of Object.entries(values[group] || {})) {
          checked++;
          const spec = byKey.get(key);
          if (!spec) { problems.push(`${entry.id}@${size}: ${group}.${key} unbekannt`); continue; }
          if (spec.box !== BOX[group]) problems.push(`${entry.id}@${size}: ${group}.${key} liegt in „${spec.box}“`);
          try { convert(value, spec, undefined); } catch (error) { problems.push(`${entry.id}@${size}: ${group}.${key} → ${error.message}`); }
        }
      }
    }
  }
  assert.ok(checked > 8000, `${checked} Werte geprüft`);
  assert.deepEqual(problems, []);
});

const makePrinter = answers => printerFromAnswers(answers, {makePrinter: ({name}) => ({id: 'p', name, settings: {}}), base: {}, byKey, taken: [], names: [], neutralSkeleton: () => ({})});

test('Anlegen: Skripte, Maschinenwerte, Prozess-Vorgaben, Bauraum und Düse kommen für jeden Eintrag und jede Düse unverändert an', () => {
  const problems = [];
  for (const entry of catalog) {
    for (const size of sizesOf(entry)) {
      const answers = initialAnswers(entry);
      answers.materials = [];
      if (size !== Number(entry.nozzle ?? 0.4) || Object.keys(entry.nozzleVariants || {}).length) applyNozzle(answers, size);
      const printer = makePrinter(answers);
      const want = nozzleValues(entry, size);
      const id = `${entry.id}@${size}`;
      for (const [key, value] of Object.entries(want.scripts)) if (byKey.get(key)?.box === 'printer' && !same(printer.settings[key], value)) problems.push(`${id}: Skript ${key} abweichend`);
      for (const [key, value] of Object.entries(want.params)) if (byKey.get(key)?.box === 'printer' && key !== 'extruder_offset' && !same(printer.settings[key], value)) problems.push(`${id}: Maschinenwert ${key} abweichend`);
      if (!same(printer.process_defaults || {}, want.process)) problems.push(`${id}: Prozess-Vorgaben abweichend`);
      if (Number(entry.nozzle ?? 0.4) === size && (entry.toolNozzles || []).length > 1) {
        if (String(printer.settings.nozzle_diameter) !== entry.toolNozzles.join('; ')) problems.push(`${id}: Werkzeugdüsen`);
      } else if (Number(printer.settings.nozzle_diameter) !== size) problems.push(`${id}: Düse ${printer.settings.nozzle_diameter}`);
      if (printer.settings.max_print_height !== Number(entry.z)) problems.push(`${id}: Bauhöhe`);
      if (!/\d+x\d+/.test(String(printer.settings.bed_shape))) problems.push(`${id}: Bauraumform`);
      if (Object.keys(entry.nozzleVariants || {}).length && printer.nozzle_applied !== size) problems.push(`${id}: angewendete Düse nicht gemerkt`);
    }
  }
  assert.deepEqual(problems, []);
});

test('Düsenwechsel hin und zurück: alle Herstellerwerte werden ersetzt und danach wieder genau hergestellt, von Hand geänderte Werte bleiben', () => {
  const problems = [];
  let wechsel = 0;
  for (const entry of catalog.filter(e => Object.keys(e.nozzleVariants || {}).length)) {
    const base = Number(entry.nozzle ?? 0.4);
    for (const other of sizesOf(entry).filter(s => s !== base)) {
      wechsel++;
      const answers = initialAnswers(entry);
      answers.materials = [];
      const printer = makePrinter(answers);
      const process = {id: 'x', name: 'x', values: {...printer.process_defaults, nozzle_diameter: base}, origins: {}};
      const manual = {id: 'm', name: 'm', values: {...printer.process_defaults, retract_length: 99, nozzle_diameter: base}, origins: {}};
      const vorher = structuredClone({settings: printer.settings, defaults: printer.process_defaults, values: process.values});
      const id = `${entry.id} ${base}→${other}`;
      const hin = syncNozzle(printer, entry, other, {processes: [process, manual]});
      if (!hin) { problems.push(`${id}: kein Wechsel ausgeführt`); continue; }
      const want = nozzleValues(entry, other);
      for (const [key, value] of Object.entries(want.process)) if (!same(process.values[key], value)) problems.push(`${id}: Prozessvorgabe ${key} nicht übernommen`);
      for (const [key, value] of Object.entries(want.scripts)) if (byKey.get(key)?.box === 'printer' && !same(printer.settings[key], value)) problems.push(`${id}: Skript ${key} nicht übernommen`);
      if (Number(process.values.nozzle_diameter) !== other || Number(printer.settings.nozzle_diameter) !== other) problems.push(`${id}: Düse nicht übernommen`);
      if (manual.values.retract_length !== 99 && 'retract_length' in want.process === false) problems.push(`${id}: manueller Wert verloren`);
      const zurueck = syncNozzle(printer, entry, base, {processes: [process, manual]});
      if (!zurueck) { problems.push(`${id}: Rückwechsel nicht ausgeführt`); continue; }
      if (!same(printer.settings, vorher.settings)) problems.push(`${id}: Druckerwerte nach Rückwechsel nicht wiederhergestellt`);
      if (!same(printer.process_defaults, vorher.defaults)) problems.push(`${id}: Vorgaben nach Rückwechsel nicht wiederhergestellt`);
      if (!same(process.values, vorher.values)) problems.push(`${id}: Prozesswerte nach Rückwechsel nicht wiederhergestellt`);
    }
  }
  assert.ok(wechsel >= 20, `${wechsel} Düsenwechsel geprüft`);
  assert.deepEqual(problems, []);
});
