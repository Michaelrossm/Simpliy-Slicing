// Dialoge: Rueckfragen, Prozessfenster, Hilfe und die Dialoginhalte.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {updateChannel} from '../actions/app-update.js';
import {esc} from './process-dialog.js';
import {renderMaterials} from './feature-panels.js';
import * as P from '../core/profiles.js';
import * as ML from '../core/material-list.js';
import {shell} from './dialog-shell.js';
import {renderHelp, renderEngine, fmtMB} from './help-dialog.js';
import {renderPrusaPresetsDialog} from './prusa-presets-dialog.js';
import {renderPrinterManager, renderMaterialLibrary} from './profile-ui.js';

export function createAppDialogs(env) {
function openAppDialog(spec){
  return new Promise(resolve=>{
    if(env.appDialog)env.appDialog.resolve(env.appDialog.kind==='prompt'?'':false);
    env.appDialog={...spec,resolve};
    env.render();
  });
}
function closeAppDialog(result){
  const d=env.appDialog;if(!d)return;
  env.appDialog=null;env.render();d.resolve(result);
}
function okAppDialog(){if(env.appDialog)closeAppDialog(env.appDialog.kind==='prompt'?(env.appDialog.value||''):true)}
function cancelAppDialog(){if(env.appDialog)closeAppDialog(env.appDialog.kind==='prompt'?'':false)}
function renderAppDialog(){
  const d=env.appDialog;
  return `<div class="overlay app-dialog-layer"><section class="dialog app-dialog" role="alertdialog" aria-modal="true" aria-label="${esc(d.title)}">
    <div class="dialog-head"><div><h2>${esc(d.title)}</h2></div></div>
    <div class="dialog-body app-dialog-body">${d.message?`<div class="dlg-text">${esc(d.message)}</div>`:''}${d.kind==='prompt'?`<input id="dlg-input" class="dlg-input" type="text" value="${esc(d.value||'')}" autocomplete="off" spellcheck="false">`:''}</div>
    <div class="dialog-foot"><span class="grow"></span><button data-action="dlg-cancel">${esc(d.cancel||'Abbrechen')}</button><button class="primary" data-action="dlg-ok">${esc(d.ok||'OK')}</button></div>
  </section></div>`;
}
function focusAppDialog(){
  if(!env.appDialog||env.appDialog.focused)return;
  const el=document.getElementById('dlg-input')||env.app.querySelector?.('[data-action=dlg-ok]');
  if(!el)return;
  env.appDialog.focused=true;el.focus?.({preventScroll:true});el.select?.();
}
/** Ja/Nein-Frage. `opts`: title, ok, cancel (Beschriftung der Knoepfe). */
function confirmRemove(message,opts={}){
  if(window.__nativeDialogs)return window.confirm(message);
  return openAppDialog({kind:'confirm',title:opts.title||'Bitte bestätigen',message,ok:opts.ok,cancel:opts.cancel});
}
/** Name abfragen; leer = abgebrochen. */
function askName(question,proposal){
  if(window.__nativeDialogs){const answer=window.prompt(question,proposal||'');return Promise.resolve(answer?answer.trim():'')}
  return openAppDialog({kind:'prompt',title:question,message:'',value:proposal||''}).then(v=>String(v||'').trim());
}
function openModal(name){
  if(env.modal==='process'&&name!=='process')env.modalReturn='process';
  env.modal=name;
}
function closeModal(){
  env.modal=env.modalReturn;
  env.modalReturn='';
  env.render();
}
function processAssignments(){return Object.fromEntries(env.state.models.map(m=>[m.id,m.process??null]))}
function openProcess(){
  if(env.modal!=='process'&&env.modalReturn!=='process'){
    env.dialogSnapshot=JSON.stringify({profiles:env.state.profiles,processes:env.state.processes,active_profile_id:env.state.active_profile_id,active_process_id:env.state.active_process_id,model_assignments:processAssignments()});
    env.settingEditTarget='smart';
    env.settingSearch='';
    env.highlightKey='';
  }
  env.modal='process';
  env.modalReturn='';
  env.render();
}
async function closeProcess(keep){
  if(!keep&&env.dialogSnapshot){
    const before=JSON.parse(env.dialogSnapshot);
    const now={profiles:env.state.profiles,processes:env.state.processes,active_profile_id:env.state.active_profile_id,active_process_id:env.state.active_process_id,model_assignments:processAssignments()};
    if(JSON.stringify(now)!==env.dialogSnapshot){
      if(!await confirmRemove('Alle Änderungen an den Prozesseinstellungen seit dem Öffnen gehen verloren, auch eingelesene Konfigurationen, die noch nicht mit „Prozess speichern“ gesichert wurden.',{title:'Änderungen verwerfen?',ok:'Verwerfen',cancel:'Weiter bearbeiten'}))return;
      const assignments=before.model_assignments;delete before.model_assignments;Object.assign(env.state,before);for(const model of env.state.models){if(assignments[model.id]==null)delete model.process;else model.process=assignments[model.id]}
    }
  }
  env.dialogSnapshot=null;
  env.settingEditTarget='smart';
  env.modal=env.modalReturn='';
  env.update();
  if(keep)await env.reconcileNozzles();
}
function renderPrusaPresets(){return renderPrusaPresetsDialog({state:env.state,prusaPrinters:env.prusaPrinters,prusaProfiles:env.prusaProfiles,materialsHtml:(sel,print)=>renderMaterials({tools:env.toolCount(),preset:sel,filaments:print?.filament_profiles||[],bundle:env.layersOf(env.state.ui.active_plate)[0].bundle,assigned:env.state.tool_materials,library:env.state.filaments})})}
function renderProfileDialog(){const bundle=env.currentProfile(),p=bundle.profile,cats=env.orderedCats(bundle),cat=cats.find(c=>c.id===env.profileEditorActions.view.editCat)||cats[0];env.profileEditorActions.view.editCat=cat?.id||'';const opt=cat?.options.find(o=>o.id===env.profileEditorActions.view.editOpt)||cat?.options[0];env.profileEditorActions.view.editOpt=opt?.id||'';
 const header=`<div class="row wrap"><div class="grow" style="min-width:250px"><label>Aktives Simpliy-Profil</label><select data-field="active-profile">${env.state.profiles.map(p=>`<option value="${esc(p.manifest.profile_id)}" ${p.manifest.profile_id===bundle.manifest.profile_id?'selected':''}>${esc(p.profile.name)}</option>`).join('')}</select></div><button data-action="open-prusa-presets">Prusa Standardprofile</button><button data-action="select-mk3s-builtin">MK3S-Teilprofil</button><button data-action="new-profile">+ Neues Profil</button><button data-action="clone-profile">Duplizieren</button><button data-action="remove-profile" class="danger">Löschen</button><button data-action="import-profile">Prusa-/Simpliy-Profil importieren</button><button class="primary" data-action="export-profile">.simpliyprofile speichern</button></div><div class="row" style="margin:10px 0 14px"><div class="grow"><label>Profilname</label><input data-field="profile-name" value="${esc(p.name)}"></div><span class="pill">Engine-Ziel: ${esc(bundle.manifest.engine_target||'3.0.x')}</span></div>
 <div class="tab-row">${[['auto','Auto-Configure'],['basis','Basisparameter'],['effektiv','Effektive Werte'],['vergleich','Profilvergleich']].map(([id,label])=>`<button class="${env.profileEditorActions.view.profilePanel===id?'active':''}" data-action="profile-panel" data-panel="${id}">${label}</button>`).join('')}</div>`;
 let body='';if(env.profileEditorActions.view.profilePanel==='auto')body=renderAutoEditor(cats,cat,opt);if(env.profileEditorActions.view.profilePanel==='basis')body=renderBaseEditor(p);if(env.profileEditorActions.view.profilePanel==='effektiv')body=renderEffective();if(env.profileEditorActions.view.profilePanel==='vergleich')body=renderComparison();
 return shell('Profile und Auto-Konfiguration',`Beliebig viele Kategorien, Optionen und Mehrfachzuweisungen · eigenes Simpliy-Format`,`${header}<div style="margin-top:13px">${body}</div>`,`<button data-action="open-process">Prozessdialog</button>`)}
function renderAutoEditor(cats,cat,opt){const assigns=opt?.assignments||{};const shownCatalog=env.catalog;return `<div class="editor-grid">
 <div class="editor-col"><h3>Kategorien (${cats.length})</h3><div class="muted tiny">Von oben nach unten steigt die Priorität.</div><div class="edit-list">${cats.map(c=>`<button class="edit-entry ${c.id===env.profileEditorActions.view.editCat?'active':''}" data-action="choose-cat" data-id="${esc(c.id)}"><b>${esc(c.name)}</b><div class="meta">${c.options.length} Optionen</div></button>`).join('')}</div><div class="editor-tools"><button data-action="add-category">+ Hinzufügen</button><button data-action="duplicate-category">Kopieren</button><button data-action="delete-category" class="danger">Löschen</button><button data-action="move-category" data-dir="-1">↑</button><button data-action="move-category" data-dir="1">↓</button></div>${cat?`<div class="form-field"><label>Kategorie umbenennen</label><input data-field="category-name" value="${esc(cat.name)}"></div>`:''}</div>
 <div class="editor-col"><h3>Optionen (${cat?.options.length||0})</h3><div class="edit-list">${(cat?.options||[]).map(o=>`<button class="edit-entry ${o.id===env.profileEditorActions.view.editOpt?'active':''}" data-action="choose-opt" data-id="${esc(o.id)}">${esc(o.name)}<div class="meta">${Object.keys(o.assignments||{}).length} Parameter</div></button>`).join('')}</div><div class="editor-tools"><button data-action="add-option" ${!cat?'disabled':''}>+ Option</button><button data-action="duplicate-option" ${!opt?'disabled':''}>Kopieren</button><button data-action="delete-option" class="danger" ${!opt?'disabled':''}>Löschen</button><button data-action="move-option" data-dir="-1" ${!opt?'disabled':''}>↑</button><button data-action="move-option" data-dir="1" ${!opt?'disabled':''}>↓</button></div>${opt?`<div class="form-field"><label>Optionsname</label><input data-field="option-name" value="${esc(opt.name)}"></div><button class="small" data-action="select-default-option">Als Standard auswählen</button>`:''}</div>
 <div class="editor-col"><h3>${esc(cat?.name||'Kategorie auswählen')} ${opt?`→ ${esc(opt.name)}`:''}</h3><div class="hint" style="margin-bottom:13px">Auto-Configure ist eine Sammlung von Parameter-Abweichungen. <b>Alle Werte bearbeitest du auch direkt in den normalen Prozess-Registern</b>: oben „Änderungen speichern in“ auf diese Kategorie stellen. Bereits zugewiesene Werte können hier zusätzlich geprüft oder entfernt werden.</div>${opt?`<button class="primary" data-action="edit-option-in-tabs" style="margin-bottom:12px">Diese Option in den Einstellungs-Registern bearbeiten</button>`:''}
 ${opt?`<table class="assign-table"><thead><tr><th>Parameter</th><th>Wert</th><th></th></tr></thead><tbody>${Object.entries(assigns).map(([key,value])=>`<tr><td title="${esc(key)}">${esc(env.catalogByKey.get(key)?.label||key)}<div class="muted tiny">${esc(key)}</div></td><td><input data-assignment-key="${esc(key)}" value="${esc(env.vtext(value))}"></td><td><button class="danger" data-action="delete-assignment" data-key="${esc(key)}">×</button></td></tr>`).join('')}</tbody></table><div class="divider"></div><label>Parameter hinzufügen</label><div class="row"><input id="new-param-key" list="keys-list" placeholder="Schlüssel: z. B. layer_height"><datalist id="keys-list">${shownCatalog.map(c=>`<option value="${esc(c.key)}">${esc(c.label)}</option>`).join('')}</datalist><input id="new-param-value" placeholder="Wert" style="max-width:100px"><button class="primary" data-action="add-assignment">+</button></div>`:`<div class="hint">Bitte eine Kategorie und eine Option anlegen oder auswählen.</div>`}
 <div class="divider"></div><div class="helper">Eigene Schlüssel unter <code>simpliy.*</code> werden nicht an die Engine übergeben. Alle anderen Werte prüft Simpliy vor dem Slicen.</div></div>
 </div>`}
function renderBaseEditor(profile){const base=profile.base_parameters;return `<div class="row space"><div><h3 class="section-title">Basiswerte (${Object.keys(base).length})</h3><p class="muted tiny">Importierte Prusa-Werte bleiben als Rohwerte erhalten. Hier lassen sie sich ändern.</p></div><button data-action="show-effective">Wirksame Werte prüfen</button></div><div style="max-height:430px;overflow:auto">${Object.entries(base).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`<div class="base-row"><div class="truncate" title="${esc(k)}">${esc(env.catalogByKey.get(k)?.label||k)}<div class="muted tiny">${esc(k)}</div></div><input data-base-key="${esc(k)}" value="${esc(env.vtext(v))}"><button class="small danger" data-action="delete-base" data-key="${esc(k)}">×</button></div>`).join('')}</div><div class="divider"></div><label>Basisparameter hinzufügen</label><div class="row"><input id="new-base-key" list="base-keys" placeholder="Prusa-Schlüssel"><datalist id="base-keys">${env.catalog.map(c=>`<option value="${esc(c.key)}">${esc(c.label)}</option>`).join('')}</datalist><input id="new-base-value" placeholder="Wert"><button data-action="add-base" class="primary">Hinzufügen</button></div>`}
function renderEffective(){const eff=env.resolve();const rows=Object.entries(eff.values).sort(([a],[b])=>a.localeCompare(b));return `<h3 class="section-title">Wirksame Werte für ${esc(env.activeProcess().name)} (${rows.length})</h3><p class="muted small-text">Bei mehrfacher Zuweisung gewinnt die letzte Kategorie, danach der manuelle Prozess-Override.</p><div style="max-height:470px;overflow:auto"><table class="effective-table"><thead><tr><th>Prusa-Schlüssel</th><th>Wert</th><th>Quelle / Konflikte</th></tr></thead><tbody>${rows.map(([k,v])=>`<tr><td>${esc(k)}</td><td>${esc(env.vtext(v))}</td><td>${esc(eff.sources[k]||'')} ${eff.history[k].length>1?`<span class="warn-inline">(${eff.history[k].length} Zuweisungen)</span>`:''}<div class="muted tiny">${eff.history[k].length>1?esc(eff.history[k].map(x=>`${x.origin}: ${env.vtext(x.value)}`).join(' · ')):''}</div></td></tr>`).join('')}</tbody></table></div>`}
function renderComparison(){const current=env.currentProfile(),other=env.state.profiles.find(p=>p.manifest.profile_id!==current.manifest.profile_id);if(!other)return `<div class="hint">Lege ein weiteres Profil an, um Unterschiede zu vergleichen.</div>`;const a=current.profile.base_parameters,b=other.profile.base_parameters,keys=[...new Set([...Object.keys(a),...Object.keys(b)])].sort();return `<h3 class="section-title">Basisparameter-Vergleich: ${esc(current.profile.name)} ↔ ${esc(other.profile.name)}</h3><div style="max-height:450px;overflow:auto"><table class="effective-table"><thead><tr><th>Parameter</th><th>Aktiv</th><th>Vergleichsprofil</th></tr></thead><tbody>${keys.filter(k=>env.vtext(a[k])!==env.vtext(b[k])).map(k=>`<tr><td>${esc(k)}</td><td>${esc(env.vtext(a[k]??'–'))}</td><td>${esc(env.vtext(b[k]??'–'))}</td></tr>`).join('')}</tbody></table></div>`}
function renderPrinterDialog(){
 const p=env.state.printers.find(x=>x.id===(env.libraryActions.view.printerEdit||env.state.active_printer_id))||env.state.printers[0];env.libraryActions.view.printerEdit=p?.id||'';
 if(p&&!p.settings)return shell('Drucker verwalten','Wird vorbereitet','<p>Die Druckerwerte werden angelegt, sobald die Engine bereit ist.</p>');
 const e=p?.engine||{};
 return shell('Drucker verwalten','Eigene Drucker mit allen Druckereinstellungen, Qualitäten und Materialfreigaben',
  renderPrinterManager({printers:env.state.printers,printer:p,materials:[...env.state.filaments.filter(m=>!(p?.material_profiles||[]).some(x=>x.id===m.id)),...(p?.material_profiles||[])],byKey:env.catalogByKey,filter:env.printerFilter,matFilter:env.printerMaterialFilter,matSort:env.printerMaterialSort,tools:P.toolsOf(e)}),
  `<button data-action="set-default-printer">Als aktiven Drucker verwenden</button><button data-action="save-printers">Speichern</button>`);
}
function renderFilamentDialog(){
 const db=[...env.cr3d.model.materials,...env.cr3d.model.prusa].map(m=>({...m,manufacturer:m.manufacturer||ML.manufacturerFromName(m.name)}));
 const own=env.state.filaments.filter(m=>m.source_kind!=='manufacturer'&&!(!m.source_kind&&/^(cr3d-|prusa-)/.test(m.id)&&db.some(d=>d.name.toLowerCase()===m.name.toLowerCase())));
 const f=own.find(x=>x.id===(env.libraryActions.view.filamentEdit||env.state.active_filament_id))||own[0];env.libraryActions.view.filamentEdit=f?.id||'';
 return shell('Materialbibliothek','Zentrale Materialien mit allen Filamentparametern, für jeden Drucker und Prozess',
  renderMaterialLibrary({materials:own,database:db,material:f?.settings?f:null,byKey:env.catalogByKey,filter:env.materialFilter,maker:env.materialMaker}));
}
function renderEngineDialog(){return renderEngine({state:env.state})}
function renderHelpDialog(){return renderHelp({state:env.state,legal:env.legal,updateInfo:env.updateInfo,engineList:env.engineList,helpTab:env.helpTab,busy:env.busy,expertHtml:env.helpTab==='expert'?env.expertRules.render():''})}
function applyBranding(){
  document.documentElement.style.setProperty('--brand-icon',`url("${env.state.ui.app_icon?`data:image/png;base64,${env.state.ui.app_icon}`:'assets/icon-64.png'}")`);
  if(window.__TAURI__&&env.state.ui.app_icon)env.invoke('set_app_icon',{pngBase64:env.state.ui.app_icon}).catch(e=>env.notify(String(e),true));
}
async function pollDownload(){
  while(env.busy){
    const [done,total]=await env.invoke('download_progress').catch(()=>[0,0]);
    const el=document.getElementById('download-state');
    if(el)el.textContent=total?`Download: ${fmtMB(done)} von ${fmtMB(total)} (${Math.round(100*done/total)} %)`:`Download: ${fmtMB(done)}`;
    await new Promise(r=>setTimeout(r,400));
  }
}
async function helpAction(action,el){
  switch(action){
    case'help-tab':env.helpTab=el.dataset.tab;env.render();if(env.helpTab==='licenses'&&!env.legal)env.legal=await env.invoke('legal_texts');env.render();return true;
    case'legal-tab':env.state.ui.legal_tab=el.dataset.tab;env.render();return true;
    case'check-update':env.busy='check';env.render();try{env.updateInfo=await env.invoke('check_app_update',{repo:env.state.ui.update_repo||'',channel:updateChannel(env.state.ui)})}catch(e){env.updateInfo={error:String(e)}}env.busy='';env.render();return true;
    case'download-update':{const a=env.updateInfo?.asset;if(!a)return true;env.busy='app';env.render();pollDownload();
      try{const path=await env.invoke('download_app_update',{url:a.url,name:a.name});env.notify(`Update gespeichert: ${path}`)}catch(e){env.notify(String(e),true)}env.busy='';env.render();return true}
    case'list-engines':env.busy='list';env.render();try{env.engineList=await env.invoke('engine_releases')}catch(e){env.engineList={error:String(e)}}env.busy='';env.render();return true;
    case'install-engine':{
      const v=el.dataset.version,tested=el.dataset.tested==='1';
      if(!tested&&!await confirmRemove(`PrusaSlicer ${v} ist mit Simpliy NICHT geprüft.\n\nEs können Probleme auftreten: abweichende Einstellungen, Fehler beim Slicen, falscher G-Code oder Abstürze. Bitte jeden G-Code vor dem Druck in der Vorschau prüfen.\n\nTrotzdem installieren und verwenden?`))return true;
      env.busy='engine';env.render();pollDownload();
      try{const path=await env.invoke('install_engine',{version:v,url:el.dataset.url,confirmed:!tested});env.state.engine_path=path;env.baseKey='';env.prusaPrinters=[];env.prusaProfiles=[];env.syncEngineSchema();env.update();env.notify(`PrusaSlicer ${v} installiert und aktiv.`);env.engineList=await env.invoke('engine_releases').catch(()=>env.engineList)}
      catch(e){env.notify(String(e),true)}env.busy='';env.render();return true}
    case'remove-engine':{
      const v=el.dataset.version;
      if(!await confirmRemove(`PrusaSlicer ${v} aus Simpliys Engine-Ordner löschen?\n\nDie Version lässt sich später wieder installieren.`))return true;
      env.busy='list';env.render();
      try{await env.invoke('remove_engine',{version:v,active:env.state.engine_path||''});env.notify(`PrusaSlicer ${v} gelöscht.`);env.engineList=await env.invoke('engine_releases').catch(()=>env.engineList)}
      catch(e){env.notify(String(e),true)}env.busy='';env.render();return true}
    case'use-engine':env.state.engine_path=el.dataset.path;env.baseKey='';env.prusaPrinters=[];env.prusaProfiles=[];env.syncEngineSchema();env.update();env.notify('Slicing-Engine gewechselt.');return true;
    case'choose-app-icon':env.pickFile('.png,.ico',async f=>{if(f.size>1048576)return env.notify('Symbol größer als 1 MB.',true);env.state.ui.app_icon=await env.fileBase64(f);applyBranding();env.update()});return true;
    case'choose-app-logo':env.pickFile('.png,.jpg,.jpeg,.webp',async f=>{if(f.size>2097152)return env.notify('Logo größer als 2 MB.',true);env.state.ui.app_logo=`data:${f.type||'image/png'};base64,${await env.fileBase64(f)}`;env.update()});return true;
    case'reset-branding':delete env.state.ui.app_icon;delete env.state.ui.app_logo;applyBranding();if(window.__TAURI__)env.invoke('set_app_icon',{pngBase64:''}).catch(()=>{});env.update();return true;
  }
  return false;
}

  return {applyBranding, askName, cancelAppDialog, closeModal, closeProcess, confirmRemove, focusAppDialog, helpAction, okAppDialog, openAppDialog, openModal, openProcess, renderAppDialog, renderEngineDialog, renderFilamentDialog, renderHelpDialog, renderPrinterDialog, renderProfileDialog, renderPrusaPresets};
}
