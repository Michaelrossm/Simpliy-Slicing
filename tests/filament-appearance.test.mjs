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
