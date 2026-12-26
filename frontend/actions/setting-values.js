// Einstellungen lesen und schreiben: Auto-Konfigurationen, Zielwahl und Aufloesen der Werte.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {display} from '../core/engine-config.js';
import {libraryValues} from '../core/print-job.js';
import * as P from '../core/profiles.js';
import {SCRIPT_KEY_LIST} from '../core/printer-scripts.js';
import * as ML from '../core/material-list.js';

export function createSettingValues(env) {
function autoList(cat,proc){
  if(cat==='material')return [...(env.printerOf(proc)?.material_profiles||[]),...env.state.filaments,...env.pendingOf(proc,'material')].filter((m,i,a)=>a.findIndex(x=>x.id===m.id)===i);
  if(cat==='quality')return [...(env.printerOf(proc)?.qualities||[]),...env.pendingOf(proc,'quality')];
  return [...(env.state.presets??=[]).filter(p=>p.kind===cat),...env.pendingOf(proc,cat)];
}
/** Beim Speichern des Prozesses: eingelesene Optionen und Offsets wirklich anlegen. */
function commitPending(proc){
  const pend=proc.pending;if(!pend)return [];
  const made=[],printer=env.printerOf(proc);
  for(const [cat,list] of Object.entries(pend)){
    if(cat==='colors')continue;
    if(cat==='offsetRules')continue;
    if(cat==='offsets'){env.state.auto_offsets=[...(env.state.auto_offsets||[]),...list];made.push(`${list.length} Offset(s)`);continue}
    const target=cat==='material'?(printer.material_profiles??=[]):cat==='quality'?(printer.qualities??=[]):(env.state.presets??=[]);
    for(const o of list){if(!target.some(x=>x.id===o.id)){target.push(cat==='material'?{...o,source_kind:'printer'}:o);made.push(`${catName(cat)} „${o.name}“`)}}
    if(cat==='material'&&printer){printer.materials_explicit=true;printer.materials??=[];for(const o of list)if(!printer.materials.includes(o.id))printer.materials.push(o.id)}
  }
  if(pend.offsetRules){env.state.auto_offsets=pend.offsetRules;made.push('Auto-Konfig-Offsets')}
  for(const [id,list] of Object.entries(pend.colors||{})){const m=(printer?.material_profiles||[]).find(x=>x.id===id)||env.state.filaments.find(x=>x.id===id);if(m){m.colors=list;made.push(`Farben von „${m.name}“`)}}
  delete proc.pending;
  return made;
}
const catName=cat=>P.autoCategories(env.state).find(c=>c.id===cat)?.name||P.AUTO[cat]||cat;
const autoValues=(cat,option)=>cat==='material'?(option.settings??={}):(option.values??={});
function applyAuto(proc,cat,option){
  // Material: die Werte des Materials, darüber die Werte, die der Drucker dafür abweichend gespeichert hat
  const values=cat==='material'?{...autoValues(cat,option),...P.printerMaterialValues(env.printerOf(proc),option.id)}:autoValues(cat,option);
  const keys=P.applyControlled(proc,values,env.controls(cat),`${catName(cat)}: ${option.name}`);
  proc[env.autoField[cat]]=option.id;
  if(cat==='material'&&proc.color_id&&!(option.colors||[]).some(x=>x.id===proc.color_id))proc.color_id='';
  return keys;
}
function storeAuto(proc,cat,option){
  const printer=env.printerOf(proc);
  // Material: Änderungen gehören nur diesem Drucker (eigene Fassung); der Katalogeintrag bleibt unverändert, bis man ihn bewusst überschreibt
  if(cat==='material'&&printer){(printer.material_values??={})[option.id]=P.valuesFrom(proc,env.controls(cat));return env.controls(cat).size}
  Object.assign(autoValues(cat,option),P.valuesFrom(proc,env.controls(cat)));
  if(cat==='material'){const meta=ML.materialExtra(proc.values);for(const k of Object.keys(meta))if(meta[k])option[k]=meta[k]}
  return env.controls(cat).size;
}
/** Beim Speichern des Prozesses: jede aktive Auto-Konfiguration (Material, Schichthöhe, Ergänzungen …) bekommt die zugewiesenen Werte des Prozesses. */
function storeActiveAutos(proc){
  const done=[];
  for(const {id} of P.autoCategories(env.state)){
    const option=autoList(id,proc).find(x=>x.id===proc[env.autoField[id]]);
    if(option){storeAuto(proc,id,option);done.push(`${catName(id)} „${option.name}“`)}
  }
  return done;
}
function newAutoOption(proc,cat,name){
  const own=P.valuesFrom(proc,env.controls(cat));
  let option;
  if(cat==='material'){const pr=env.printerOf(proc);if(!pr)throw Error('Bitte zuerst einen Drucker auswählen.');option=P.makeMaterial({name,values:proc.values,byKey:env.catalogByKey,taken:[...env.state.filaments,...(pr.material_profiles||[])].map(x=>x.id),extra:ML.materialExtra(proc.values)});Object.assign(option.settings,own);option.source_kind='printer';(pr.material_profiles??=[]).push(option);pr.materials_explicit=true;(pr.materials??=[]).push(option.id)}
  else if(cat==='quality'){const pr=env.printerOf(proc);option={id:`quality-${Date.now().toString(36)}`,name,values:own};pr.qualities.push(option)}
  else{option={id:`preset-${Date.now().toString(36)}`,kind:cat,name,values:own};env.state.presets.push(option)}
  proc[env.autoField[cat]]=option.id;
  if(cat==='material')proc.color_id='';
  return option;
}
function resolve(bundle=env.processProfile(),proc=env.activeProcess()){
  if(proc?.values)return {...P.effective(proc,env.printerOf(proc)),history:{}};
  return resolveLegacy(bundle,proc);
}
function resolveLegacy(bundle,proc){
  const values={},sources={},history={};
  const put=(key,value,origin)=>{(history[key]??=[]).push({origin,value});values[key]=value;sources[key]=origin};
  const library=libraryValues(
    env.state.printers.find(x=>x.id===env.state.active_printer_id),
    env.state.filaments.find(x=>x.id===env.state.active_filament_id),
  );
  for(const [key,value] of Object.entries(library.values))put(key,value,library.sources[key]);
  for(const [key,value] of Object.entries(bundle.profile.base_parameters||{}))put(key,value,'Basisprofil');
  for(const cat of env.orderedCats(bundle)){
    const opt=env.selectedOption(cat,proc);
    for(const [key,value] of Object.entries(opt?.assignments||{}))put(key,value,`${cat.name} → ${opt.name}`);
  }
  for(const [key,value] of Object.entries(proc?.overrides||{}))put(key,value,'Manuell (Prozess)');
  return {values,sources,history};
}
function selectedTargetForKey(bundle,proc,key){
 if(env.settingEditTarget!=='smart')return env.settingEditTarget;
 if(Object.hasOwn(proc?.overrides||{},key))return 'process';
 for(const cat of env.orderedCats(bundle).slice().reverse()){
   if(Object.hasOwn(env.selectedOption(cat,proc)?.assignments||{},key))return `cat:${cat.id}`;
 }
 return 'base';
}
function writeSetting(key,value,proc=env.activeProcess(),bundle=env.processProfile(proc)){
 // Skripte (Start-, End-, Schicht-G-Code …) gehören zum Drucker: im Prozessdialog bearbeitet, im Druckerprofil gespeichert (nicht im Prozess, damit sie nicht für jeden Drucker gelten)
 if(proc?.values&&(SCRIPT_KEY_LIST.includes(key)||env.catalogByKey.get(key)?.box==='printer')){const pr=env.printerOf(proc);if(pr){(pr.settings??={})[key]=value;delete proc.values[key];if(proc.origins)delete proc.origins[key];env.update();return}}
 if(proc?.values){P.setValue(proc,key,value);env.update();return}
 const target=selectedTargetForKey(bundle,proc,key);
 if(target==='process'){
   proc.overrides[key]=value;
 }else if(target==='base'){
   bundle.profile.base_parameters[key]=value;
   delete proc.overrides[key];
   // Explicitly moving a parameter to Base detaches it from active option patches.
   if(env.settingEditTarget==='base')for(const cat of env.orderedCats(bundle)){
     const opt=env.selectedOption(cat,proc);if(opt)delete opt.assignments[key];
   }
 }else if(target.startsWith('cat:')){
   const cat=env.orderedCats(bundle).find(c=>c.id===target.slice(4));
   const opt=cat&&env.selectedOption(cat,proc);
   if(!opt)return env.notify('Diese Auto-Konfiguration enthält noch keine Option.',true);
   opt.assignments[key]=value;
   delete proc.overrides[key];
 }else return env.notify('Ungültiges Bearbeitungsziel.',true);
 env.update();
}
function switchAutoOption(proc,bundle,catId,optId){
 const cat=env.orderedCats(bundle).find(c=>c.id===catId);
 if(!cat||!cat.options.some(o=>o.id===optId))return;
 const old=env.selectedOption(cat,proc);
 const next=cat.options.find(o=>o.id===optId);
 const controlled=new Set([...Object.keys(old?.assignments||{}),...Object.keys(next.assignments||{})]);
 const removed=Object.keys(proc.overrides||{}).filter(key=>controlled.has(key));
 // Manual overrides must not make an Auto-Configure selection seem ineffective.
 for(const key of removed)delete proc.overrides[key];
 proc.selections[catId]=optId;
 env.settingEditTarget='smart';
 env.update();
 if(removed.length)env.notify(`${cat.name} → ${next.name}: ${removed.length} manuelle Prozess-Überschreibung(en) freigegeben; Automatik ist wieder sichtbar.`);
}
function vtext(value){return value!==null&&typeof value==='object'?display(value):String(value??'')}
function parseValue(value,expected){
  if(expected==='bool')return value==='true'||value===true;
  if(expected==='script'||typeof value!=='string')return value;
  const text=value.trim();
  if(text==='true')return true;
  if(text==='false')return false;
  return /^[-+]?\d+(?:[.,]\d+)?$/.test(text)?Number(text.replace(',','.')):value;
}

  return {applyAuto, autoList, catName, commitPending, newAutoOption, parseValue, resolve, resolveLegacy, storeActiveAutos, storeAuto, switchAutoOption, vtext, writeSetting};
}
