// Engine-Grundlage: Drucker- und Werkzeugwahl, Basiswerte laden, Uebernahme alter Arbeitsbereiche.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {baseValues} from '../core/engine-config.js';
import {syncNozzle} from '../core/printer-setup.js';
import * as P from '../core/profiles.js';

export function createEngineBase(env) {
/** Drucker, die vor dieser Funktion angelegt wurden: Katalogvorgaben für die erste Schicht und die Düse nachtragen (nur wenn noch nicht gesetzt). */
async function catalogDefaults(printer){
  if(!printer?.catalog_id||printer.first_layer_scripts!==undefined)return;
  const [catalog]=await env.catalogData();const entry=catalog.find(e=>e.id===printer.catalog_id);
  if(entry?.firstLayerScripts?.length){printer.first_layer_scripts=[...entry.firstLayerScripts];printer.first_layer_emulation??=true}else printer.first_layer_scripts=[];
}
/**
 * Nachträglicher Düsenwechsel: Hat ein Prozess eine andere Düse als die, deren Herstellerwerte im Druckerprofil stehen, werden Skripte, Maschinenwerte,
 * Rückzug und Materialwerte auf die neue Düse gebracht; Handänderungen bleiben. Läuft nach OK im Prozessdialog und vor jedem Slicen
 * (der Dialog arbeitet auf einem Schnappschuss, „Abbrechen“ stellt Prozesse zurück: Drucker werden erst bei bestätigter Änderung angepasst).
 */
async function reconcileNozzles(){
  const done=new Set();
  for(const proc of env.state.processes||[]){
    const printer=proc.values&&env.printerOf(proc);const size=Number(proc.values?.nozzle_diameter);
    if(!printer?.catalog_id||!(size>0)||done.has(printer.id))continue;
    const [catalog,database]=await env.catalogData();const entry=catalog.find(e=>e.id===printer.catalog_id);if(!entry)continue;
    const result=syncNozzle(printer,entry,size,{processes:(env.state.processes||[]).filter(p=>env.printerOf(p)?.id===printer.id),database});
    if(!result)continue;
    done.add(printer.id);env.update();
    env.notify(`Düse ${result.from} → ${result.to} mm: ${result.updated.length} Herstellerwerte aktualisiert${result.kept.length?`, ${result.kept.length} von Hand geänderte bleiben (${result.kept.slice(0,3).join(', ')}${result.kept.length>3?' …':''})`:''}.`);
  }
}
// Engine-Geruest: nur Struktur (Werkzeuge, Hardware). Alle Werte kommen aus Drucker und Prozess.
function enginePreset(){
  const complete=p=>p?.printer&&p.print&&p.tool&&p.filament;
  // Simpliy besitzt den Drucker: die Engine bekommt nur die neutrale Grundlage mit der Werkzeuganzahl des Druckers.
  if(env.state.profile_schema>=P.SCHEMA)return P.neutralSkeleton(P.toolsOf(env.printerOf(env.mainProcess())?.engine));
  if(complete(env.state.ui.prusa_preset))return env.state.ui.prusa_preset;
  // Erststart ohne gewaehlte Grundlage: neutrale Simpliy-Grundlage verwenden, dann ist alles sofort einsatzbereit.
  if(!env.state.ui.prusa_preset?.printer)return {...P.neutralSkeleton(1),technology:'FFF',extruders:1};
  return null;
}
function presetReady(){return !!enginePreset()}
function syncPrusaPrinter(){
  if(!(env.state.profile_schema>=P.SCHEMA))return;
  const p=env.state.ui.prusa_preset;
  if(!(p?.printer&&p.print&&p.tool&&p.filament))return;
  let pr=env.state.printers.find(x=>x.prusa_profile===p.printer&&x.settings);
  if(!pr){
    pr={...P.makePrinter({name:p.printer,base:{},byKey:env.catalogByKey,skeleton:p,taken:env.state.printers.map(x=>x.id)}),manufacturer:'Prusa-Profil (übernommen)',prusa_profile:p.printer,needs_settings:true};
    env.state.printers.push(pr);
  }
  pr.engine=env.clone(p);
  // Eine Platte, ein Drucker: alle Prozesse der Platte wechseln mit.
  for(const l of env.layersOf(env.state.ui.active_plate))if(l.process.values)l.process.printer_id=pr.id;
  const proc=env.activeProcess();if(proc.values)proc.printer_id=pr.id;
}
// Hat das Druckprofil nur ein Werkzeugprofil (bei Einzelwerkzeug-Druckern „no tool“), gibt es nichts zu waehlen.
// Gibt es nur eine Möglichkeit (z. B. beim neutralen Simpliy-Drucker), wird sie gleich gewählt.
function onlyFilament(print){
  const list=[...new Set(env.prusaProfiles.find(p=>p.name===print)?.filament_profiles||[])];
  return list.length===1?list[0]:'';
}
function autoPickPrusa(){
  const sel=env.state.ui.prusa_preset;if(!sel)return;
  if(!sel.print&&env.prusaProfiles.length===1)sel.print=env.prusaProfiles[0].name;
  if(sel.print&&!sel.tool)sel.tool=onlyTool(sel.print);
  if(sel.print&&!sel.filament)sel.filament=onlyFilament(sel.print);
  if(sel.tool&&sel.filament)syncPrusaPrinter();
}
function onlyTool(print){
  const tools=env.prusaProfiles.find(p=>p.name===print)?.tool_print_profiles||[];
  return tools.length===1?tools[0]:'';
}
async function fillTool(){
  const p=env.state.ui.prusa_preset;
  if(!p?.printer||!p.print||p.tool||!window.__TAURI__||!env.state.engine_path)return;
  env.toolAsked=JSON.stringify([p.printer,p.print]);
  try{
    if(!env.prusaProfiles.some(x=>x.name===p.print)){
      const answer=await env.invoke('query_prusa_profiles',{enginePath:env.state.engine_path,printer:p.printer});
      if(env.state.ui.prusa_preset!==p)return;
      env.prusaProfiles=answer.print_profiles||[];
    }
    const tool=onlyTool(p.print);
    if(tool&&!p.tool){p.tool=tool;env.update()}
  }catch{}
}
function baseName(){
  const p=enginePreset();
  if(!presetReady())return 'Nicht gewählt. Zum Slicen wird ein Drucker- und Materialprofil benötigt.';
  if(env.baseError)return `Fehler: ${env.baseError}`;
  if(!env.baseConfig)return 'Wird geladen …';
  return `${p.printer}  /  ${p.print}  /  ${p.filament}`;
}
async function maybeMigrate(){
  if(env.migrating||!env.state||env.state.profile_schema>=P.SCHEMA||!env.baseFlat)return;
  env.migrating=true;
  try{
    // Vorher sichern: Die Umstellung ergaenzt den Arbeitsbereich, alte Felder bleiben.
    if(window.__TAURI__)await env.invoke('backup_workspace').catch(()=>{});
    const notes=P.migrate(env.state,{byKey:env.catalogByKey,base:env.baseFlat,skeleton:enginePreset(),
      resolveOld:proc=>{const b=env.state.profiles.find(x=>x.manifest.profile_id===proc.profile_id);return b?env.resolveLegacy(b,proc).values:{}}});
    if(notes.length){env.update();env.notify(`Profilverwaltung umgestellt (Sicherung angelegt): ${notes.length} Einträge übernommen.`)}
  }finally{env.migrating=false}
}
// Einmalig: Auto-Konfiguration Qualitaet heisst Schichthoehe, die frueher erzeugten Standard-Qualitaeten werden durch
// eigene Schichthoehen-Optionen ersetzt. Importierte Qualitaeten bleiben. Prozesswerte bleiben unveraendert.
async function upgradeLayerHeights(){
  if(!(env.state.profile_schema>=P.SCHEMA)||env.state.layer_scheme>=1)return;
  if(window.__TAURI__)await env.invoke('backup_workspace').catch(()=>{});
  const map={Entwurf:'layer-30',Schnell:'layer-25',Standard:'layer-20',Fein:'layer-15','Hochpräzision':'layer-10'};
  let replaced=0;
  for(const pr of env.state.printers||[]){
    const old=(pr.qualities||[]).filter(q=>/^quality-\d$/.test(q.id)&&q.name in map);
    const fresh=P.defaultQualities({...env.baseFlat,...(pr.settings||{})});
    const moved=Object.fromEntries(old.map(q=>[q.id,fresh.some(f=>f.id===map[q.name])?map[q.name]:'layer-20']));
    // Bereits erzeugte Schichthoehen (z. B. aus der Migration) nicht doppelt anlegen.
    pr.qualities=[...fresh,...(pr.qualities||[]).filter(q=>!old.includes(q)&&!q.generated&&!/^layer-\d+$/.test(q.id))];
    if(!pr.qualities.some(q=>q.id===pr.default_quality))pr.default_quality=moved[pr.default_quality]||'layer-20';
    for(const proc of env.state.processes||[]){
      if(proc.printer_id!==pr.id)continue;
      if(moved[proc.quality_id])proc.quality_id=moved[proc.quality_id];
      // Zeigt der Prozess auf eine Qualitaet, die dieser Drucker nicht hat: die Schichthoehe, die seinem Wert entspricht.
      if(!pr.qualities.some(q=>q.id===proc.quality_id)){
        const layer=Number(proc.values?.layer_height);
        const match=pr.qualities.find(q=>q.generated&&Math.abs(Number(q.values.layer_height)-layer)<1e-6);
        if(match)proc.quality_id=match.id;
      }
    }
    replaced+=old.length;
  }
  for(const c of env.state.auto_categories||[])if(c.id==='quality'&&(!c.name||c.name==='Qualität'))c.name='Schichthöhe';
  if(env.state.auto_labels?.quality==='Qualität')env.state.auto_labels.quality='Schichthöhe';
  env.state.layer_scheme=1;
  env.update();
  env.notify(`Auto-Konfiguration „Schichthöhe“ eingerichtet (Sicherung angelegt): ${replaced} alte Standard-Qualitäten ersetzt, eingestellte Prozesswerte unverändert.`);
}
function loadBase(){
  const preset=enginePreset();
  const key=env.state.engine_path&&preset?JSON.stringify([env.state.engine_path,preset]):'';
  if(key===env.baseKey)return env.baseLoading;
  env.baseKey=key;
  env.baseConfig=env.baseFlat=null;
  env.baseError='';
  if(!key||!window.__TAURI__)return (env.baseLoading=null);
  env.baseLoading=(async()=>{
    try{
      const config=await env.invoke('engine_base_config',{enginePath:env.state.engine_path,preset});
      if(key!==env.baseKey)return;
      env.baseConfig=config;
      env.baseFlat=baseValues(config);
      await maybeMigrate();
      await upgradeLayerHeights();
      if(!(env.state.nozzle_scheme>=1)){if(window.__TAURI__)await env.invoke('backup_workspace').catch(()=>{});}
      if(P.ensureNozzleAuto(env.state)){env.update();env.notify('Auto-Konfiguration „Düsendurchmesser“ eingerichtet (0,25 bis 1 mm). Sie steuert nur den Düsendurchmesser; Prozesswerte bleiben unverändert.')}
      // Neu uebernommener Prusa-Drucker: alle Druckerwerte jetzt aus dem Geruest, danach gehoeren sie Simpliy.
      const fresh=env.state.profile_schema>=P.SCHEMA&&env.printerOf(env.mainProcess());
      if(fresh?.needs_settings){fresh.settings=P.pick(env.baseFlat,env.catalogByKey,['printer']);fresh.qualities=P.defaultQualities(env.baseFlat);delete fresh.needs_settings;env.update()}
    }catch(e){
      if(key!==env.baseKey)return;
      env.baseError=String(e);
      env.notify(env.baseError,true);
    }
    env.scheduleRender();
  })();
  return env.baseLoading;
}
async function ensureEngine(){
  if(env.state.engine_path)return true;
  const found=await fetch('/api/engine').then(r=>r.json()).catch(()=>({}));
  if(found.detected?.length){
    env.state.engine_path=found.detected[0];
    env.markSave();
    return true;
  }
  env.openModal('engine');
  env.render();
  env.notify('Bitte zuerst den PrusaSlicer-Pfad wählen.',true);
  return false;
}

  // Auf die Grunddaten warten, ohne ein laufendes Laden abzubrechen. Wird es von einem neueren abgelöst
// (Profilwechsel), zählt das neuere. Neu geladen wird nur, wenn danach nichts vorliegt.
async function waitForBase(){
  const settle=async()=>{let running;do{running=env.baseLoading;await running}while(running!==env.baseLoading)};
  await settle();
  if(!env.baseFlat){env.baseKey='';loadBase();await settle()}
  return env.baseError;
}

  return {waitForBase, autoPickPrusa, baseName, catalogDefaults, enginePreset, ensureEngine, fillTool, loadBase, onlyTool, presetReady, reconcileNozzles, syncPrusaPrinter};
}
