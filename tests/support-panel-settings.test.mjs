import test from 'node:test';
import assert from 'node:assert/strict';
import {renderSupportPanel} from '../frontend/ui/support-panel.js';

const base = tab => ({
  model: {id: 'm'}, ready: true, mode: '', count: 0, automatic: [], manual: [],
  schema: {styles: {pillar: 'Pfeiler', tree: 'Baum'}, limits: {}},
  settings: {contactPattern: 'process', contactLayers: 0, contactDensity: 0, contactAngle: -1, contactLoops: 'process', contactSpeed: 0, contactZ: -1, xyGap: 0,
    bodySpeed: 0, lineWidth: 0, bodyWalls: 1, bodyInfill: 0, bodyPattern: 'rectilinear', style: 'pillar'},
  tabs: {shape: tab, fold: 'open'},
});

test('Stützen-Panel: Reiter „Kontaktfläche“ zeigt alle Kontakt-Einstellungen mit Prozess-Hinweisen', () => {
  const html = renderSupportPanel(base('contact'));
  for (const key of ['contactPattern', 'contactLayers', 'contactDensity', 'contactAngle', 'contactLoops', 'contactSpeed', 'contactZ', 'xyGap']) {
    assert.ok(html.includes(`data-support-setting="${key}"`), key);
  }
  assert.match(html, /Prozess/);
  assert.match(html, /data-tab="contact"[^>]*>Kontaktfläche/);
});

test('Stützen-Panel: Reiter „Druck“ zeigt Tempo, Bahnbreite, Wände, Füllung und Muster', () => {
  const html = renderSupportPanel(base('print'));
  for (const key of ['bodySpeed', 'lineWidth', 'bodyWalls', 'bodyInfill', 'bodyPattern']) assert.ok(html.includes(`data-support-setting="${key}"`), key);
  assert.match(html, /gyroid/i);
});

test('Stützen-Panel: „aus Prozess“ sperrt die Prusa-gesteuerten Werte und zeigt den Schalter', () => {
  const on = base('body'); on.settings.useProcess = true; Object.assign(on.settings, {overhangAngle: 35, branchAngle: 40, bodyWidth: 3, tipWidth: 1.2, bodyLikePrusa: false});
  on.schema.limits = {bodyWidth: [1.2, 20], branchAngle: [10, 55]};
  const html = renderSupportPanel(on);
  assert.match(html, /data-support-setting="branchAngle"[^>]*disabled/);
  assert.match(html, /aus Prozess/);
  const off = base('body'); Object.assign(off.settings, {useProcess: false, branchAngle: 40, bodyWidth: 3});
  off.schema.limits = on.schema.limits;
  assert.doesNotMatch(renderSupportPanel(off), /data-support-setting="branchAngle"[^>]*disabled/);
  const surfaces = base('body'); surfaces.tabs.place = 'surfaces';
  assert.match(renderSupportPanel(surfaces), /data-support-setting="useProcess"/);
  assert.match(renderSupportPanel(base('print')), /data-support-setting="bodyLikePrusa"/);
});

test('Stützen-Panel: druckbarer Zusatzwinkel, Fasen- und Bohrungsregeln sind einstellbar', () => {
  const place = base('body'); place.tabs.place = 'surfaces'; Object.assign(place.settings, {overhangAngle: 45, printableExtra: 5, printableAuto: true, printableBonus: 8});
  const html = renderSupportPanel(place);
  assert.match(html, /data-support-setting="printableExtra"/);
  assert.match(html, /data-support-setting="printableAuto"/);
  assert.match(html, /Gestützt ab<\/span><b>32°/); // 45 − 5 − 8
  const rules = base('body'); rules.tabs.place = 'rules';
  const r = renderSupportPanel(rules);
  for (const k of ['boreMax', 'bridgeMax', 'chamferMax', 'chamferTol']) assert.ok(r.includes(`data-support-setting="${k}"`), k);
});

test('Stützen-Panel: Automatisch und Manuell getrennt, Erweitert ist eingeklappt', () => {
  const closed = base('body'); closed.tabs.fold = 'closed';
  const html = renderSupportPanel(closed);
  assert.match(html, /data-group="view" data-tab="auto"/);
  assert.match(html, /data-group="view" data-tab="manual"/);
  assert.match(html, /data-action="support-generate"/);
  for (const k of ['overhangAngle', 'spacing', 'placement']) assert.match(html, new RegExp(`data-support-setting="${k}"`), k);
  assert.doesNotMatch(html, /data-mode="add"/);
  assert.match(html, /data-support-setting="tipMode"/);
  assert.match(html, /data-action="support-fold"[^>]*aria-expanded="false"/);
  assert.doesNotMatch(html, /data-support-setting="branchAngle"/);
  const manual = base('body'); manual.tabs.view = 'manual';
  const m = renderSupportPanel(manual);
  assert.doesNotMatch(m, /data-action="support-generate"/);
  for (const mode of ['add', 'fill', 'move', 'lock', 'remove', 'wipe', 'removearea']) assert.match(m, new RegExp(`data-mode="${mode}"`), mode);
  // Form der neuen Stütze ist auch im manuellen Modus wählbar.
  for (const style of ['pillar', 'tree']) assert.match(m, new RegExp(`data-action="support-style" data-style="${style}"`), style);
  manual.tabs.fold = 'open';
  for (const mode of ['edit', 'editarea', 'take']) assert.match(renderSupportPanel(manual), new RegExp(`data-mode="${mode}"`), mode);
});

test('Stützen-Panel: bei „Gemischt“ lassen sich einzelne Formen sperren', () => {
  const auto = base('body'); auto.settings.style = 'auto'; auto.tabs.fold = 'open';
  Object.assign(auto.settings, {allowMini: true, allowPillar: true, allowTree: false, allowGusset: true, allowFan: true});
  const html = renderSupportPanel(auto);
  for (const key of ['allowMini', 'allowPillar', 'allowTree', 'allowGusset', 'allowFan']) assert.match(html, new RegExp(`data-support-setting="${key}"`), key);
  assert.doesNotMatch(html, /data-support-setting="allowTree" checked/);
  const single = base('body'); single.settings.style = 'pillar';
  assert.doesNotMatch(renderSupportPanel(single), /allowTree/);
});

test('Stützen-Panel: nach dem Schneiden kein Versprechen „beim Slicen angepasst“', () => {
  const moved = base('body'); moved.count = 3; moved.stale = true;
  assert.match(renderSupportPanel(moved), /beim Slicen automatisch angepasst/);
  const cut = base('body'); cut.count = 3; cut.stale = true; cut.cut = true;
  const html = renderSupportPanel(cut);
  assert.doesNotMatch(html, /beim Slicen automatisch angepasst/);
  assert.match(html, /Nach dem Schneiden passen die Stützen nicht mehr/);
});
