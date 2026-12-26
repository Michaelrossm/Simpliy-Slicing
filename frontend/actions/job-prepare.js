// Slicen vorbereiten: Werte je Platte, Zonen, Stuetzenkontakte und der Auftrag fuer die Engine.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {visibleProcesses} from '../core/process-utils.js';
import {PLACE} from '../core/settings-layout.js';
import {baseValues, compileConfig, display} from '../core/engine-config.js';
import {effectiveBed, buildJob, fansAndTemps} from '../core/print-job.js';
import {placement} from '../core/geometry.js';
import {activeRules} from '../core/vendor-rules.js';
import {withPlateBedTemperature} from '../core/material-variables.js';
import {supportCount} from '../core/support-plate.js';
import {materialWarning, namedProblem, overhangArea, overhangWarning, OVERHANG_AREA} from '../core/advice.js';
import {profileHints} from '../core/profile-check.js';
import {plateModels, plateProcesses, planPlate} from '../core/plate-plan.js';
import * as P from '../core/profiles.js';
import {candidatesOf, defaultChoice, applyChoice, headOf} from '../core/slice-selection.js';
import {printerConflicts} from '../core/process-printer-rule.js';
import * as Z from '../core/zone-plan.js';
import {planNativeZones, installNativeZones, canUseLegacyZoneFallback} from '../core/native-zone-plan.js';

