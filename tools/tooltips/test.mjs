import assert from 'node:assert/strict';
import {parameters} from './parameters.js';
import {model,renderTooltip,parseValue} from './tooltip.js';
import {diagram,hasGraphic} from './graphics.js';
import fs from 'node:fs';
const keys=f=>fs.readFileSync(new URL(f,import.meta.url),'utf8').split('\n').filter(x=>x&&!x.startsWith('#')).map(x=>x.split('|')[0]).sort();
for(const [scope,file,count] of [['engine','engine-snapshot.txt',357],['support','support-snapshot.txt',44]]){const actual=parameters.filter(p=>p.scope===scope).map(p=>p.id).sort();assert.equal(actual.length,count);assert.deepEqual(actual,keys(file));}
assert.equal(new Set(parameters.map(p=>p.id)).size,402);
const values=Object.fromEntries(parameters.map(p=>[p.id,p.default]));Object.assign(values,{nozzle_diameter:.4,layer_height:.2,extrusion_width:.45,retract_length:.8});
let count=0,illustrated=0;
for(const p of parameters){assert.ok(p.descDe.length>25&&p.descEn.length>25,p.id);if(hasGraphic(p))illustrated++;for(const lang of ['de','en']){const m=model(p.id,{values,reference:values},lang);assert.equal(m.title,p[lang]);const html=renderTooltip(m);assert.ok(html.includes('ss-current'));assert.ok(!/\bNaN\b|\bundefined\b/.test(diagram(m)),p.id);if(hasGraphic(p)&&m.value!==null&&m.value!==undefined)assert.ok(diagram(m).includes('<svg'),p.id);count++;}}
assert.ok(model('nozzle_diameter',{values},'de').notes.some(x=>x.includes('50 %')));assert.ok(model('nozzle_diameter',{values:{...values,nozzle_diameter:.8}},'de').notes.some(x=>x.includes('25 %')));
assert.ok(model('top_solid_layers',{values:{...values,top_solid_layers:5}},'en').notes.some(x=>x.includes('1 mm')));
assert.ok(model('extrusion_width',{values:{...values,extrusion_width:'120%'},percentBases:{extrusion_width:.4}},'en').notes.some(x=>x.includes('0.48')));
assert.ok(model('extrusion_width',{values:{...values,extrusion_width:'120%'}},'en').absolute===undefined);
assert.ok(model('extrusion_width',{values:{...values,extrusion_width:0}},'de').automatic);
assert.ok(model('retract_before_wipe',{values:{...values,retract_before_wipe:50}},'de').notes.some(x=>x.includes('0,4 mm')));
assert.ok(model('layer_height',{values,ranges:{layer_height:[.1,.15]}},'en').notes.some(x=>x.includes('Outside')));
assert.equal(diagram(model('ui:tool',{values})), '');assert.equal(parseValue('0,45',parameters.find(p=>p.id==='nozzle_diameter')),.45);
assert.notEqual(diagram(model('nozzle_diameter',{values})),diagram(model('nozzle_diameter',{values:{...values,nozzle_diameter:.8}})));
console.log(`PASS: 357 process + 44 support keys; 1 UI helper; ${count} language/parameter combinations; ${illustrated} graphic assignments; dynamic calculations and text-only tool selection.`);
