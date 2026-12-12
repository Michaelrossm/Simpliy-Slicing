import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {parameters} from '../frontend/tooltips/parameters.js';
import {model, renderTooltip} from '../frontend/tooltips/tooltip.js';
import {diagram} from '../frontend/tooltips/graphics.js';

const byId = new Map(parameters.map(p => [p.id, p]));
const catalog = JSON.parse(fs.readFileSync(new URL('../frontend/engine-catalog.json', import.meta.url), 'utf8'));
const panel = fs.readFileSync(new URL('../frontend/ui/support-panel.js', import.meta.url), 'utf8');

test('jede Engine-Einstellung des Katalogs hat eine Parameterhilfe', () => {
  const missing = catalog.map(e => e.key).filter(k => !byId.has(k));
  assert.deepEqual(missing, []);
  assert.ok(byId.has('nozzle_diameter'));
});

test('jede Einstellung im Stützenpanel hat eine Parameterhilfe', () => {
  const keys = [...panel.matchAll(/(?:field|check|choice)\('[^']*',\s*'([a-zA-Z]+)'/g)].map(m => m[1]);
  assert.ok(keys.length >= 40, `nur ${keys.length} Felder gefunden`);
  assert.deepEqual(keys.filter(k => !byId.has(k)), []);
  assert.ok(byId.has('style'));
});

test('Einheiten, Grenzen und Auswahlwerte stimmen mit dem Engine-Katalog', () => {
  for (const e of catalog) {
    const p = byId.get(e.key);
    if (e.unit) assert.ok(p.unit.includes(e.unit), `${e.key}: ${e.unit} / ${p.unit}`);
    for (const f of ['min', 'max']) if (e[f] !== null && p[f] !== null) assert.equal(Number(p[f]), Number(e[f]), `${e.key} ${f}`);
    if (e.type === 'Enum') assert.deepEqual([...p.options].sort(), e.options.map(o => o.value).sort(), e.key);
  }
});

test('alle Texte zweisprachig, ohne Fremdmarken und mit richtigem Programmnamen', () => {
  for (const p of parameters) {
    assert.ok(p.descDe?.length > 40 && p.descEn?.length > 30, p.id);
    const text = `${p.de} ${p.en} ${p.descDe} ${p.descEn}`;
    assert.doesNotMatch(text, /S3D|Simplify3D|Simplify 3D/i, p.id);
    assert.doesNotMatch(text, /\bSimply\b/, p.id);
  }
});

test('jede Hilfe lässt sich mit Standardwerten darstellen, deutsch und englisch', () => {
  const values = Object.fromEntries(parameters.filter(p => p.default !== null).map(p => [p.id, p.default]));
  for (const lang of ['de', 'en']) for (const p of parameters) {
    const html = renderTooltip(model(p.id, {values, reference: values}, lang));
    assert.match(html, /<header>/, p.id);
    assert.doesNotMatch(html, /undefined|NaN/, `${p.id} ${lang}`);
  }
});

test('Auswahlwerte erscheinen deutsch, Einheiten übersetzt', () => {
  const m = model('fill_pattern', {values: {fill_pattern: 'stars'}}, 'de');
  assert.equal(m.current, 'Sterne');
  assert.equal(model('support_material', {values: {support_material: 'enforcers_only'}}, 'de').current, 'Nur erzwungene Stellen');
  assert.equal(model('style', {values: {style: 'auto'}}, 'de').current, 'Gemischt');
  assert.equal(model('optimizeGoal', {values: {optimizeGoal: 'balanced'}}, 'de').current, 'Intelligente Automatik');
  assert.match(model('infill_every_layers', {values: {infill_every_layers: 2}}, 'de').current, /Schichten/);
  assert.equal(model('fill_pattern', {values: {fill_pattern: 'stars'}, optionLabel: () => 'Sterne (Engine)'}, 'de').current, 'Sterne (Engine)');
});

test('jeder Stützstil hat ein eigenes Bild', () => {
  const bilder = new Set(['auto', 'pillar', 'mini', 'tree', 'fan', 'gusset']
    .map(style => diagram(model('style', {values: {style}}, 'de')).replace(/ssg\d+/g, '').replace(/<text[^]*?<\/text>/g, '')));
  assert.equal(bilder.size, 6);
});

test('Galerie-Kleinigkeiten 2026-12-08: Beschleunigung 0, eine Schicht, Lüfter aus', () => {
  // Beschleunigung 0 übernimmt den übergeordneten Wert (wie Erstschicht-Tempos), Maschinengrenzen nicht.
  assert.match(model('perimeter_acceleration', {values: {perimeter_acceleration: 0}}, 'de').current, /Automatik/);
  assert.match(model('first_layer_acceleration', {values: {first_layer_acceleration: 0}}, 'de').current, /Automatik/);
  assert.doesNotMatch(model('perimeter_acceleration', {values: {perimeter_acceleration: 1500}}, 'de').current, /Automatik/);
  assert.doesNotMatch(model('machine_max_acceleration_x', {values: {machine_max_acceleration_x: 0}}, 'de').current, /Automatik/);
  // Einzahl.
  assert.equal(model('raft_layers', {values: {raft_layers: 1}}, 'de').current, '1 Schicht');
  assert.equal(model('raft_layers', {values: {raft_layers: 2}}, 'de').current, '2 Schichten');
  assert.equal(model('raft_layers', {values: {raft_layers: 1}}, 'en').current, '1 layer');
  // Lüfter „Aus“: keine Luftstrom-Pfeile im aktuellen Bild, „Ein“ mit Pfeilen.
  const arrows = svg => (svg.match(/stroke="#f8c28c"/g) || []).length;
  const current = on => diagram(model('fan_always_on', {values: {fan_always_on: on}}, 'de')).split('</svg>')[0];
  assert.equal(arrows(current(false)), 0);
  assert.ok(arrows(current(true)) > 0);
});
