// Mehrfachauswahl, Zwischenablage, Zuordnung und Rechtsklickmenues.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {visibleProcesses} from '../core/process-utils.js';
import {processColour, modelColours, changesFor, assignProcess, processFor} from '../core/process-colors.js';
import {createdProcessStep} from '../core/process-variants.js';
import {marked, pick, withGroups} from '../core/selection.js';
import {showMenu} from '../ui/context-menu.js';
import {esc} from '../ui/process-dialog.js';
import {placement} from '../core/geometry.js';
import {plateModels} from '../core/plate-plan.js';
import {effectiveProcess} from '../core/slice-selection.js';

export function createSelectionMenus(env) {
// ---- Mehrfachauswahl, Zwischenablage und Rechtsklickmenü -----------------------------------------------------------
const modelMarks=new Set(),processMarks=new Set();
const markedModels=()=>{const list=plateModels(env.state);return withGroups(marked(modelMarks,env.state.ui.selected_model_id,list.map(m=>m.id)),list)};
const markedProcesses=()=>marked(processMarks,env.activeProcess()?.id,visibleProcesses(env.state.processes).map(p=>p.id));
function selectModel(key,mods={}){
  env.listFocus='model';
  env.state.ui.selected_model_id=pick(modelMarks,env.state.ui.selected_model_id,plateModels(env.state).map(m=>m.id),key,mods);
  env.toolOptions.cutHeight=null;env.update();
}
function assignByClick(key){
  if(!env.state.ui.process_colors||!env.assignProcessId||!key)return false;
  const processes=visibleProcesses(env.state.processes),models_=plateModels(env.state);
  if(!processes.some(p=>p.id===env.assignProcessId)){env.assignProcessId='';return false}
  const chosen=markedModels();
  assignTo(chosen.includes(key)?chosen:[key],env.assignProcessId);
  return true;
}
function assignTo(ids,processId){
  const result=changesFor(plateModels(env.state),ids,processId,visibleProcesses(env.state.processes),env.printerOf);
  if(result.error)env.notify(result.error,true);
  else if(result.changed.length){env.models.remember();assignProcess(result.changed,processId);env.update()}
}
function assignMenu(x,y,ids){
  const processes=visibleProcesses(env.state.processes),chosen=plateModels(env.state).filter(m=>ids.includes(m.id));
  const current=new Set(chosen.map(m=>effectiveProcess(m,processes,env.activeProcess()?.id)?.id));
  showMenu(x,y,processes.map(p=>({label:p.name,key:current.has(p.id)?'✓':'',run:()=>assignTo(ids,p.id)})));
}
/** Kopie des bisherigen Prozesses nur für die markierten Teile anlegen und zuweisen. */
function ownProcess(ids){
  const chosen=plateModels(env.state).filter(m=>ids.includes(m.id));
  const source=chosen.length&&effectiveProcess(chosen[0],visibleProcesses(env.state.processes),env.activeProcess()?.id);
  if(!source)return;
  const made=processFor(source,chosen,env.state.processes,env.id('proc'));
  // Der Hauptprozess wechselt; Zonenprozesse mit anderem Drucker bleiben ein Widerspruch.
  const result=changesFor(chosen,ids,made.id,[...visibleProcesses(env.state.processes),made],env.printerOf);
  if(result.error)return env.notify(result.error,true);
  env.models.remember(createdProcessStep(()=>env.state,made.id,env.state.active_process_id));
  env.state.processes.push(made);
  assignProcess(result.changed,made.id);
  env.state.active_process_id=made.id;processMarks.clear();env.update();
  env.notify(`Variante „${made.name}“ angelegt und zugewiesen. Änderungen daran gelten nur für diese Auswahl.`);
}
function processLegend(){
  if(!env.state.ui.process_colors||env.previewMode)return '';
  const processes=visibleProcesses(env.state.processes),usage=modelColours(plateModels(env.state),processes,env.activeProcess()?.id);
  const count=colour=>Object.values(usage).filter(c=>c===colour).length;
  return `<div class="process-legend"><strong>Prozess wählen, dann Teile anklicken</strong>${processes.map(p=>{const colour=processColour(processes,p.id);return `<button data-action="legend-process" data-id="${esc(p.id)}" class="${env.assignProcessId===p.id?'active':''}" aria-pressed="${env.assignProcessId===p.id}"><i style="background:${colour}"></i><span class="truncate">${esc(p.name)}</span><span class="meta">${count(colour)||''}</span></button>`}).join('')}</div>`;
}
function selectProcess(key,mods={}){
  env.listFocus='process';
  env.state.active_process_id=pick(processMarks,env.activeProcess()?.id,visibleProcesses(env.state.processes).map(p=>p.id),key,mods);
  env.update();
}
function selectAll(kind){
  const ids=kind==='process'?visibleProcesses(env.state.processes).map(p=>p.id):plateModels(env.state).map(m=>m.id);
  const set=kind==='process'?processMarks:modelMarks;
  set.clear();ids.forEach(x=>set.add(x));
  if(kind==='process'){if(!set.has(env.state.active_process_id))env.state.active_process_id=ids[0]}else if(!set.has(env.state.ui.selected_model_id))env.state.ui.selected_model_id=ids[0]||'';
  env.update();
}
function removeModels(){if(env.models.removeMany(markedModels())){modelMarks.clear();env.update()}}
function copyModels(){const ids=markedModels();env.modelClipboard=structuredClone(plateModels(env.state).filter(m=>ids.includes(m.id)));if(env.modelClipboard.length)env.setJobStatus(`${env.modelClipboard.length} Modell(e) kopiert`)}
function markModels(ids){modelMarks.clear();ids.forEach(x=>modelMarks.add(x))}
function pasteModels(){const made=env.models.insert(env.modelClipboard);if(made.length){markModels(made);env.update()}}
function duplicateModels(){const ids=markedModels();const made=env.models.insert(plateModels(env.state).filter(m=>ids.includes(m.id)));if(made.length){markModels(made);env.update()}}
async function copyMany(){
  const ids=markedModels();if(!ids.length)return;
  const answer=await env.askName('Wie viele Kopien?','5');if(!answer)return;
  const count=Number(answer.trim());
  if(!Number.isInteger(count)||count<1||count>200)return env.notify('Bitte eine ganze Zahl von 1 bis 200 eingeben.',true);
  const {made,missing}=env.models.copies(ids,count);
  if(made.length){markModels(made);env.update()}
  if(missing)env.notify(`Nur ${count-missing} von ${count} Kopien passen aufs Druckbett.`,true);
}
function groupModels(on){const ids=markedModels();if(on?env.models.group(ids):env.models.ungroup(ids)){markModels(ids);env.update()}}
async function renameModel(){
  const model=env.selectedModel();if(!model)return;
  const name=await env.askName('Modell umbenennen',model.name);
  if(env.models.rename(model.id,name))env.update();
}
async function reloadSelectedModel(){
  const model=env.selectedModel();if(!model?.path)return;
  const [stamp]=await env.fileStamps([model.path]);
  if(await env.reloadMesh(model.path))env.fileWatch.remember(model.path,stamp);
}
function meshProperties(){
  const model=env.selectedModel(),mesh=model&&env.meshes.get(model.path);if(!mesh)return;
  const size=placement(model,mesh,env.currentBed()).size.map(v=>v.toFixed(2)).join(' × ');
  env.openAppDialog({kind:'confirm',title:'Netzeigenschaften',message:`${model.name}\nDatei: ${model.path}\nGröße auf dem Bett: ${size} mm\nDreiecke: ${mesh.indices.length/3}\nPunkte: ${mesh.vertices.length/3}`,ok:'Schließen',cancel:'Zurück'});
}
async function deleteProcesses(){
  const ids=markedProcesses(),all=visibleProcesses(env.state.processes);
  if(ids.length<2)return false;
  if(ids.length>=all.length){env.notify('Mindestens ein Prozess muss bleiben.',true);return true}
  const names=all.filter(p=>ids.includes(p.id)).map(p=>`„${p.name}“`).join(', ');
  if(!await env.confirmRemove(`${ids.length} Prozesse löschen?\n${names}`))return true;
  env.state.processes=env.state.processes.filter(p=>!ids.includes(p.id));
  for(const m of env.state.models){
    if(ids.includes(m.process))delete m.process;
    if(m.zone_processes){m.zone_processes=m.zone_processes.filter(x=>!ids.includes(x));if(!m.zone_processes.length)delete m.zone_processes}
  }
  env.state.active_process_id=visibleProcesses(env.state.processes)[0].id;processMarks.clear();env.update();return true;
}
function duplicateProcesses(){
  const ids=markedProcesses();if(ids.length<2)return false;
  const made=env.state.processes.filter(p=>ids.includes(p.id)).map(p=>{const twin={...structuredClone(p),id:env.id('proc'),name:`${p.name} – Kopie`};delete twin.library_id;return twin});
  env.state.processes.push(...made);processMarks.clear();made.forEach(p=>processMarks.add(p.id));env.state.active_process_id=made.at(-1).id;env.update();
  env.notify(`${made.length} Kopien angelegt. Sie sind unabhängig von den Originalen.`);return true;
}
function modelMenu(key,x,y){
  if(!env.state||env.previewMode||env.modal||env.appDialog)return;
  env.listFocus='model';
  if(key&&!markedModels().includes(key))selectModel(key);
  const ids=key?markedModels():[],one=ids.length===1,some=ids.length>0,grouped=plateModels(env.state).some(m=>ids.includes(m.id)&&m.group);
  const paste={label:'Einfügen',key:'Strg+V',disabled:!env.modelClipboard.length,run:pasteModels};
  if(!some)return showMenu(x,y,[paste,{label:'Modell importieren …',run:()=>env.importModels()},null,{label:'Alle markieren',key:'Strg+A',disabled:!plateModels(env.state).length,run:()=>selectAll('model')},{label:'Alle anordnen',disabled:!plateModels(env.state).length,run:()=>env.handleAction('arrange-models',{dataset:{}})}]);
  showMenu(x,y,[
    {label:'Modell umbenennen …',disabled:!one,run:renameModel},
    {label:'Kopieren',key:'Strg+C',run:copyModels},
    paste,
    {label:'Duplizieren',run:duplicateModels},
    {label:'Mehrere Kopien …',run:()=>copyMany()},
    {label:'Entfernen',key:'Entf',run:removeModels},
    null,
    {label:'Prozess zuweisen …',run:()=>assignMenu(x,y,ids)},
    {label:one?'Neuer Prozess nur für dieses Teil':'Neuer Prozess nur für diese Teile',run:()=>ownProcess(ids)},
    null,
    {label:'Gruppieren',key:'Strg+G',disabled:ids.length<2,run:()=>groupModels(true)},
    {label:'Gruppierung auflösen',key:'Strg+Umschalt+G',disabled:!grouped,run:()=>groupModels(false)},
    null,
    {label:'In Einzelteile trennen',disabled:!one||!env.meshes.has(env.selectedModel()?.path),run:()=>env.handleAction('split-parts',{dataset:{}})},
    {label:'Modelltyp ändern …',disabled:!one||!typeTargets().length,run:()=>typeMenu(x,y)},
    {label:'Datei neu laden',disabled:!one,run:reloadSelectedModel},
    {label:'Netz prüfen und reparieren',disabled:!one,run:()=>{if(!(env.state.ui.dock_open&&env.state.ui.tool==='repair'))env.handleAction('select-tool',{dataset:{tool:'repair'}})}},
    {label:'Netzeigenschaften …',disabled:!one||!env.meshes.has(env.selectedModel()?.path),run:meshProperties},
  ]);
}
/** Andere Teile der Platte, überlappende zuerst. */
function typeTargets(){
  const model=env.selectedModel();
  if(!model||!env.meshes.has(model.path))return [];
  const bed=env.currentBed(),own=placement(model,env.meshes.get(model.path),bed);
  const touches=m=>{const b=placement(m,env.meshes.get(m.path),bed);return [0,1,2].every(a=>b.min[a]<own.max[a]&&own.min[a]<b.max[a])};
  return plateModels(env.state).filter(m=>m!==model&&env.meshes.has(m.path)).map(m=>({model:m,touches:touches(m)})).sort((a,b)=>b.touches-a.touches);
}
function typeMenu(x,y){
  const model=env.selectedModel();
  const apply=(kind,target)=>{if(env.models.changeType(model.id,target.id,kind)){modelMarks.clear();env.state.ui.dock_open=true;env.state.ui.tool='volumes';env.update()}};
  showMenu(x,y,[['ParameterModifier','Parameter-Modifikator'],['NegativeVolume','Negativvolumen'],['SupportEnforcer','Stützen erzwingen'],['SupportBlocker','Stützen blockieren'],['ModelPart','Zusätzliches Teil']].map(([kind,label])=>({label,run:()=>{
    const targets=typeTargets();
    if(targets.length===1)return apply(kind,targets[0].model);
    showMenu(x,y,targets.map(t=>({label:`${label} für „${t.model.name}“`,key:t.touches?'überlappt':'',run:()=>apply(kind,t.model)})));
  }})));
}
function processMenu(key,x,y){
  env.listFocus='process';
  if(!markedProcesses().includes(key))selectProcess(key);
  const many=markedProcesses().length>1;
  showMenu(x,y,[
    {label:'Prozesseinstellungen bearbeiten',disabled:many,run:()=>env.handleAction('open-process',{dataset:{}})},
    {label:'Neuer Prozess',run:()=>env.handleAction('add-process',{dataset:{}})},
    {label:'Neue Variante',disabled:many||!env.activeProcess()?.values,run:()=>env.handleAction('add-variant',{dataset:{}})},
    ...(!many&&env.activeProcess()?.variant?[
      {label:'Unterschiede zur Basis …',run:()=>env.handleAction('compare-base',{dataset:{}})},
      {label:'Alle Werte wie Basis',run:()=>env.handleAction('variant-reset-all',{dataset:{}})},
      {label:'Von Basis lösen',run:()=>env.handleAction('variant-detach',{dataset:{}})},
    ]:[]),
    {label:'Duplizieren',run:()=>env.handleAction('duplicate-process',{dataset:{}})},
    {label:'Löschen',key:'Entf',run:()=>env.handleAction('delete-process',{dataset:{}})},
    null,
    {label:'Prozesse vergleichen …',disabled:visibleProcesses(env.state.processes).length<2,run:()=>env.handleAction('compare-processes',{dataset:{}})},
  ]);
}
const typing=el=>el?.isContentEditable||el?.tagName==='TEXTAREA'||el?.tagName==='SELECT'||(el?.tagName==='INPUT'&&!['checkbox','radio','button','range'].includes(el.type));
/** Tasten für Modell- und Prozessliste. true = verarbeitet. */
function selectionKey(e){
  if(!env.state||env.modal||env.appDialog||env.previewMode||env.printerView||typing(e.target))return false;
  const key=e.key.toLowerCase(),ctrl=e.ctrlKey||e.metaKey;
  if(!ctrl&&(e.key==='Delete'||e.key==='Backspace')){
    if(env.listFocus==='process')env.handleAction('delete-process',{dataset:{}});else removeModels();
  }else if(ctrl&&key==='a')selectAll(env.listFocus);
  else if(ctrl&&key==='c'&&env.listFocus==='model'&&!String(globalThis.getSelection?.()||''))copyModels();
  else if(ctrl&&key==='v'&&env.listFocus==='model')pasteModels();
  else if(ctrl&&key==='g'&&env.listFocus==='model')groupModels(!e.shiftKey);
  else return false;
  e.preventDefault();return true;
}

  return {assignByClick, copyMany, deleteProcesses, duplicateModels, duplicateProcesses, markedModels, markedProcesses, modelMenu, processLegend, processMenu, removeModels, selectModel, selectProcess, selectionKey, typing};
}
