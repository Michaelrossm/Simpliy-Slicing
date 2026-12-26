// Zeichnen der Hauptansicht, Druckeransicht, Vorschau-Seitenleiste und Abspielen.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {visibleProcesses} from '../core/process-utils.js';
import {getLanguagePreference, translateDOM} from './i18n.js';
import {getThemePreference} from './themes.js';
import {esc} from './process-dialog.js';
import {featureStats, parseDuration, shortDuration} from '../core/feature-stats.js';
import {ensurePlates, plateModels} from '../core/plate-plan.js';
import {renderPlateBar, renderAssignment} from './feature-panels.js';
import * as P from '../core/profiles.js';

export function createMainView(env) {
function printerHost(){
  const pr=env.printerOf(env.mainProcess());
  if(!pr?.web_url)return `<div class="printer-host" id="printer-host"><div class="printer-empty"><h3>${esc(pr?.name||'Kein Drucker')}</h3>
    <p>Für diesen Drucker ist keine Weboberfläche eingetragen.</p><p>Im Prozess unter Reiter „Drucker“ › Netzwerk die IP-Adresse eintragen.</p>
    <button data-action="open-process">Prozess öffnen</button></div></div>`;
  return `<div class="printer-host" id="printer-host"><div class="printer-empty"><p>Weboberfläche von ${esc(pr.name)} wird geladen…</p><p class="meta">${esc(pr.web_url)}</p></div></div>`;
}
async function syncPrinterView(){
  if(!window.__TAURI__)return;
  const pr=env.printerView&&!env.modal?env.printerOf(env.mainProcess()):null;
  const host=document.getElementById('printer-host');
  if(pr?.web_url&&host){
    const r=host.getBoundingClientRect();
    try{await env.invoke('printer_view_show',{address:pr.web_url,x:r.left,y:r.top,width:r.width,height:r.height});env.printerShown=true}
    catch(e){env.printerShown=false;const box=host.querySelector('.printer-empty');if(box)box.innerHTML=`<p class="error">${esc(String(e))}</p>`}
  }else if(env.printerShown){env.printerShown=false;await env.invoke('printer_view_hide').catch(()=>{})}
}
function render(){
  Promise.resolve().then(syncPrinterView);
  if(!env.state||env.features.isRenaming())return;
  ensurePlates(env.state);
  // Aeltere Arbeitsbereiche haben kein Werkzeugprofil gespeichert: einmal je Auswahl nachtragen.
  const p=env.state.ui.prusa_preset;
  if(p?.printer&&p.print&&!p.tool&&env.toolAsked!==JSON.stringify([p.printer,p.print]))env.fillTool();
  env.loadBase();
  for(const model of env.state.models)if(!env.meshErrors.has(model.path))env.loadMesh(model.path);

  const focused=document.activeElement;
  const focusId=focused?.id&&env.app.contains?.(focused)?focused.id:'';
  let caret=null;
  if(focusId&&typeof focused.selectionStart==='number')caret=[focused.selectionStart,focused.selectionEnd];
  const scroll=new Map();
  env.app.querySelectorAll?.('[data-keep-scroll]').forEach(el=>scroll.set(el.dataset.keepScroll,el.scrollTop));
  env.viewport?.element.remove();

  const proc=env.activeProcess(),profile=env.processProfile(proc);
  const onPlate=plateModels(env.state),allProcesses=visibleProcesses(env.state.processes);
  const values=env.plateValues();
  const counts=new Map(),usage=new Map();
  for(const m of env.state.models)counts.set(m.plate,(counts.get(m.plate)||0)+1);
  for(const m of onPlate){
    if(m.enabled===false)continue;
    const key=(allProcesses.find(p=>p.id===m.process)||proc).id;
    usage.set(key,(usage.get(key)||0)+1);
  }
  const open=!!env.state.ui.dock_open;
  const enabled=onPlate.filter(m=>m.enabled!==false).length;
  env.app.innerHTML=`<div class="app-shell">
    <header class="toolbar">
      <div class="brand"><span class="brand-mark"></span>Simpliy Slicing</div>
      <button data-action="project-new">Neu</button>
      <button data-action="project-open">Öffnen</button>
      <button data-action="project-save" title="Strg+S">Speichern</button>
      <button data-action="project-save-as">Speichern unter …</button>
      <div class="sep"></div>
      <button class="tool-glyph" data-action="undo" title="Rückgängig (Strg+Z)" aria-label="Rückgängig">↶</button>
      <button class="tool-glyph" data-action="redo" title="Wiederholen (Strg+Y oder Strg+Umschalt+Z)" aria-label="Wiederholen">↷</button>
      <div class="sep"></div>
      <button data-action="open-export" title="Als 3MF (Projekt), STL oder OBJ speichern">Exportieren</button>
      <button data-action="export-gcode" ${env.features.outputs.has(env.state.ui.active_plate)?'':'disabled'}>G-Code speichern</button>
      ${env.features.outputs.has(env.state.ui.active_plate)?'<button data-action="open-upload">An Drucker senden</button>':''}
      <span class="grow"></span>
      <button data-action="backup-workspace">Arbeitsbereich sichern</button>
      <label class="simpliy-theme-picker" title="Design">
  🎨 <select id="simpliy-theme" aria-label="Design" title="Design">
    <option value="system" ${getThemePreference()==='system'?'selected':''}>System</option>
    <option value="dark" ${getThemePreference()==='dark'?'selected':''}>Dunkel</option>
    <option value="light" ${getThemePreference()==='light'?'selected':''}>Hell</option>
    <option value="orange" ${getThemePreference()==='orange'?'selected':''}>Orange</option>
    <option value="midnight" ${getThemePreference()==='midnight'?'selected':''}>Nachtblau</option>
  </select>
</label>
<div class="sep"></div><span class="toolbar-group" role="group" aria-label="Drucker"><button data-action="open-calibration" title="Flow- und PA-Test drucken und auswerten (RepRapFirmware, Marlin, Klipper)">Kalibrierung</button><button data-action="serial-open" title="USB/COM: Monitor und einfache Steuerung (Referenzfahrt, Verfahren, Temperaturen)">USB-Steuerung</button><button data-action="flash-open" title="Firmware (.hex oder .bin) auf ein Board aufspielen">Firmware</button></span><div class="sep"></div><button data-action="plugins-open" title="Einstellungen → Erweiterungen">Erweiterungen</button>
      <label class="simpliy-language-select" title="Sprache / Language" style="display:inline-flex;flex:none;align-items:center;gap:5px;font-size:12px">🌐
  <select id="simpliy-language" aria-label="Sprache / Language" style="min-width:112px;max-width:145px">
    <option value="auto" ${getLanguagePreference()==='auto'?'selected':''}>Automatisch</option>
    <option value="de" ${getLanguagePreference()==='de'?'selected':''}>Deutsch</option>
    <option value="en" ${getLanguagePreference()==='en'?'selected':''}>English</option>
  </select>
</label>
<button data-action="wizard-start" title="Geführte Einrichtung: Drucker in wenigen Schritten anlegen">Einrichtung</button>
<button data-action="help">Hilfe</button>
    </header>
    <div class="workspace">
      ${env.previewMode&&env.preview?renderPreviewSidebar(env.preview,{collapsed:env.state.ui.left_open===false,modelCount:enabled,stale:!env.previewExternal&&env.previewStamp!==env.stampPlate()}):env.renderSidebar({markedModels:env.markedModels(),markedProcesses:env.markedProcesses(),models:onPlate,usage,assignment:renderAssignment({model:env.selectedModel(),processes:allProcesses,plates:env.state.plates}),selected:env.state.ui.selected_model_id,meshErrors:env.meshErrors,processes:visibleProcesses(env.state.processes),printers:env.state.printers,activeProcess:proc.id,slicing:env.jobRunning,collapsed:env.state.ui.left_open===false})}
      <main class="viewport">
        <div class="viewport-header">
          <button class="flat-btn" data-action="toggle-left" title="Linke Spalte ein-/ausblenden">☰</button>
          <button class="view-tab ${env.previewMode||env.printerView?'':'active'}" data-action="model-view">Modell</button>
          <button class="view-tab ${env.previewMode&&!env.printerView?'active':''}" data-action="preview-view" title="${env.preview||env.features.outputs.has(env.state.ui.active_plate)?'G-Code-Vorschau':'Noch nicht gesliced: G-Code-Datei zum Ansehen öffnen'}">G-Code</button>
          <button class="view-tab ${env.printerView?'active':''}" data-action="printer-view" title="Weboberfläche des Druckers in diesem Fenster">Drucker</button>
          <span class="grow"></span>
          ${env.printerView?'':[['iso','Iso'],['top','Oben'],['bottom','Unten'],['front','Vorne'],['back','Hinten'],['right','Rechts'],['fit','Einpassen']].map(([key,label])=>`<button class="flat-btn" data-action="camera" data-view="${key}">${label}</button>`).join('')}${env.printerView?'':env.bedHint()}${env.printerView?'':env.bedDecorButtons()}${env.printerView?'':`<button class="flat-btn ${env.state.ui.process_colors?'active':''}" data-action="toggle-process-colors" title="Teile nach Prozess einfärben und per Klick zuweisen" aria-pressed="${!!env.state.ui.process_colors}">Prozessfarben</button>`}${env.printerView?'':`<button class="flat-btn ${env.state.ui.detail_shadows!==false?'active':''}" data-action="toggle-detail" title="Feine Kanten und Rillen mit Schatten hervorheben" aria-pressed="${env.state.ui.detail_shadows!==false}">Details</button>`}${env.printerView?'':`<button class="flat-btn icon-btn ${env.state.ui.show_triangles?'active':''}" data-action="toggle-triangles" title="Dreiecke anzeigen" aria-label="Dreiecke anzeigen" aria-pressed="${!!env.state.ui.show_triangles}"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M3 20L12 4l9 16z M7.500 12h9 M12 4v16 M3 20l9-8 9 8" fill="none" stroke="currentColor" stroke-width="1.600" stroke-linejoin="round"/></svg></button>`}
        </div>
        ${renderPlateBar(env.state.plates,env.state.ui.active_plate,counts)}
        ${env.previewMode&&env.preview&&!env.printerView?'<div class="preview-actions"><button data-action="open-gcode" title="G-Code (.gcode und .bgcode, auch komprimiert) zum Ansehen öffnen; die Datei wird nicht verändert">G-Code öffnen</button><button data-action="open-gcode-editor" title="G-Code bearbeiten: geöffnete Datei oder letztes Slice-Ergebnis; gespeichert wird nur als neue, gekennzeichnete Datei">G-Code bearbeiten</button></div>':''}
        <div class="stage" id="model-view">${env.printerView?printerHost():env.processLegend()}<div class="stage-note" id="stage-note"></div>${env.previewMode&&env.preview&&env.previewView.metric!=='type'?`<div class="preview-scale"><strong>${metricTitle()}</strong><div class="preview-scale-body"><i></i><span id="preview-scale-ticks"></span></div></div>`:''}</div>
        ${env.previewMode&&env.preview?env.renderPreviewControls(env.preview,env.previewView,{path:env.previewPath,stale:!env.previewExternal&&env.previewStamp!==env.stampPlate()}):''}
        ${env.renderQuickbar(env.state.ui.tool,open,env.previewMode,env.supportMode)}
      </main>
      <aside class="dock-panel ${open?'open':''}">${open?env.renderDock(env.state.ui.tool,env.dockContext(values)):''}</aside>
      <nav class="tool-rail" data-keep-scroll="rail">${env.renderRail(env.state.ui.tool,open)}</nav>
    </div>
    <footer class="footer">
      ${env.progressHtml()}<strong id="job-status" class="${env.jobRunning?'running':''}" title="${esc(env.jobStatus)}">${esc(env.jobStatus)}</strong>
      <span class="grow"></span>
      <span class="truncate">${esc(proc.name)} · ${esc(profile.profile.name)}</span>
      <span class="truncate base-label ${env.baseConfig?'':'missing'}" title="${esc(env.baseName())}">${esc(env.state.profile_schema>=P.SCHEMA?(env.printerOf(env.mainProcess())?.name||'Kein Drucker'):(env.state.ui.prusa_preset?.printer||'Kein Basisprofil'))}</span>
      <span class="truncate" id="project-name" title="${esc(env.state.ui.project_path||'')}">${esc(env.features.projectName()||'Projekt nicht gespeichert')}</span>
      <span>${enabled} Modell${enabled===1?'':'e'}</span>
      <span id="save-label">${env.saveTimer?'Arbeitsbereich wird gespeichert ...':'Arbeitsbereich gespeichert'}</span>
    </footer>
  </div>${env.modal?env.renderModal():''}${env.appDialog?env.renderAppDialog():''}`;
  env.app.querySelectorAll?.('input[data-state=some]').forEach(x=>{x.indeterminate=true});
  translateDOM(env.app);
  if(env.appDialog)Promise.resolve().then(env.focusAppDialog);

  env.showScene(values);

  env.app.querySelectorAll?.('[data-keep-scroll]').forEach(el=>{
    if(scroll.has(el.dataset.keepScroll))el.scrollTop=scroll.get(el.dataset.keepScroll);
  });
  if(focusId){
    const el=document.getElementById(focusId);
    el?.focus({preventScroll:true});
    if(caret&&el?.setSelectionRange)try{el.setSelectionRange(...caret)}catch{/* Feldtyp ohne Textauswahl */}
  }
  if(env.highlightKey)env.app.querySelector?.('.s-row.found')?.scrollIntoView({block:'center'});
}
// Zeit und Material je Bahntyp (Material genau aus Fluss und Länge, Zeit anteilig auf die Engine-Gesamtzeit verteilt).
function renderFeatureStats(data){
  const rows=featureStats(data);if(!rows.length)return '';
  const total=parseDuration(data.summary?.time),grams=parseFloat(String(data.summary?.weight??'').replace(',','.'));
  const pct=v=>`${(100*v).toLocaleString('de-DE',{maximumFractionDigits:1,minimumFractionDigits:1})} %`;
  const body=rows.filter(r=>r.timeShare>=0.0005||r.materialShare>=0.0005).map(r=>`<tr><td><i style="background:${esc(roleColour(r.role))}"></i>${esc(env.ROLE_NAMES[r.role]||r.role)}</td><td>${total?esc(shortDuration(total*r.timeShare)):''}<small>${pct(r.timeShare)}</small></td><td>${Number.isFinite(grams)&&grams>0?`${(grams*r.materialShare).toLocaleString('de-DE',{maximumFractionDigits:1})} g`:''}<small>${pct(r.materialShare)}</small></td></tr>`).join('');
  return `<details class="feature-stats" open><summary>Nach Bahntyp</summary><table><thead><tr><th>Typ</th><th>Zeit</th><th>Material</th></tr></thead><tbody>${body}</tbody></table><p class="muted">Material genau aus den Bahnen; Zeit nach Länge und Geschwindigkeit auf die Gesamtzeit verteilt (Leerfahrten und Beschleunigung anteilig).</p></details>`;
}
function roleColour(role){return env.PREVIEW_ROLE_COLOURS[role]||'#c8c8c8';}
/** Kosten aus dem G-Code der Engine (Kilopreis des Materials); ohne Preis nichts erfinden. */
function costText(raw){const cost=Number(raw);return cost>0?`${cost.toLocaleString('de-DE',{minimumFractionDigits:2,maximumFractionDigits:2})} €`:'kein Kilopreis eingetragen'}
function renderPreviewSidebar(data,{collapsed,modelCount,stale}){
  const meta=data.summary||{};
  const row=(label,value)=>`<div class="preview-summary-row"><span>${label}</span><b>${esc(value||'--')}</b></div>`;
  return `<aside class="sidebar preview-sidebar ${collapsed?'collapsed':''}"><div class="left-group"><div class="left-title">Build-Zusammenfassung</div><div class="preview-summary">${row('Bauzeit',meta.time)}${row('Materiall\u00e4nge',meta.length)}${row('Materialvolumen',meta.volume)}${row('Materialgewicht',meta.weight)}${row('Materialkosten',costText(meta.cost))}${row('Schichtzahl',String(data.layers.length))}${row('Modelle',String(modelCount))}${renderFeatureStats(data)}${stale?'<p class="bad">Vorschau ist veraltet. Bitte neu slicen.</p>':''}</div><button class="full" data-action="export-gcode" ${stale?'disabled':''}>G-Code speichern ...</button><button class="full" data-action="open-upload" ${stale?'disabled':''}>Zum Drucker hochladen ...</button><button class="full" data-action="open-process">Prozesseinstellungen bearbeiten</button><button class="full primary" data-action="model-view">Vorschaumodus verlassen</button><p class="muted">Hochladen startet keinen Druck.</p></div></aside>`;
}
function metricTitle(){const [,name,unit]=env.PREVIEW_METRICS.find(m=>m[0]===env.previewView.metric)||['','',''];return unit?`${name} (${unit})`:name}
function metricUnit(){return (env.PREVIEW_METRICS.find(m=>m[0]===env.previewView.metric)||['','',''])[2]}
let playTimer=null;
function stopPlayback(){
  if(playTimer)clearInterval(playTimer);
  playTimer=null;env.previewView.playing=false;
  const button=env.$('#preview-play');if(button)button.textContent='▶';
}
function showMoves(){
  if(!env.preview)return;
  const total=env.preview.moveCounts[env.previewView.layer]??0,at=Math.min(total,env.previewView.move??total);
  const slider=env.$('#preview-move');if(slider){slider.max=total;slider.value=at}
  const label=env.$('#preview-move-label');if(label)label.textContent=`${Math.floor(at)} / ${total}`;
}
function togglePlayback(){
  if(env.previewView.playing){stopPlayback();return}
  if(!env.preview||!env.previewMode)return;
  const last=env.preview.layers.length-1,count=()=>env.preview.moveCounts[env.previewView.layer]??0;
  if(env.previewView.move===null||env.previewView.move>=count()){
    if(env.previewView.layer<last)env.previewView.layer++;
    else env.previewView.layer=env.previewView.minLayer||0;
    env.previewView.move=0;
  }
  env.previewView.playing=true;
  const button=env.$('#preview-play');if(button)button.textContent='❚❚';
  playTimer=setInterval(()=>{
    if(!env.previewMode||!env.preview){stopPlayback();return}
    let move=(env.previewView.move??0)+Math.max(1,Number(env.previewView.rate)||4)*2;
    while(move>=count()){
      if(env.previewView.layer>=last){env.previewView.move=null;stopPlayback();move=null;break}
      move-=count();env.previewView.layer++;
    }
    if(move!==null)env.previewView.move=move;
    const layer=env.$('#preview-layer');if(layer)layer.value=env.previewView.layer;
    const label=env.$('#preview-layer-label');if(label)label.textContent=`${env.previewView.layer+1} / ${env.preview.layers.length}`;
    const height=env.$('#preview-layer-height');if(height)height.textContent=env.preview.layers[env.previewView.layer].z?.toFixed(2)||'--';
    showMoves();
    env.viewport?.setToolpath(env.preview,{...env.previewView});
  },33);
}

  return {metricUnit, render, showMoves, stopPlayback, syncPrinterView, togglePlayback};
}
