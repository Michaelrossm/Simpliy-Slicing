import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TOOLS,renderRail,renderQuickbar} from '../frontend/ui/workbench.js';
test('all existing tool actions have coloured labelled icons and accessible names',()=>{
 const keys=['select','move','scale','rotate','flat','supports','section','paint','volumes','layers','cut','text','measure','repair','object','machine','view'];
 assert.deepEqual(TOOLS.map(t=>t[0]),keys);
 const quickKeys=['select','move','scale','rotate','flat','paint','cut','section','supports'];
 const html=renderRail('measure',true),quick=renderQuickbar('move',true,false);
 // Ansichten gibt es nur noch oben als Textleiste; jedes Werkzeug steht genau einmal: rechts oder unten.
 assert.ok(!html.includes('data-tool="view"'));
 for(const [key,name,svg] of TOOLS.filter(t=>t[0]!=='view')){
  assert.match(svg,/<svg/);assert.match(svg,/#(?:[a-f0-9]{6})/i);
  const here=quickKeys.includes(key)?quick:html,other=quickKeys.includes(key)?html:quick;
  assert.ok(here.includes(`data-tool="${key}"`),key);assert.ok(here.includes(`aria-label="${name}"`),key);assert.ok(!other.includes(`data-tool="${key}"`),'doppelt: '+key);
 }
 assert.equal((html.match(/class="rail-label"/g)||[]).length,keys.length-1-quickKeys.length);
 assert.equal((quick.match(/class="quick-label"/g)||[]).length,quickKeys.length);
 assert.match(html,/data-tool="measure"[^>]*aria-pressed="true"/);
 assert.equal((renderRail('measure',false).match(/aria-pressed="true"/g)||[]).length,0);
});
