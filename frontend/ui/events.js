// Ereignisse der Oberflaeche: Klick, Eingabe, Tastatur und die Verteilung der Aktionen.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {clampSectionPosition} from '../core/section.js';
import {closeMenu, menuContains, menuOpen} from './context-menu.js';
import {setThemePreference} from './themes.js';
import {setAppearance} from '../core/filament-appearance.js';
import {renderSearchResults} from './process-dialog.js';
import {parseAreas, parsePlates} from '../core/printer-extras.js';
import {settingProblem} from '../core/advice.js';
import * as P from '../core/profiles.js';

export function createEvents(env) {
async function handleAction(action,el){
 if(action==='dlg-ok'){env.okAppDialog();return}
 if(action==='dlg-cancel'){env.cancelAppDialog();return}
 if(action==='delete-process'&&env.state&&await env.deleteProcesses())return;
 if(action==='duplicate-process'&&env.state&&env.duplicateProcesses())return;
 if(action==='open-export'){env.openModal('export');env.render();return;}
 if(action==='export-as'){env.closeModal();await (el.dataset.format==='3mf'?env.exportProject():env.exportMeshes(el.dataset.format));return;}
 if(action==='plugins-open'){env.openModal('plugins');env.render();await env.pluginPanel.open();return;}
 if(action.startsWith('plugin-')){await env.pluginPanel.action(action,el);return;}
 if(action==='flash-open'){env.openModal('firmware');env.render();await env.firmwarePanel.open();return;}
 if(action.startsWith('flash-')){await env.firmwarePanel.action(action);return;}
 if(action==='serial-open'){env.openModal('serial');env.render();await env.serialPanel.open();return;}
 if(action.startsWith('serial-')){await env.serialPanel.action(action,el);return;}
 if(action!=='auto-menu')env.autoConfigActions.view.autoMenu='';if(env.workbenchAction(action,el))return;const handled=env.features.action(action,el);if(handled){await handled;return}const proc=env.activeProcess(),bundle=env.currentProfile(),p=bundle.profile;const run=env.actionTable[action];if(run){await run({proc,el,bundle,p,action});return}
 if(await env.helpAction(action,el))return;
 env.notify(`Unbekannte Aktion: ${action}`,true);
}
function renamePlate(plate){
  const tab=[...env.app.querySelectorAll('.plate-tab')].find(b=>b.dataset.id===plate);
  if(tab)env.features.renamePlate(tab);
}
/** Alle Ereignisse der Oberflaeche. */
function bindEvents(){
document.addEventListener('pointerdown',e=>{if(e.button===0)env.pointerDown=true},true);
for(const type of ['pointerup','pointercancel'])document.addEventListener(type,()=>{env.pointerDown=false;if(env.renderQueued)env.scheduleRender()},true);
env.app.addEventListener('click',e=>{
  if(e.target.closest('[data-model-enabled]'))return;
  const el=e.target.closest('[data-action]');
  if(!el||(el.dataset.action==='click-backdrop'&&e.target!==el))return;
  if(el.dataset.action==='pick-model')return env.selectModel(el.dataset.id,{ctrl:e.ctrlKey||e.metaKey,shift:e.shiftKey});
  if(el.dataset.action==='pick-process')return env.selectProcess(el.dataset.id,{ctrl:e.ctrlKey||e.metaKey,shift:e.shiftKey});
  handleAction(el.dataset.action,el);
});
env.app.addEventListener('dblclick',e=>{
  if(e.target.closest('[data-edit="process"]'))return env.openProcess();
  const tab=e.target.closest('.plate-tab');
  // Der erste Klick hat neu gezeichnet: den aktuellen Reiter nehmen.
  if(tab)setTimeout(()=>renamePlate(tab.dataset.id),30);
});
// Das Browsermenü nur in Textfeldern zulassen (Ausschneiden, Kopieren, Einfügen).
document.addEventListener('contextmenu',e=>{if(!env.typing(e.target))e.preventDefault()});
document.addEventListener('pointerdown',e=>{if(menuOpen()&&!menuContains(e.target))closeMenu()},true);
// Letzter Schritt fürs Absturzprotokoll: nur der Name der angeklickten Aktion, keine Inhalte.
document.addEventListener('click',e=>{const step=e.target?.closest?.('[data-action]')?.dataset?.action;if(step&&window.__TAURI__)env.invoke('ui_step',{step}).catch(()=>{})},true);
globalThis.addEventListener?.('blur',closeMenu);
env.app.addEventListener('contextmenu',e=>{
  const tab=e.target.closest('.plate-tab');
  if(tab){e.preventDefault();return renamePlate(tab.dataset.id)}
  const row=e.target.closest('[data-action="pick-model"],[data-action="pick-process"]');
  if(row)return (row.dataset.action==='pick-model'?env.modelMenu:env.processMenu)(row.dataset.id,e.clientX,e.clientY);
  if(e.target.closest('[data-keep-scroll="models"]'))env.modelMenu('',e.clientX,e.clientY);
});
env.app.addEventListener('input',e=>{
  const live=e.target.dataset.live;
  if(live==='printer-filter'||live==='material-filter'||live==='assign-filter'||live==='wizard-filter'||live==='cr3d-filter'||live==='printer-material-filter'||live==='wizard-mat-filter'){
    if(live==='wizard-mat-filter')env.wizard.model.matQuery=e.target.value;else if(live==='printer-material-filter')env.printerMaterialFilter=e.target.value;else if(live==='wizard-filter')env.wizard.model.query=e.target.value;else if(live==='cr3d-filter')env.cr3d.model.query=e.target.value;else if(live==='printer-filter')env.printerFilter=e.target.value;else if(live==='material-filter')env.materialFilter=e.target.value;else env.autoConfigActions.view.assignFilter=e.target.value;
    clearTimeout(env.searchTimer);env.searchTimer=setTimeout(()=>{env.render();const box=document.querySelector(`[data-live="${live}"]`);if(box){box.focus();box.setSelectionRange(box.value.length,box.value.length)}},250);
    return;
  }
  if(env.favorites.live(e))return;
  if(live!=='search')return;
  env.settingSearch=e.target.value;
  clearTimeout(env.searchTimer);
  env.searchTimer=setTimeout(()=>{const box=env.$('#search-results');if(box)box.innerHTML=renderSearchResults(env.settingSearch,env.catalogByKey)},90);
});
env.app.addEventListener('input',e=>{
 if(e.target.dataset.section!=='position')return;
 env.sectionState.position=clampSectionPosition(e.target.value,env.currentBed(),env.sectionState.orientation);
 const number=env.$('#section-number'),slider=env.$('#section-range'),label=env.$('#section-value');if(number&&number!==e.target)number.value=env.sectionState.position;if(slider&&slider!==e.target)slider.value=env.sectionState.position;if(label)label.textContent=env.sectionState.position.toFixed(2);
 env.viewport?.setSection(env.sectionState);
});
env.app.addEventListener('input',e=>{
 const key=e.target.dataset.preview;
 if(key==='move'&&env.preview&&env.previewMode){env.stopPlayback();env.previewView.move=Number(e.target.value)>=Number(e.target.max)?null:Number(e.target.value);env.showMoves();env.viewport?.setToolpath(env.preview,{...env.previewView});return}
 if(!['layer','minLayer'].includes(key)||!env.preview||!env.previewMode)return;
 const value=Math.max(0,Math.min(env.preview.layers.length-1,Number(e.target.value)));
 if(key==='layer'){env.previewView.move=null;env.stopPlayback();env.previewView.layer=value;env.previewView.minLayer=Math.min(env.previewView.minLayer||0,value)}else{env.previewView.minLayer=Math.min(value,env.previewView.layer);e.target.value=env.previewView.minLayer}
 const lower=env.$('#preview-min-layer');if(lower)lower.value=env.previewView.minLayer;const lowerLabel=env.$('#preview-min-label');if(lowerLabel)lowerLabel.textContent=String(env.previewView.minLayer+1);
 const label=env.$('#preview-layer-label'),height=env.$('#preview-layer-height');if(label)label.textContent=`${env.previewView.layer+1} / ${env.preview.layers.length}`;
 if(height)height.textContent=env.preview.layers[env.previewView.layer].z?.toFixed(2)||'--';
 env.showMoves();const info=env.viewport?.setToolpath(env.preview,{...env.previewView}),note=env.$('#stage-note');if(note&&info)note.textContent=`${info.shown} Werkzeugwege${info.total>info.shown?' (gekuerzt)':''}`;
});
env.app.addEventListener('input',e=>{const field=e.target.dataset.filterSelect;if(!field)return;const select=env.app.querySelector(`select[data-field="${field}"]`);if(!select)return;const query=e.target.value.trim().toLocaleLowerCase();for(const option of select.options){if(option.value)option.hidden=!option.textContent.toLocaleLowerCase().includes(query)}});
env.app.addEventListener('change',async e=>{const el=e.target,field=el.dataset.field;
  if(el.id==='serial-control-enable'||el.id==='serial-jog-step'){await env.serialPanel.action(el.id==='serial-control-enable'?'serial-control-toggle':'serial-jog-step',el);return;}
 if(el.dataset.live)return;
 for(const handle of env.earlyChange)if(handle(el))return;
 if(el.dataset.section){const key=el.dataset.section;if(key==='orientation'){
   if(!/^[+-][XYZ]$/.test(el.value))return;env.sectionState.orientation=el.value;env.sectionState.position=env.sectionCenter(el.value);env.sectionState.initialized=true;
 }else if(key==='position'){env.sectionState.position=clampSectionPosition(el.value,env.currentBed(),env.sectionState.orientation)}
 else if(['enabled','showPlane','showGizmo'].includes(key)){env.sectionState[key]=el.checked;if(key==='enabled'&&!el.checked)env.sectionState.pickPoint=false;if(key==='enabled'&&el.checked&&!env.sectionState.initialized){env.sectionState.position=env.sectionCenter(env.sectionState.orientation);env.sectionState.initialized=true}}
 env.scheduleRender();return;}
 if(el.dataset.preview==='move'||el.dataset.preview==='rate'){
  if(el.dataset.preview==='rate')env.previewView.rate=Number(el.value);
  return;
 }
 if(el.dataset.preview){const key=el.dataset.preview;env.previewView[key]=['layer','minLayer'].includes(key)?Number(el.value):el.type==='checkbox'?el.checked:el.value;if(key==='layer')env.previewView.minLayer=Math.min(env.previewView.minLayer||0,env.previewView.layer);if(key==='minLayer')env.previewView.minLayer=Math.min(env.previewView.minLayer,env.previewView.layer);env.scheduleRender();return}
 if(env.workbenchChange(el)||env.nozzleValues.change(el)||env.features.change(el)||env.wizard.change(el)||env.cr3d.change(el))return;
 const bundle=env.currentProfile(),proc=env.activeProcess();
 if(el.dataset.field==='update-repo'){env.state.ui.update_repo=el.value.trim();env.update();return}
 for(const handle of env.lateChange)if(handle(el,proc))return;
 if(el.dataset.tempSeries){const num=v=>Number(String(v).replace(',','.'));
  env.editTemps(t=>{const r=t[el.dataset.tempSeries]?.[Number(el.dataset.tempRow)];if(!r)return;const c=Number(el.dataset.tempCol),n=num(el.value);if(!Number.isFinite(n))return;
   r[c]=c===0?Math.max(el.dataset.tempSeries==='chamber'?2:3,Math.round(n)):Math.max(0,Math.min(500,n));t[el.dataset.tempSeries].sort((a,b)=>a[0]-b[0])});return}
 if(el.dataset.fanField||el.dataset.fanRow!==undefined){
  const num=v=>{const n=Number(String(v).replace(',','.'));return Number.isFinite(n)?n:0};
  env.editFans(f=>{const fan=f[env.toolListsActions.view.activeFan];if(!fan)return;
   if(el.dataset.fanField==='name')fan.name=el.value.trim();
   else if(el.dataset.fanField==='index')fan.index=Math.max(0,Math.round(num(el.value)));
   else{const r=fan.setpoints[Number(el.dataset.fanRow)];if(!r)return;const c=Number(el.dataset.fanCol);r[c]=c===0?Math.max(1,Math.round(num(el.value))):Math.min(100,Math.max(0,num(el.value)));fan.setpoints.sort((a,b)=>a[0]-b[0])}});
  return}
 if(el.dataset.setting&&el.dataset.slot!==undefined){env.highlightKey='';
  // Wert eines Extruders: nur seine Stelle aendern, die anderen Werkzeuge behalten ihre Werte.
  const parts=el.dataset.all.split(';').map(s=>s.trim()),slot=Number(el.dataset.slot);
  parts[slot]=el.dataset.type==='bool'?String(el.checked):el.value.trim();
  env.writeSetting(el.dataset.setting,parts.map(v=>env.parseValue(v,el.dataset.type==='bool'?'bool':'')),proc,env.processProfile(proc));return}
 if(el.dataset.setting){env.highlightKey='';const entered=el.value,key=el.dataset.setting;env.writeSetting(key,el.dataset.type==='bool'?el.checked:env.parseValue(el.value,el.dataset.type),proc,env.processProfile(proc));const wrong=settingProblem(key,entered,env.printerOf(proc)?.settings?.nozzle_diameter??proc?.values?.nozzle_diameter);if(wrong)env.notify(wrong,true);return}
 if(el.dataset.assignmentKey){const o=env.option();if(o)o.assignments[el.dataset.assignmentKey]=env.parseValue(el.value,env.catalogByKey.get(el.dataset.assignmentKey)?.type);env.update();return}
 if(el.dataset.baseKey){bundle.profile.base_parameters[el.dataset.baseKey]=env.parseValue(el.value,env.catalogByKey.get(el.dataset.baseKey)?.type);env.update();return}
 if(el.dataset.assignKey){if(env.autoConfigActions.view.assignDraft)env.autoConfigActions.view.assignDraft[el.dataset.assignKey]=el.value;return}
 if(el.dataset.printerEngine!==undefined){const pr=env.state.printers.find(x=>x.id===env.libraryActions.view.printerEdit);if(!pr||!el.value)return;
  // Nur die Struktur wechselt (Werkzeuganzahl). Die Druckerwerte bleiben die eigenen.
  pr.engine=P.neutralSkeleton(Number(el.value));env.baseKey='';env.update();env.notify(`${pr.engine.tools} Werkzeug(e) eingestellt. Druckerwerte bleiben unverändert.`);return}
 if(el.dataset.printerNet){const pr=env.printerOf(proc);if(!pr)return;if(el.dataset.printerNet==='secret')env.features.setPrinterSecret(pr.id,el.value);else pr[el.dataset.printerNet]=el.value.trim();env.update();return}
 if(el.dataset.printerSetting||el.dataset.materialSetting){
  const owner=el.dataset.printerSetting?env.state.printers.find(x=>x.id===env.libraryActions.view.printerEdit):env.state.filaments.find(x=>x.id===env.libraryActions.view.filamentEdit);
  const key=el.dataset.printerSetting||el.dataset.materialSetting;
  if(owner?.settings)owner.settings[key]=el.dataset.type==='bool'?el.checked:env.parseValue(el.value,el.tagName==='TEXTAREA'?'script':'');
  env.update();return}
 if(el.dataset.qualityName){const q=env.state.printers.find(x=>x.id===env.libraryActions.view.printerEdit)?.qualities?.find(x=>x.id===el.dataset.qualityName);if(q)q.name=el.value.trim()||q.name;env.update();return}
 if(el.hasAttribute('data-material-maker')){env.materialMaker=el.value;env.render();return}
 if(el.hasAttribute('data-printer-material-sort')){env.printerMaterialSort=el.value==='manufacturer'?'manufacturer':'type';env.render();return}
 if(el.dataset.printerMaterial){const pr=env.state.printers.find(x=>x.id===env.libraryActions.view.printerEdit);if(!pr)return;const m=el.dataset.printerMaterial;const disabled=new Set(pr.disabled_materials||[]);el.checked?disabled.delete(m):disabled.add(m);pr.disabled_materials=[...disabled];if(!el.checked&&pr.default_material===m)pr.default_material='';env.update();return}
 if(el.dataset.materialAppearance){const f=env.state.filaments.find(p=>p.id===env.libraryActions.view.filamentEdit);if(f)setAppearance(f,el.dataset.materialAppearance,el.type==='checkbox'?el.checked:el.value);env.update();return}
 if(el.dataset.filamentVar){const pool=[...env.state.filaments,...env.state.printers.flatMap(p=>p.material_profiles||[])];const f=pool.find(p=>p.id===env.libraryActions.view.filamentEdit);if(f){(f.vars??={})[el.dataset.filamentVar]=el.value===''?'':Number(el.value)}env.update();return}
 if(el.dataset.filamentField){const f=env.state.filaments.find(p=>p.id===env.libraryActions.view.filamentEdit);if(f)f[el.dataset.filamentField]=el.type==='checkbox'?el.checked:el.type==='number'?(el.value===''?'':Number(el.value)):el.value;env.update();return}
 if(env.expertRules.change(el))return;
 if(el.dataset.printerList){const p=env.state.printers.find(p=>p.id===env.libraryActions.view.printerEdit);if(p){const v=el.dataset.printerList==='plates'?parsePlates(el.value):parseAreas(el.value);if(Array.isArray(v)){p.plates=v;if(!v.includes(p.bed_type))p.bed_type=''}else{if(v.errors.length)env.notify(v.errors.join(' · '),true);else p.exclude_areas=v.areas}}env.update();return}
 if(el.dataset.printerField){const p=env.state.printers.find(p=>p.id===env.libraryActions.view.printerEdit);if(p)p[el.dataset.printerField]=el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.value;env.update();return}
 if(!field)return;
 const handleField=env.fieldTable[field];
 if(handleField&&await handleField({el,proc,bundle}))return;
 env.update();
});
env.$('#profile-upload').addEventListener('change',async e=>{const f=e.target.files[0];e.target.value='';await env.importFile(f)});
document.addEventListener('change',e=>{if(e.target?.dataset?.pluginSetting)env.pluginPanel.change(e.target)});
document.addEventListener('change',e=>{if(e.target?.dataset?.flash)env.firmwarePanel.change(e.target)});
document.addEventListener('input',e=>{if(env.appDialog&&e.target?.id==='dlg-input')env.appDialog.value=e.target.value});
document.addEventListener('input',e=>{env.zones.input(e.target);env.sliceSelect.input(e.target);env.gcodeEditor.input(e.target)});
document.addEventListener('keydown',e=>{
  if(env.appDialog){
    if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();env.cancelAppDialog()}
    else if(e.key==='Enter'&&e.target?.tagName!=='BUTTON'){e.preventDefault();e.stopImmediatePropagation();env.okAppDialog()}
    return;
  }
  // Neu laden und Drucken der Oberfläche gehören nicht zum Programm.
  if(e.key==='F5'||((e.ctrlKey||e.metaKey)&&['r','p'].includes(e.key.toLowerCase()))){e.preventDefault();return}
  if(e.key==='Escape'&&menuOpen()){closeMenu();return}
  if(e.key==='Escape'&&env.assignProcessId&&!env.modal){env.assignProcessId='';env.render();return}
  if(env.selectionKey(e))return;
  if(e.key==='F2'&&!env.modal&&env.state){e.preventDefault();renamePlate(env.state.ui.active_plate);return;}
  if(e.key==='Escape'&&env.sectionState.pickPoint){env.sectionState.pickPoint=false;env.scheduleRender();return;}
  if(e.key==='Escape'&&env.modal){
    if(env.modal==='process'&&env.settingSearch){env.settingSearch='';env.render()}
    else if(env.modal==='process')env.closeProcess(false);
    else env.closeModal();
  }
  if(!e.ctrlKey)return;
  const key=e.key.toLowerCase();
  if(key==='s'){e.preventDefault();document.activeElement?.blur?.();env.sync();if(env.state)env.features.action('project-save',{dataset:{}})}
  if((key==='z'||key==='y')&&!env.modal&&!e.target.matches?.('input,textarea')){e.preventDefault();if(key==='y'||e.shiftKey?env.models.redo():env.models.undo())env.update()}
});
globalThis.addEventListener?.('beforeunload',()=>{if(env.saveTimer)env.sync()});
// Design ist eine eigenstaendige GUI-Einstellung, kein Prozessparameter.
document.addEventListener('change', event=>{
  if (event.target?.id !== 'simpliy-theme') return;
  event.stopImmediatePropagation();
  setThemePreference(event.target.value);
}, true);
}

  return {bindEvents, handleAction, renamePlate};
}
