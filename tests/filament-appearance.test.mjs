import test from 'node:test';
import assert from 'node:assert/strict';
import {setAppearance} from '../frontend/core/filament-appearance.js';
import {swatchStyle} from '../frontend/ui/color-swatch.js';
import {renderMaterialLibrary} from '../frontend/ui/profile-ui.js';
import {createColorActions} from '../frontend/actions/colors.js';
import {configBundle, withOffsets} from '../frontend/core/profiles.js';

test('Material: Dual, Regenbogen und Transparenz bleiben getrennt und werden dargestellt', () => {
  const material = {id:'m', name:'PLA', colour:'#112233', settings:{}};
  setAppearance(material, 'dual', true);
  setAppearance(material, 'colour2', '#abcdef');
  setAppearance(material, 'transparent', true);
  assert.match(swatchStyle(material), /#11223399.*#abcdef99/);
  assert.match(swatchStyle(material), /conic-gradient/);
  const html = renderMaterialLibrary({materials:[material], material, byKey:new Map(), filter:''});
  assert.match(html, /data-material-appearance="dual" checked/);
  assert.match(html, /data-material-appearance="colour2" value="#abcdef"/);
  assert.match(html, /data-material-appearance="transparent" checked/);
  setAppearance(material, 'rainbow', true);
  assert.equal(material.colour2, undefined);
  assert.equal(material.transparent, true);
  assert.match(swatchStyle(material), /#e5393599/);
  assert.deepEqual(JSON.parse(JSON.stringify(material)), material);
});

test('Auto-Konfiguration: Farbeinstellungen bleiben im Entwurf und beeinflussen keine Druckwerte', () => {
  const material = {id:'m', name:'PLA', colors:[{id:'c', name:'Rot', colour:'#ff0000', offsets:{}}]};
  const proc = {material_id:'m', color_id:'c', values:{temperature:215}};
  const colors = createColorActions({autoList:()=>[material], update(){}, catalogByKey:new Map()});
  colors.change({dataset:{field:'color-dual'},checked:true}, proc);
  colors.change({dataset:{field:'color-hex2'},value:'#00ff00'}, proc);
  colors.change({dataset:{field:'color-transparent'},checked:true}, proc);
  assert.equal(colors.activeColorOf(proc).colour2, '#00ff00');
  assert.equal(colors.activeColorOf(proc).transparent, true);
  assert.equal(material.colors[0].colour2, undefined);
  colors.change({dataset:{field:'color-rainbow'},checked:true}, proc);
  assert.equal(colors.activeColorOf(proc).rainbow, true);
  assert.equal(colors.activeColorOf(proc).colour2, undefined);
  assert.equal(colors.activeColorOf(proc).transparent, true);
  assert.equal(proc.values.temperature, 215);
});

test('Farbmuster bleibt beim Konfigurationsexport erhalten; Engine erhält nur die Grundfarbe', () => {
  const color = {id:'c', name:'Glas-Dual', colour:'#112233', colour2:'#abcdef', transparent:true, offsets:{}};
  const bundle = configBundle({proc:{name:'Test', values:{}}, color, app:'test'});
  assert.equal(bundle.color.colour2, '#abcdef');
  assert.equal(bundle.color.transparent, true);
  const result = withOffsets({temperature:215}, {color_id:'c'}, [], {list:[color], byKey:new Map()});
  assert.equal(result.filament_colour, '#112233');
  assert.equal(result.temperature, 215);
  assert.equal(result.rainbow, undefined);
  assert.equal(result.transparent, undefined);
});

test('Neon und „Leuchtet im Dunkeln“: unabhängige Eigenschaften, kombinierbar mit Dual, Regenbogen und Transparenz; nur Darstellung', () => {
  const material = {id: 'm', name: 'PLA', colour: '#39ff14', settings: {}};
  assert.doesNotMatch(swatchStyle(material), /saturate|b6ff7a/, 'ohne Eigenschaften keine Effekte');
  setAppearance(material, 'neon', true);
  assert.equal(material.neon, true);
  assert.match(swatchStyle(material), /saturate\(2\.2\) brightness\(1\.18\);box-shadow:0 0 7px 1px #39ff14/);
  setAppearance(material, 'glow', true);
  assert.equal(material.glow, true);
  assert.match(swatchStyle(material), /radial-gradient/);
  assert.match(swatchStyle(material), /box-shadow:0 0 9px 2px #b6ff7acc/);
  setAppearance(material, 'dual', true);
  setAppearance(material, 'transparent', true);
  assert.equal(Boolean(material.neon && material.glow && material.transparent && material.colour2), true, 'unabhängig von Dual und Transparenz');
  assert.match(swatchStyle(material), /conic-gradient/);
  setAppearance(material, 'rainbow', true);
  assert.equal(material.neon, true, 'Regenbogen lässt Neon bestehen');
  assert.equal(material.glow, true);
  const html = renderMaterialLibrary({materials: [material], material, byKey: new Map(), filter: ''});
  assert.match(html, /data-material-appearance="neon" checked/);
  assert.match(html, /data-material-appearance="glow" checked/);
  assert.match(html, /Leuchtet im Dunkeln/);
  setAppearance(material, 'neon', false);
  setAppearance(material, 'glow', false);
  assert.equal(material.neon, undefined);
  assert.equal(material.glow, undefined);
  assert.doesNotMatch(swatchStyle(material), /b6ff7a|saturate/);
  assert.doesNotMatch(renderMaterialLibrary({materials: [material], material, byKey: new Map(), filter: ''}), /data-material-appearance="(neon|glow)" checked/);
  assert.deepEqual(JSON.parse(JSON.stringify(material)), material);
});

test('Farben: Neon und Leuchtet im Dunkeln im Farbdialog, an der Farbe gespeichert, mit Export; Engine bekommt nur die Grundfarbe', async () => {
  const {renderColorDialog} = await import('../frontend/ui/color-dialog.js');
  const material = {id: 'm', name: 'PLA', colors: [{id: 'c', name: 'Grün', colour: '#39ff14', offsets: {}}]};
  const proc = {material_id: 'm', color_id: 'c', values: {temperature: 215}};
  const colors = createColorActions({autoList: () => [material], update() {}, catalogByKey: new Map()});
  colors.change({dataset: {field: 'color-neon'}, checked: true}, proc);
  colors.change({dataset: {field: 'color-glow'}, checked: true}, proc);
  const color = colors.activeColorOf(proc);
  assert.equal(color.neon, true);
  assert.equal(color.glow, true);
  assert.equal(material.colors[0].neon, undefined, 'Änderung bleibt im Entwurf, bis sie übernommen wird');
  const html = renderColorDialog({colors: [color], color, materialName: 'PLA', autoMenu: '', byKey: new Map(), values: {}});
  assert.match(html, /data-field="color-neon" checked/);
  assert.match(html, /data-field="color-glow" checked/);
  assert.match(html, /Leuchtet im Dunkeln/);
  colors.change({dataset: {field: 'color-neon'}, checked: false}, proc);
  assert.equal(colors.activeColorOf(proc).neon, undefined);
  assert.equal(colors.activeColorOf(proc).glow, true, 'Glow bleibt');
  const bundle = configBundle({proc: {name: 'Test', values: {}}, color, app: 'test'});
  assert.equal(bundle.color.glow, true, 'Export erhält die Darstellung');
  const result = withOffsets({temperature: 215}, {color_id: 'c'}, [], {list: [color], byKey: new Map()});
  assert.equal(result.filament_colour, '#39ff14');
  assert.equal(result.glow, undefined);
  assert.equal(result.neon, undefined);
  assert.equal(result.temperature, 215);
  assert.equal(proc.values.temperature, 215);
});