export function createJobPrepare(env) {
/** Z-Bereiche der Zonen-Prozesse des gewaehlten Modells (fuer die blauen Quader in der Ansicht). */
/** Raft-Höhe für die Zonenanzeige: nach dem Slicen die tatsächliche der Engine, vorher eine Schätzung (1,5 × Schichthöhe je Raft-Schicht, gemessen mit PrusaSlicer 3.0.0-alpha15). */
function zoneBase(){
  const out=env.features.outputs.get(env.state.ui.active_plate);
  if(out&&out.stamp===stampPlate(env.state.ui.active_plate))return {base:out.partBottom||0,estimated:false};
  const values=plateValues(),layers=Number(Array.isArray(values.raft_layers)?values.raft_layers[0]:values.raft_layers)||0;
  const height=Z.millimetres(values.layer_height)||0.2;
  return {base:layers>0?Math.round(layers*1.5*height*100)/100:0,estimated:layers>0};
}
function zonesOfSelected(models){
  const m=models.find(x=>x.id===env.state.ui.selected_model_id);
  if(!m)return [];
  const {base,estimated}=zoneBase();
  const processes=visibleProcesses(env.state.processes);
  const assigned=Z.zonesOfModel(m,processes);
  const main=processes.find(p=>p.id===m.process);
  if(main && Z.zoneActive(main)) assigned.unshift(Z.zoneOf(main));
  // Show the currently edited process as a preview even before it has been
  // assigned. This does not silently change the slicing assignment.
  const active=env.activeProcess();
  const preview=active && Z.zoneActive(active) && active.id!==m.process && !(m.zone_processes||[]).includes(active.id)
    ? [{...Z.zoneOf(active),unassigned:true}] : [];
  return [...assigned,...preview].map(z=>({...z,base,estimated}));
}
/**
 * Vorab-Sperren fuer Zonen-Prozesse: nur Faelle, die sicher zusammengesetzt werden koennen. Der G-Code selbst wird
 * zusaetzlich in Rust gegen das tatsaechliche Schichtraster geprueft.
 */
async function checkZoneSafety(list,wanted,main,job){
  const valuesOf=p=>p.values?env.nozzleValues.slicing(env.resolve(env.processProfile(p),p).values,p,env.offsetsOf(p),env.colorOptions(p),env.nozzleSizeOf,env.ruleDefault):env.resolve(env.processProfile(p),p).values;
  const reason=Z.zoneBlockReason({models:list.filter(m=>m.enabled!==false).length,tools:env.toolCount(),hasSupportPlate:!!job.supportPlate,mainValues:main.values,zoneValues:wanted.map(valuesOf)});
  if(reason){env.notify(reason,true);env.setJobStatus('Zonen gesperrt');return true}
  for(const zp of wanted){
    const bad=Z.heightMismatch(main.values,valuesOf(zp));
    if(!bad)continue;
    env.setJobStatus('Zonen gesperrt');
    const ask=Z.heightMessage(main.process.name,zp.name,bad)+String.fromCharCode(10,10)+`Zum Zonen-Prozess „${zp.name}“ wechseln?`;
    if(await env.confirmRemove(ask,{title:'Zonen: Schichthöhen passen nicht',ok:'Zum Prozess',cancel:'Schließen'})){env.state.active_process_id=zp.id;env.activeSettingTab='Schicht';env.openProcess()}
    return true;
  }
  return false;
}
function layersOf(plate){
  const procs=plateProcesses(plateModels(env.state,plate),visibleProcesses(env.state.processes),env.activeProcess());
  // Auto-Konfig-Offsets gelten beim Slicen; der eingestellte Wert bleibt unveraendert.
  const main=env.zones.mainId();if(main)procs.sort((a,b)=>(b.id===main)-(a.id===main));
  return procs.map(process=>({process,bundle:env.processProfile(process),values:process.values?env.nozzleValues.slicing(env.resolve(env.processProfile(process),process).values,process,env.offsetsOf(process),env.colorOptions(process),env.nozzleSizeOf,env.ruleDefault):env.resolve(env.processProfile(process),process).values}));
}
function plateValues(plate=env.state.ui.active_plate){return layersOf(plate)[0].values}
function materialValues(bundle, process=env.activeProcess()){
  const materials={},problems=[];
  if(env.toolCount()<2)return {materials,problems};
  // Ein fuer T1, T2, ... gewaehltes Prusa-Material gilt dort auch gegen das Material des Prozesses.
  // Durchmesser, Skripte und Pressure Advance gehoeren zum Drucker und bleiben.
  (env.enginePreset()?.filaments||[]).slice(0,env.toolCount()).forEach((name,slot)=>{
    if(!slot||!name)return;
    const own={};
    for(const spec of env.catalog){
      if(spec.box!=='filament'||!Array.isArray(env.baseFlat[spec.key]))continue;
      if(/gcode$|^pressure_advance|^filament_diameter$|^custom_parameters/.test(spec.key))continue;
      own[spec.key]=env.baseFlat[spec.key][slot];
    }
    materials[slot+1]=own;
  });
  for(const [tool,chosen] of Object.entries(env.state.tool_materials||{})){
    if(!chosen||Number(tool)>env.toolCount())continue;
    if(chosen.startsWith('lib:')){
      const m=env.autoList('material',process).find(x=>x.id===chosen.slice(4));
      if(m?.settings)materials[tool]={...materials[tool],...P.pick(m.settings,env.catalogByKey,['filament'])};
      else problems.push(`T${tool-1}: Das gewählte Material gibt es in der Bibliothek nicht mehr.`);
      continue;
    }
    const [catId,optId]=chosen.split('|');
    const found=bundle.profile.categories.find(c=>c.id===catId)?.options.find(o=>o.id===optId);
    if(found)materials[tool]={...materials[tool],...found.assignments};
    else problems.push(`T${tool-1}: Das gewählte Material gibt es im Profil „${bundle.profile.name}“ nicht.`);
  }
  return {materials,problems};
}
// Auch Änderungen an einem reinen Zonen-Prozess machen den alten G-Code ungültig.
function zoneLayersOf(plate){
  const wanted=new Set(plateModels(env.state,plate).filter(m=>m.enabled!==false).flatMap(m=>m.zone_processes||[]));
  return visibleProcesses(env.state.processes).filter(p=>wanted.has(p.id)&&env.zoneActive(p)).map(process=>({process,bundle:env.processProfile(process),values:process.values?env.nozzleValues.slicing(env.resolve(env.processProfile(process),process).values,process,env.offsetsOf(process),env.colorOptions(process),env.nozzleSizeOf,env.ruleDefault):env.resolve(env.processProfile(process),process).values}));
}
const supportOptimizationRevision=new Map();
/** Nur die Einstellungen der Platte (ohne Modelle und Stuetzen): Prozess-, Drucker- und Materialwerte, Zonen, Preset, Werkzeugmaterialien. */
function settingsStamp(plate=env.state.ui.active_plate){
  return JSON.stringify([
    layersOf(plate).map(l=>[l.process.id,l.process.tool,l.values,env.printerOf(l.process)?.id,l.process.material_id]),
    zoneLayersOf(plate).map(l=>[l.process.id,l.process.tool,l.process.zone,l.values,env.printerOf(l.process)?.id]),
    env.state.ui.prusa_preset,
    env.state.tool_materials,
  ]);
}
function stampPlate(plate=env.state.ui.active_plate){
  return JSON.stringify([
    layersOf(plate).map(l=>[l.process.id,l.process.tool,l.values]),
    zoneLayersOf(plate).map(l=>[l.process.id,l.process.tool,l.process.zone,l.values,env.printerOf(l.process)?.id]),
    env.state.ui.prusa_preset,
    env.state.tool_materials,
    supportOptimizationRevision.get(plate)||0,
    plateModels(env.state,plate).map(({name,...model})=>model),
    env.state.ui.slice_choice?.[plate]||null,
  ]);
}
/** Veraltete Stuetzen vor dem Slicen nachziehen. Rueckgaengig bleibt moeglich. */
async function adjustSupports(plate,bed,problems){
  const notes=[],list=()=>plateModels(env.state,plate);
  let remembered=false;
  for(const model of list()){
    if(model.enabled===false||!env.meshes.has(model.path)||!supportCount(model))continue;
    try{
      await env.supports.edit({model,plate,models:list,bed:()=>bed},{op:'refresh'},answer=>{
        if(!answer.data)return;
        if(!remembered){env.models.remember();remembered=true}
        model.straightSupports=answer.data;
        notes.push(`${model.name}: ${answer.notice}`);
      });
    }catch(error){problems.push(`${model.name}: ${error.message||error}`)}
  }
  if(remembered)env.update();
  return notes;
}
/** Groessen aus der Druckereinstellung `thumbnails` (z. B. "300x300/PNG, 64x64/PNG"); nur PNG. */
async function addThumbnails(path,plate){
  try{
    const spec=String(plateValues(plate).thumbnails??env.baseFlat?.thumbnails??'');
    const sizes=[...spec.matchAll(/(\d+)\s*x\s*(\d+)(?:\/(\w+))?/gi)].filter(m=>!m[3]||/png/i.test(m[3])).map(m=>[Number(m[1]),Number(m[2])]).filter(([w,h])=>w>0&&h>0&&w<=1024&&h<=1024);
    if(!sizes.length||!env.viewport)return;
    const images=sizes.map(([width,height])=>({width,height,png:env.viewport.thumbnail(width,height)})).filter(i=>i.png);
    if(images.length)await env.invoke('add_thumbnails',{path,images});
  }catch(e){globalThis.testLog?.push?.(`Vorschaubild: ${e}`)}
}
/**
 * Vor dem Slicen: Gibt es mehrere Prozesse für den Drucker der Platte, wählt der Nutzer die zu verwendenden Prozesse und den Druckmodus
 * (Fenster wie „Prozesse zur Vorbereitung auswählen“). Die Wahl gilt nur für diesen Auftrag und wird danach zurückgenommen.
 */
async function prepareJob(plate=env.state.ui.active_plate,opts={}){
  if(opts.quiet)return prepareJobInner(plate,opts);
  const processes=visibleProcesses(env.state.processes),models=plateModels(env.state,plate),active=env.activeProcess();
  const cands=candidatesOf(processes,env.printerOf(plateProcesses(models,processes,active)[0])?.id);
  if(cands.length<2)return prepareJobInner(plate,opts);
  const mainProc=plateProcesses(models,processes,active)[0],head=headOf(mainProc?P.effective(mainProc,env.printerOf(mainProc)).values:{});
  const choice=await env.sliceSelect.ask({head,cands,choice:defaultChoice(cands,models,processes,active?.id,env.state.ui.slice_choice?.[plate],head),models,processes,activeId:active?.id});
  if(!choice){env.setJobStatus('Abgebrochen: keine Prozessauswahl');return null}
  (env.state.ui.slice_choice??={})[plate]=choice;env.markSave();
  const stamp=stampPlate(plate); // Stand der Platte samt Wahl, vor der vorübergehenden Anwendung
  const applied=applyChoice({models,processes,activeId:active?.id,choice});
  if(applied.error){env.notify(applied.error,true);return null}
  if(applied.excludedNames.length)env.notify(`Nicht gedruckt (Prozess nicht gewählt): ${applied.excludedNames.join(', ')}.`);
  if(applied.droppedZones.length)env.notify(`Zonenprozesse ohne Auswahl entfallen für diesen Druck: ${applied.droppedZones.join(', ')}.`);
  env.temporaryChange++;
  try{const prepared=await prepareJobInner(plate,opts);if(prepared)prepared.stamp=stamp;return prepared}
  finally{applied.restore();env.temporaryChange--}
}
async function prepareJobInner(plate=env.state.ui.active_plate,opts={}){
  await env.nozzleReady;
  if(window.__TAURI__&&!await env.fileWatch.ensureCurrent(env.watchedPaths(plateModels(env.state,plate).filter(m=>m.enabled!==false)))){env.notify('Nicht gestartet: Eine Modelldatei wurde geändert und nicht neu geladen.',true);return null}
  await env.reconcileNozzles(); // geänderte Düse: Herstellerwerte des Druckers vor dem Auftrag anpassen
  let layers=layersOf(plate);
  if(layers.some(l=>env.isDraft(l.bundle))){
    env.notify('Der MK3S-Teilport ist ein gesperrter Entwurf. Das Profil „MK3S RRF“ oder eine geprüfte Kopie verwenden.',true);
    return null;
  }
  if(!await env.ensureEngine())return null;
  await env.fillTool();
  if(!env.presetReady()){
    await env.handleAction('open-prusa-presets',{dataset:{}});
    env.notify('Bitte Drucker, Druckprofil, Werkzeug und Material auswählen.',true);
    return null;
  }
  // Wird das Basisprofil waehrend des Wartens neu angefordert (Preset geaendert), endet der alte Ladevorgang ohne Ergebnis: auf den neuen warten.
  for(let pending=env.loadBase();pending;pending=env.baseLoading){
    await pending;
    if(env.baseConfig||env.baseError||pending===env.baseLoading)break;
  }
  if(!env.baseConfig){
    env.notify(env.baseError||'Das Basisprofil ist noch nicht geladen.',true);
    return null;
  }
  // Genau dieses Basisprofil gilt fuer den ganzen Auftrag; wird es waehrend der Vorbereitung gewechselt, nicht mischen, sondern abbrechen.
  // Ebenso die Einstellungen: nach dem Warten frisch lesen und bis zum fertigen Auftrag festhalten (kein Mischen alter und neuer Werte).
  layers=layersOf(plate);
  if(layers.some(l=>env.isDraft(l.bundle))){env.notify('Der MK3S-Teilport ist ein gesperrter Entwurf. Das Profil „MK3S RRF“ oder eine geprüfte Kopie verwenden.',true);return null}
  const base=env.baseConfig,flat=env.baseFlat,loadedKey=env.baseKey,settingsAt=settingsStamp(plate);
  const baseChanged=()=>{if(env.baseKey===loadedKey&&env.baseConfig===base&&settingsStamp(plate)===settingsAt)return false;env.notify('Drucker, Düse, Material oder Prozess wurden während der Vorbereitung gewechselt. Bitte erneut slicen.',true);env.setJobStatus('Abgebrochen: Einstellungen gewechselt');return true};
  // Eine Platte wird auf einem Drucker gedruckt: Alle Prozesse darauf muessen ihn verwenden.
  // Prozess ohne vorhandenen Drucker: nicht still auf den aktiven Drucker ausweichen, sondern manuelle Zuordnung verlangen.
  const orphan=layers.find(l=>l.process.values&&!env.state.printers.some(p=>p.id===l.process.printer_id));
  if(orphan){env.notify(`Der Prozess „${orphan.process.name}“ hat keinen Drucker. Bitte im Prozessdialog unter „Drucker“ einen Drucker zuordnen.`,true);return null}
  const plateprinters=new Set(layers.filter(l=>l.process.values).map(l=>env.printerOf(l.process)?.id));
  if(plateprinters.size>1){env.notify('Die Prozesse dieser Platte verwenden verschiedene Drucker. Bitte einen Drucker für alle wählen.',true);return null}
  const list=plateModels(env.state,plate);
  const clash=printerConflicts(list.filter(m=>m.enabled!==false),visibleProcesses(env.state.processes),env.printerOf,env.activeProcess().id)[0];
  if(clash){env.notify(clash,true);return null}
  for(const model of list)if(model.enabled!==false)await env.loadMesh(model.path);

  const {materials,problems}=materialValues(layers[0].bundle,layers[0].process);
  const plan=planPlate({base:flat,layers,byKey:env.catalogByKey,materials});
  problems.push(...plan.errors);
  await env.supports.settled();
  const adjusted=await adjustSupports(plate,effectiveBed(flat,plan.values,env.catalogByKey),problems);
  const prepared=list.map(model=>{
    const proc=visibleProcesses(env.state.processes).find(p=>p.id===model.process)||env.activeProcess();
    const settings={...plan.objects.get(proc.id),...model.settings};
    if(model.tool){
      if(model.tool>env.toolCount())problems.push(`${model.name}: T${model.tool-1} gibt es im Basisprofil nicht.`);
      settings.extruder=model.tool;
    }
    return {...model,settings};
  });
  // Material je Werkzeug für Orca-Skriptvariablen (Verglasungstemperatur, Zusatzlüfter): Werkzeug 1 = Material des Prozesses, weitere nach Zuordnung
  const mainMaterial=env.autoList('material',layers[0].process).find(f=>f.id===layers[0].process.material_id);
  const orcaMaterials=Array.from({length:env.toolCount()},(_,i)=>{const chosen=env.state.tool_materials?.[i+1];return (chosen?.startsWith('lib:')&&env.autoList('material',layers[0].process).find(f=>f.id===chosen.slice(4)))||mainMaterial||{}});
  await env.catalogDefaults(env.printerOf(layers[0].process));
  const rules=activeRules(env.state),plateName=env.printerOf(layers[0].process)?.bed_type||'';
  const built=buildJob({base:base,values:withPlateBedTemperature(plan.values,layers[0].process.origins,{rules,plate:plateName,materials:orcaMaterials}),byKey:env.catalogByKey,models:prepared,meshes:env.meshes,supportKeys:env.supports.schema().keys,orca:{materials:orcaMaterials,plate:plateName},exclude:env.printerOf(layers[0].process)?.exclude_areas||[],rules,firstLayer:env.firstLayerFields(env.printerOf(layers[0].process))});
  if(baseChanged())return null;
  problems.push(...built.problems);
  if(built.job){built.job.summary=env.settingsSummary(layers,list,plan.values);
   {const main=layers[0].process;built.job.restore=P.gcodeConfigLines(env.processBundle(main,false))}
Object.assign(built.job,fansAndTemps(plan.values,env.toolCount()));built.job.coasting=P.coastingOf(plan.values)}
  // Native Prozesszonen werden vor dem Stützen-Preflight in den temporären Auftrag geschrieben.
  // Das bisherige Verfahren bleibt als ausdrücklich gewählte, eingeschränkte Sonderlösung.
  const zoneLayers=opts.quiet?[]:zoneLayersOf(plate);
  let nativeZones=null;
  let notes=[];
  if(!opts.quiet&&built.job&&list.some(m=>m.enabled!==false&&m.zone_processes?.length)){
    const zoneModels=prepared.map(m=>({...m,mainProcessId:(visibleProcesses(env.state.processes).find(p=>p.id===m.process)||env.activeProcess()).id}));
    for(const zl of zoneLayers) if(env.isDraft(zl.bundle)) problems.push(`${zl.process.name}: gesperrtes Entwurfsprofil in einer Zone.`);
    const jobBed=effectiveBed(flat,plan.values,env.catalogByKey);
    nativeZones=planNativeZones({base:base,byKey:env.catalogByKey,models:zoneModels,layers,zones:zoneLayers,tools:env.toolCount(),
      printerOf:p=>env.printerOf(p)?.id,
      heightOf:m=>placement(m,env.meshes.get(m.path),jobBed).max[2]});
    problems.push(...nativeZones.problems);
    const installed=installNativeZones(built.job,nativeZones);
    notes.push(...installed.notes);problems.push(...installed.problems);
  }
  if(!problems.length&&built.job?.supportPlate){
    try{
      const checked=await env.invoke('support_prepare',{enginePath:env.state.engine_path,job:built.job});
      notes.push(...checked.notes);problems.push(...checked.problems);
    }catch(error){problems.push(String(error.message||error))}
  }
  if(problems.length){
    const named=problems.map(text=>namedProblem(text,key=>PLACE.get(key)?.label));
    env.notify(named.slice(0,8).join('\n'),true);
    env.setJobStatus(named[0]);
    return null;
  }

  if(plan.conflicts.length&&!opts.quiet){
    const short=value=>{const text=env.vtext(value).replace(/\s+/g,' ');return text.length>32?`${text.slice(0,32)}…`:text};
    const lines=plan.conflicts.slice(0,9).map(c=>`• ${c.process.name}: ${PLACE.get(c.key)?.label||c.key} ${short(c.wanted)} → es gilt ${short(c.plate)}`);
    if(plan.conflicts.length>9)lines.push(`… und ${plan.conflicts.length-9} weitere`);
    const question=`Diese Werte kann die Engine nicht je Prozess ändern. Für die ganze Platte gilt der Hauptprozess „${layers[0].process.name}“:\n\n${lines.join('\n')}\n\nSo slicen? (Für anderes Material dem Prozess ein eigenes Werkzeug geben.)`;
    if(!await env.confirmRemove(question)){env.setJobStatus('Abgebrochen: Prozesswerte unterscheiden sich');return null}
  }

  const reviewLayers=[...layers,...zoneLayers];
  for(const bundle of opts.quiet?[]:new Set(reviewLayers.map(l=>l.bundle))){
    if(!env.needsReview(bundle))continue;
    const own=baseValues(compileConfig(base,reviewLayers.find(l=>l.bundle===bundle).values,env.catalogByKey).config);
    const facts=`Düse ${display(own.nozzle_diameter)} mm, ${display(own.temperature,{box:'filament'})} °C, Bett ${display(own.bed_temperature,{box:'filament'})} °C, Firmware ${own.gcode_flavor}`;
    if(!await env.confirmRemove(`„${bundle.profile.name}“ ist noch nicht auf deinem Drucker erprobt.\n\n${facts}\n\nHast du Werte, Start- und End-Skript geprüft?`))return null;
    bundle.manifest.source.reviewed=true;
    env.markSave();
  }
  if(!opts.quiet&&built.job&&nativeZones?.unsupported.length){
    const details=nativeZones.unsupported.map(z=>`${z.model} / ${z.zone}: ${z.keys.join(', ')}`).join('\n');
    const wanted=zoneLayers.map(l=>l.process);
    const message=`Diese Zonen-Werte unterstützt die native Höhenbereichs-Schnittstelle nicht:\n${details}`;
    // Der alte Merge ist keine pauschale Ausweichlösung. Kein anderer Drucker, keine
    // Hardware-/Firmwarewechsel, keine unbekannten Einstellungen, kein unkontrollierter Support-Merge.
    if(!canUseLegacyZoneFallback(nativeZones,env.catalogByKey)){
      env.notify(message+'\nBitte diese Werte im Hauptprozess angleichen.',true);env.setJobStatus('Zonen: nicht unterstützte Werte');return null;
    }
    const effectiveMain=baseValues(built.job.config);
    const effectiveZones=zoneLayers.map(l=>baseValues(compileConfig(base,l.values,env.catalogByKey).config));
    const reason=Z.zoneBlockReason({models:list.filter(m=>m.enabled!==false).length,tools:env.toolCount(),hasSupportPlate:!!built.job.supportPlate,mainValues:effectiveMain,zoneValues:effectiveZones});
    if(reason){env.notify(message+'\n'+reason,true);env.setJobStatus('Zonen: Sonderlösung nicht zulässig');return null;}
    for(let i=0;i<effectiveZones.length;i++){
      const mismatch=Z.heightMismatch(effectiveMain,effectiveZones[i]);
      if(mismatch){env.notify(Z.heightMessage(layers[0].process.name,wanted[i].name,mismatch),true);return null;}
    }
    if(await checkZoneSafety(list,wanted,layers[0],built.job))return null;
    if(!await env.confirmRemove(message+'\n\nFür diesen Auftrag die bisherige G-Code-Zusammenführung nutzen? Nur gleiche Schichtraster, ein Modell und ein Werkzeug; ohne Stützen. Ergebnis sorgfältig prüfen.'))return null;
    built.job.parts=[];
    for(const zp of wanted){
      env.setJobStatus(`Zone „${zp.name}“ wird vorbereitet`);
      env.temporaryChange++;
      const part=await env.zones.withProcess(list,zp,()=>prepareJob(plate,{quiet:true})).finally(()=>env.temporaryChange--);
      if(!part?.job)return null;
      built.job.parts.push({job:part.job,zone:{...env.zoneOf(zp),name:zp.name}});
    }
    notes.push('Zonen: ausdrücklich gewählte bisherige G-Code-Zusammenführung; kein natives gemeinsames Slicing.');
  }
  // Auto-Konfigurationsregeln ohne Wirkung: melden; bei Sicherheitsgrenzen nicht slicen.
  const ruleNotes=[];
  for(const l of [...layers,...zoneLayers]){
    if(!l.process?.values)continue;
    const bad=P.unappliedRules(env.resolve(env.processProfile(l.process),l.process).values,l.process,env.offsetsOf(l.process),env.nozzleSizeOf,env.ruleDefault);
    if(!bad.length)continue;
    const text=P.unappliedText(bad,l.process.name);
    if(bad.some(x=>x.safety)){env.notify(text,true);env.setJobStatus('Regel ohne Wirkung: gesperrt');return null}
    ruleNotes.push(text);
  }
  if(baseChanged())return null;
  const hints=opts.quiet?[]:[...ruleNotes,...jobHints(layers,list,plan.values)];
  return {...built,warned:hints.length>0,supportNotes:[...hints,...adjusted,...notes],stamp:stampPlate(plate),binary:built.job.config.configuration.printer_settings.binary_gcode===true};
}
/** Hinweise vor dem Druck; sie halten das Slicen nicht auf. */
function jobHints(layers,list,values){
  const main=layers[0].process,printer=env.printerOf(main);
  const materials=[...P.materialsFor(printer,env.state.filaments),...(printer?.material_profiles||[])];
  const hints=[materialWarning({process:main,printer,materials,values:{...env.baseFlat,...values}}),...profileHints({material:materials.find(m=>m.id===main.material_id)||null,values:{...env.baseFlat,...values}})];
  if(values.support_material!=='everywhere'){
    const bed=effectiveBed(env.baseFlat,values,env.catalogByKey);
    hints.push(overhangWarning(list.filter(m=>{const mesh=env.meshes.get(m.path);if(m.enabled===false||!mesh||supportCount(m)||Object.keys(m.paint?.supports||{}).length)return false;const box=placement(m,mesh,bed);return overhangArea(mesh,box.rows,box.offset)>OVERHANG_AREA}).map(m=>m.name)));
  }
  return hints.filter(Boolean);
}

  return {addThumbnails, layersOf, plateValues, prepareJob, stampPlate, supportOptimizationRevision, zonesOfSelected};
}
