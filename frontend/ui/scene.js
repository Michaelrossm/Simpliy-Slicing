// 3D-Szene: Netze laden und ueberwachen, Druckbett, Modelle anzeigen.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {clampSectionPosition} from '../core/section.js';
import {visibleProcesses} from '../core/process-utils.js';
import {modelColours} from '../core/process-colors.js';
import {readMesh} from '../core/native.js';
import {prusaEntry, bedDifference, applyBed} from '../core/bed-match.js';
import {createFileWatch} from '../actions/file-watch.js';
import {effectiveBed} from '../core/print-job.js';
import {quickSupports} from '../core/support-plate.js';
import {PaintMesh} from '../core/paint-core.js';
import {plateModels} from '../core/plate-plan.js';

export function createScene(env) {
async function loadMesh(path){
  if(!path||env.meshes.has(path)||env.meshLoading.has(path)||!window.__TAURI__||!env.state.engine_path)return;
  env.meshLoading.add(path);
  try{
    const [stamp]=await fileStamps([path]);
    const data=await env.invoke('load_mesh',{enginePath:env.state.engine_path,path});
    const mesh=readMesh(data,PaintMesh);
    env.meshes.set(path,mesh);
    env.meshErrors.delete(path);
    fileWatch.remember(path,stamp);
  }catch(e){
    env.meshErrors.set(path,String(e));
  }
  env.meshLoading.delete(path);
  env.scheduleRender();
}
const fileStamps=async paths=>{const found=await env.invoke('file_stamps',{paths}).catch(()=>null);return Array.isArray(found)?found:[]};
const watchedPaths=list=>[...new Set(list.flatMap(m=>m.original_path?[m.path,m.original_path]:[m.path]))];
/** Beim Start: Stand der Originaldateien reparierter Modelle, auch wenn sie bei geschlossenem Programm geändert wurden. */
async function watchOriginals(){
  const derived=env.state.models.filter(m=>m.original_path);
  const now=await fileStamps(derived.map(m=>m.original_path));
  derived.forEach((m,i)=>{m.original_stamp??=now[i]||undefined;fileWatch.baseline(m.original_path,m.original_stamp)});
}
/** Die Originaldatei eines reparierten Modells wurde geändert: neu lesen und die Reparatur wiederholen. */
async function rederive(path,mesh){
  const list=env.state.models.filter(m=>m.original_path===path);
  if(!list.length)return false;
  const [stamp]=await fileStamps([path]);
  const next=new Map();
  for(const model of list){
    if(model.derived==='holes'){next.set(model,path);continue}
    // Reparatur und Vereinfachung in derselben Reihenfolge wiederholen.
    let target=path;
    const steps=[];
    if(model.derived!=='simplify')steps.push(['repair_mesh',model.repair_tolerance||0.001]);
    if(model.simplify_tolerance)steps.push(['simplify_mesh',model.simplify_tolerance]);
    for(const [command,tolerance] of steps){
      const answer=await env.invoke(command,{enginePath:env.state.engine_path,path:target,tolerance,save:true});
      if(!answer.changed)continue;
      await loadMesh(answer.path);if(!env.meshes.has(answer.path))throw Error(env.meshErrors.get(answer.path)||'Repariertes Netz fehlt');
      target=answer.path;
    }
    next.set(model,target);
  }
  let holes=false;
  for(const [model,target] of next){
    holes||=model.derived==='holes';
    model.path=target;
    if(target===path)for(const key of ['original_path','original_stamp','derived','repair_tolerance','simplify_tolerance'])delete model[key];
    else model.original_stamp=stamp;
    delete model.paint;
    model.signature=env.meshes.get(target)?.signature??mesh.signature;
    model.revision=(model.revision||0)+1;
  }
  if(holes)env.notify('Neu geladen ohne Bohrungsaufmaß. Es kann unter „Netz“ erneut angewendet werden.');
  return true;
}
/** Geänderte Datei neu laden. Bei einem Fehler bleibt das bisherige Netz sichtbar. */
async function reloadMesh(path){
  try{
    const mesh=readMesh(await env.invoke('load_mesh',{enginePath:env.state.engine_path,path}),PaintMesh);
    env.meshes.set(path,mesh);env.meshErrors.delete(path);
    let unpainted=false;
    for(const model of env.state.models){
      if(model.path!==path)continue;
      // Die Bemalung hängt an den Dreiecken der alten Datei.
      if(model.paint&&model.signature!==mesh.signature){unpainted||=Object.values(model.paint).some(l=>Object.keys(l).length);delete model.paint}
      model.signature=mesh.signature;
      model.revision=(model.revision||0)+1; // Vorschau und Ansicht gelten als veraltet
    }
    await rederive(path,mesh);
    env.previewMode=false;env.modelsKey='';env.update();
    env.setJobStatus(`Neu geladen: ${path.split(/[\\/]/).pop()}`);
    if(unpainted)env.notify('Die Geometrie hat sich geändert: Die Bemalung dieses Modells wurde entfernt.');
    return true;
  }catch(e){
    env.notify(`Neu laden fehlgeschlagen, das bisherige Modell bleibt: ${e}`,true);
    return false;
  }
}
const fileWatch=createFileWatch({stamps:fileStamps,confirm:(text,opts)=>env.confirmRemove(text,opts),reload:reloadMesh,busy:()=>env.jobRunning||!!env.appDialog||!!env.modal||env.pointerDown,notify:(...a)=>env.notify(...a)});
// Druckplattentextur und Bettmodell des Herstellers: nur Anzeige, die Dateien liest Rust aus der installierten Engine.
const bedVisuals=new Map();
function showBedDecor(values){
  const printer=env.printerOf(env.mainProcess());
  const pick=key=>String(values?.[key]??env.baseFlat?.[key]??'');
  const request={enginePath:env.state.engine_path||'',names:[prusaEntry(printer,env.catalogEntriesSync)?.model,printer?.model,printer?.name,printer?.model&&printer?.manufacturer?`${printer.manufacturer} ${printer.model}`:''].filter(Boolean),customTexture:pick('bed_custom_texture'),customModel:pick('bed_custom_model')};
  const key=JSON.stringify(request);
  if(!bedVisuals.has(key)&&window.__TAURI__){
    bedVisuals.set(key,null);
    env.invoke('bed_visual',request).then(data=>{bedVisuals.set(key,data.texture||data.model?data:false);if(bedVisuals.get(key))env.render()}).catch(e=>{bedVisuals.set(key,false);console.warn('Bettgrafik',e)});
  }
  env.viewport.bedDecor.changed=()=>env.render();
  env.viewport.bedDecor.set(bedVisuals.get(key)||null);
  env.viewport.bedDecor.visible(env.state.ui.show_bed_texture!==false,env.state.ui.show_bed_model!==false);
}
/** Eigener Prusa-Drucker mit anderem Bett als beim Hersteller: Hinweis mit Übernahme, geändert wird nur auf Wunsch. */
function bedMismatch(){
  const printer=env.printerOf(env.mainProcess());
  return printer?.settings?bedDifference(prusaEntry(printer,env.catalogEntriesSync),printer.settings):null;
}
async function adoptBed(){
  const printer=env.printerOf(env.mainProcess()),size=bedMismatch();if(!size)return;
  const now=size.now.filter(v=>v!==null).join(' × ');
  if(!await env.confirmRemove(`Drucker „${printer.name}“: Bett von ${now} mm auf die Herstellermaße ${size.x} × ${size.y} × ${size.z} mm (${size.model}) ändern?\nDer bisherige Arbeitsbereich wird vorher gesichert.`,{title:'Druckbett übernehmen',ok:'Übernehmen'}))return;
  if(window.__TAURI__)await env.invoke('backup_workspace').catch(()=>{});
  applyBed(printer,size);env.modelsKey='';env.update();
  env.setJobStatus(`Druckbett von „${printer.name}“: ${size.x} × ${size.y} × ${size.z} mm`);
}
function bedHint(){
  const size=bedMismatch();
  return size?`<button class="flat-btn bed-hint" data-action="adopt-bed" title="Das eingestellte Druckbett weicht vom Hersteller ab">Bett ${size.now[0]}×${size.now[1]} – Hersteller ${size.x}×${size.y} übernehmen</button>`:'';
}
function bedDecorButtons(){
  const button=(shown,action,key,title,path)=>shown?`<button class="flat-btn icon-btn ${env.state.ui[key]!==false?'active':''}" data-action="${action}" title="${title}" aria-label="${title}" aria-pressed="${env.state.ui[key]!==false}"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></button>`:'';
  return button(env.viewport?.bedDecor.parts.texture,'toggle-bed-texture','show_bed_texture','Druckplattentextur anzeigen','M3 5h18v14H3z M3 10h18 M9 5v14')+button(env.viewport?.bedDecor.parts.model,'toggle-bed-model','show_bed_model','Druckbettmodell anzeigen','M3 9l9-5 9 5-9 5z M3 9v5l9 5 9-5V9');
}
function showScene(values){
  const host=env.$('#model-view');
  if(!host?.prepend||!env.viewport)return;
  env.viewport.mount(host);
  const bed=effectiveBed(env.baseFlat,values,env.catalogByKey);
  env.viewport.setBed(bed);
  showBedDecor(values);
  const onPlate=plateModels(env.state);
  const zoneBoxes=env.zonesOfSelected(onPlate);
  const chosen=env.markedModels();
  const colours=env.state.ui.process_colors?modelColours(onPlate,visibleProcesses(env.state.processes),env.activeProcess()?.id):null;
  const key=JSON.stringify([bed,env.state.ui.active_plate,env.state.ui.selected_model_id,chosen,onPlate,onPlate.map(m=>env.meshes.has(m.path)),zoneBoxes,colours]);
  if(key!==env.modelsKey){
    env.modelsKey=key;
    env.viewWarnings=env.viewport.setModels(onPlate,env.meshes,env.state.ui.selected_model_id,zoneBoxes,chosen,colours);
  }
  const analysed=env.state.ui.dock_open&&!env.previewMode&&env.state.ui.tool==='supports'?env.selectedModel():null;
  const shape=analysed?env.supports.settings(analysed):null;
  if(!env.previewMode){
    env.supports.refresh({models:onPlate,plate:env.state.ui.active_plate,bed,marks:shape?.detectMinima?analysed.id:null});
    env.viewport.setSupports(env.supports.views());
    // Bis die genaue Planung fertig ist: sofort die Stützen aus den gespeicherten Positionen zeigen.
    if(env.supports.pending()){
      const qkey=onPlate.map(m=>m.straightSupports);
      if(!env.quickCache||env.quickCache.key.length!==qkey.length||env.quickCache.key.some((v,i)=>v!==qkey[i]))env.quickCache={key:qkey,list:quickSupports({models:onPlate,meshes:env.meshes,bed})};
      env.viewport.setQuickSupports(env.quickCache.list);
    }else env.viewport.setQuickSupports(null);
  }
  if(env.previewMode)env.viewport.setQuickSupports(null);
  env.viewport.setAnalysis?.(analysed?.id,shape,analysed&&env.supports.views().get(analysed.id)?.minima);
  env.viewport.setDetail(env.state.ui.detail_shadows!==false);
  env.viewport.setTriangles(!!env.state.ui.show_triangles||(env.state.ui.dock_open&&env.state.ui.tool==='paint'&&!env.previewMode));
  env.viewport.setTool({...env.toolOptions,name:env.state.ui.dock_open&&!env.previewMode?env.state.ui.tool:'select',mode:env.supportMode,moving:!!env.supportMoving,modelId:env.state.ui.selected_model_id});
  const info=env.viewport.setToolpath(env.previewMode?env.preview:null,{...env.previewView});
  env.sectionState.position=clampSectionPosition(env.sectionState.position,bed,env.sectionState.orientation);
  env.viewport.setSection(env.sectionState);
  const note=env.$('#stage-note');
  if(info){
    note.textContent=`${info.shown} Werkzeugwege${info.total>info.shown?' (gekürzt, einzelne Schicht wählen)':''}`;
    const range=env.$('#preview-range');
    if(range)range.textContent=info.min===null?'Keine Werte':`${info.min.toFixed(2)} - ${info.max.toFixed(2)} ${env.metricUnit()}`;
    const ticks=env.$('#preview-scale-ticks');if(ticks)ticks.innerHTML=info.min===null?'':Array.from({length:6},(_,i)=>`<span>${(info.max-(info.max-info.min)*i/5).toFixed(2)}</span>`).join('');

  }else{
    note.textContent=env.viewWarnings.join(' · ');
  }
  note.classList.toggle('bad',!info&&env.viewWarnings.length>0);
}

  return {adoptBed, bedDecorButtons, bedHint, fileStamps, fileWatch, loadMesh, reloadMesh, showScene, watchOriginals, watchedPaths};
}
