// Konfiguration: Export, Import, Wiederherstellung aus Simpliy-G-Code und Prusa-Profile.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {PLACE} from '../core/settings-layout.js';
import {baseValues, convert} from '../core/engine-config.js';
import * as P from '../core/profiles.js';

export function createConfigTransfer(env) {
// Geruest fuer einen importierten Prusa-Drucker: Struktur aus den Systemprofilen, Werte bleiben die importierten.
/** Druckerliste der Engine fuer die Auswahl der Engine-Grundlage (nur lesen). */
async function loadEnginePrinters(){
  if(env.prusaPrinters.length||!window.__TAURI__||!env.state.engine_path)return;
  try{
    const data=await env.invoke('query_prusa_profiles',{enginePath:env.state.engine_path,printer:null});
    env.prusaPrinters=data.printer_models.flatMap(m=>[...(m.printer_profiles||[]),...(m.variants||[]).flatMap(v=>v.printer_profiles||[])].map(p=>({...p,technology:m.technology,vendor_name:m.vendor_name}))).sort((a,b)=>(/^Simpliy/.test(b.name)-/^Simpliy/.test(a.name))||a.name.localeCompare(b.name));
    env.render();
  }catch{}
}
async function skeletonFor(printerName){
  try{
    const answer=await env.invoke('query_prusa_profiles',{enginePath:env.state.engine_path,printer:printerName});
    const print=answer.print_profiles?.[0];
    if(print)return {printer:printerName,print:print.name,tool:print.tool_print_profiles?.[0]||'',filament:print.filament_profiles?.[0]||''};
  }catch{}
  return {...(env.enginePreset()||P.DEFAULT_SKELETON)};
}
async function addImportedPrinter(src){
  const existing=env.state.printers.find(p=>p.name===src.name&&p.settings);
  if(existing&&await env.confirmRemove(`Den Drucker „${src.name}“ gibt es schon. Seine Druckerwerte mit dem Import aktualisieren?\n(Abbrechen = als neuen Drucker anlegen)`)){
    Object.assign(existing.settings,src.settings);if(src.skeleton)existing.engine=P.neutralSkeleton(P.toolsOf(src.skeleton));return existing;
  }
  const skeleton=src.skeleton||await skeletonFor(src.name);
  const pr=P.makePrinter({name:existing?`${src.name} (Import)`:src.name,base:{...env.baseFlat,...src.settings},byKey:env.catalogByKey,skeleton,taken:env.state.printers.map(x=>x.id)});
  pr.settings={...pr.settings,...src.settings};pr.manufacturer='Prusa-Import';
  env.state.printers.push(pr);return pr;
}
function addImportedMaterial(src){
  const m=P.makeMaterial({name:src.name,values:{...env.baseFlat,...src.values},byKey:env.catalogByKey,taken:env.state.filaments.map(x=>x.id)});
  if(Array.isArray(src.colors))m.colors=env.clone(src.colors);
  if(env.state.filaments.some(x=>x.name===m.name))m.name=`${m.name} (Import)`;
  env.state.filaments.push(m);return m;
}
// ---- Konfiguration: Export, Import und Wiederherstellung aus Simpliy-G-Code ----------------------------------------
const safeFileName=n=>String(n||'Konfiguration').replace(/[\\/:*?"<>|]+/g,'_').trim()||'Konfiguration';
const appVersion=()=>env.legal?.version||'';
/** Verwendete Auto-Konfigurationen: je Kategorie nur die gewählte Option samt ihren verbundenen Parametern. */
function usedAuto(proc){
  const out=[];
  for(const c of P.autoCategories(env.state)){
    const option=env.autoList(c.id,proc).find(x=>x.id===proc[env.autoField[c.id]]);
    if(option){const o=env.clone(option);if(c.id==='material')delete o.colors;out.push({cat:c.id,catName:c.name,keys:[...env.controls(c.id)],option:o})}
  }
  return out;
}
/** Exportierte Offsets: die aktiven Regeln plus alle düsenabhängigen Regeln (sie gelten je Düse und gehören zusammen). */
function exportOffsets(proc){const all=env.offsetsOf(proc),active=P.activeOffsets(proc,all,proc.values||{},env.nozzleSizeOf);return [...active,...all.filter(o=>o.cat==='nozzle'&&!active.includes(o))]}
/** Prozess, sein Drucker (ohne die Listen anderer Schichthöhen/Materialien), nur die verwendeten Auto-Konfigurationen und aktive Offsets. */
function processBundle(proc,withOrigins=true){
  const printer=env.clone(env.printerOf(proc));
  if(printer){printer.qualities=[];printer.default_quality='';printer.materials=[];printer.default_material=''}
  return P.configBundle({proc,printer,auto:usedAuto(proc),offsets:exportOffsets(proc),color:(c=>c?{materialName:env.materialOf(proc)?.name||'',...env.clone(c)}:null)(env.activeColorOf(proc)),app:appVersion(),withOrigins});
}
function exportConfig(kind){
  const proc=env.activeProcess();
  if(!proc?.values&&kind!=='printer')return env.notify('Dieser Prozess wird gerade umgestellt. Bitte kurz warten.',true);
  const printer=kind==='printer'?(env.state.printers.find(x=>x.id===env.libraryActions.view.printerEdit)||env.printerOf(proc)):env.printerOf(proc);
  if(!printer)return env.notify('Es ist kein Drucker vorhanden.',true);
  const bundle=kind==='printer'?P.configBundle({printer,app:appVersion()}):processBundle(proc);
  // Favoriten gehoeren zur Datei, nicht in den G-Code.
  if(kind!=='printer'&&(env.state.favorites||[]).length)bundle.favorites=[...env.state.favorites];
  const name=kind==='printer'?printer.name:proc.name;
  env.download(new Blob([JSON.stringify(bundle,null,2)],{type:'application/json'}),`${safeFileName(name)}.simpliyconfig.json`);
  const used=(bundle.auto||[]).map(a=>`${a.catName}: ${a.option.name}`).join(', ');
  env.notify(kind==='printer'?`Drucker „${printer.name}“ exportiert.`:`Konfiguration „${proc.name}“ exportiert. Auto-Konfigurationen: ${used||'keine'}.`);
}
function freshId(list,make){return make({name:'x',base:{},values:{},byKey:env.catalogByKey,taken:list.map(x=>x.id)}).id}
/**
 * Drucker aus einer Simpliy-Konfiguration. Gibt es ihn schon, werden nur abweichende Druckerwerte übernommen;
 * Schichthöhen, Materialien und alles andere bleiben unverändert.
 */
async function addSimpliyPrinter(src){
  const rec=env.clone(src);
  const existing=env.state.printers.find(p=>p.name===rec.name);
  if(existing){
    const changed=Object.keys(rec.settings||{}).filter(k=>!P.sameValues(rec.settings[k],existing.settings?.[k]));
    if(!changed.length)return existing;
    if(await env.confirmRemove(`Der Drucker „${rec.name}“ existiert schon. ${changed.length} abweichende Druckerwerte übernehmen (${changed.slice(0,5).join(', ')}${changed.length>5?' …':''})?\nSchichthöhen, Materialien und alle anderen Werte bleiben unverändert.\n(Abbrechen = als neuen Drucker anlegen)`)){
      for(const k of changed)(existing.settings??={})[k]=rec.settings[k];
      return existing;
    }
    rec.name=`${rec.name} (Import)`;
  }
  rec.id=freshId(env.state.printers,P.makePrinter);
  rec.materials=[];rec.default_material='';
  if(!rec.qualities?.length)rec.qualities=P.defaultQualities({...(env.baseFlat||{}),...(rec.settings||{})});
  if(!rec.qualities.some(q=>q.id===rec.default_quality))rec.default_quality=rec.qualities.find(q=>q.id==='layer-20')?.id||rec.qualities[0]?.id||'';
  env.state.printers.push(rec);return rec;
}
/**
 * Eine verwendete Auto-Konfiguration in den Entwurf übernehmen: vorhandene Optionen bleiben unverändert, es wird nur
 * gewählt. Neue Optionen liegen im Prozess (proc.pending) und werden erst mit „Prozess speichern“ angelegt.
 */
function adoptAuto(entry,proc,report){
  const cat=entry.cat;
  if(!P.autoCategories(env.state).some(c=>c.id===cat)){
    report.push(`${entry.catName||cat}: „${entry.option.name}“ – diese Auto-Konfiguration gibt es hier nicht (Werte stehen trotzdem im Prozess)`);
    return;
  }
  const valuesOf=o=>cat==='material'?(o.settings||{}):(o.values||{});
  const option={...entry.option};
  if(cat!=='material'&&cat!=='quality')option.kind=cat;
  const r=P.adoptOption(env.autoList(cat,proc),option,valuesOf);
  if(r.added)((proc.pending??={})[cat]??=[]).push(r.added);
  proc[env.autoField[cat]]=r.option.id;
  report.push(`${env.catName(cat)}: ${r.option.name} – ${r.status==='same'?'vorhandene Option gewählt':r.status==='new'?'neue Option im Entwurf':'Kopie im Entwurf, Original unverändert'}`);
}
/** Farbe samt Farb-Offsets aus der Datei: gleiche vorhandene Farbe waehlen, sonst im Entwurf anlegen (Vorhandenes bleibt unveraendert). */
function adoptColor(src,proc,report){
  if(!env.materialOf(proc)){report.push(`Farbe „${src.name}“: kein Material gewählt (Farb-Offsets nicht übernommen)`);return}
  const strip=({name,colour,colour2,transparent,rainbow,neon,glow,offsets})=>({name,colour,colour2:colour2||'',transparent:!!transparent,rainbow:!!rainbow,neon:!!neon,glow:!!glow,offsets:offsets||{}});
  const list=env.colorsOf(proc);
  const same=list.find(x=>P.sameValues(strip(x),strip(src)));
  if(same){proc.color_id=same.id;report.push(`Farbe: ${same.name} – vorhandene Farbe gewählt`);return}
  let name=src.name;if(list.some(x=>x.name===name))name=`${src.name} (Import)`;
  const col={...env.clone(src),id:P.makeColor({taken:list.map(x=>x.id)}).id,name};delete col.materialName;
  env.editColors(proc,l=>l.push(col));proc.color_id=col.id;
  report.push(`Farbe: ${name} – ${name===src.name?'neue Farbe':'Kopie'} im Entwurf mit ${Object.keys(col.offsets||{}).length} Farb-Offset(s)`);
}
/** Druckerwerte aus der Datei: abweichende Werte kommen als Werte in den Prozess, der Drucker selbst bleibt unverändert. */
function adoptPrinterValues(src,proc,report){
  const byName=env.state.printers.find(p=>p.name===src.name);
  const target=byName||env.printerOf(proc);
  if(byName&&byName.id!==proc.printer_id)proc.printer_id=byName.id;
  const diff=Object.keys(src.settings||{}).filter(k=>!P.sameValues(src.settings[k],(target?.settings||{})[k])&&!(k in proc.values));
  for(const k of diff)proc.values[k]=env.clone(src.settings[k]);
  report.push(byName
    ?`Drucker „${target.name}“ gewählt, ${diff.length} abweichende Druckerwerte im Prozess`
    :`Drucker „${src.name}“ gibt es hier nicht: ${diff.length} abweichende Druckerwerte im Prozess, Drucker „${target?.name}“ bleibt`);
}
/** Konfiguration (aus Datei oder G-Code) in den Prozess-Entwurf einlesen. Gespeichert wird erst mit „Prozess speichern“. `only:'printer'` = nur den Drucker (Druckerverwaltung). */
async function applyConfig(bundle,label,{only=''}={}){
  const proc=env.activeProcess();
  if(only==='printer'){
    if(!bundle.printer)return env.notify('Die Datei enthält keinen Drucker.',true);
    if(!await env.confirmRemove(`Drucker „${bundle.printer.name}“ aus „${label}“ übernehmen?\nEinen vorhandenen Drucker mit gleichem Namen ändert das nur bei abweichenden Druckerwerten und nach Rückfrage.`,{title:'Drucker laden',ok:'Übernehmen'}))return;
    const pr=await addSimpliyPrinter(bundle.printer);env.libraryActions.view.printerEdit=pr.id;env.update();
    return env.notify(`Drucker „${pr.name}“ übernommen. Mit „Speichern“ im Druckerfenster sichern.`);
  }
  const doProcess=!!bundle.process,doPrinter=!!bundle.printer;
  const autos=[...(bundle.auto||[])];
  // Ältere Dateien: Material als eigener Eintrag.
  if(bundle.material&&!autos.some(a=>a.cat==='material'))autos.push({cat:'material',catName:'Material',keys:[],option:bundle.material});
  const picks=bundle.auto_select||[];
  const offsets=bundle.auto_offsets||[];
  if((doProcess||doPrinter||autos.length||picks.length||offsets.length)&&!proc?.values)return env.notify('Dieser Prozess wird gerade umgestellt. Bitte kurz warten.',true);
  const wants=[];
  if(doProcess)wants.push(`Prozesswerte „${bundle.process.name}“ ersetzen die Werte von „${proc.name}“`);
  if(doPrinter&&doProcess)wants.push(`Drucker „${bundle.printer.name}“: abweichende Druckerwerte kommen in den Prozess`);
  for(const a of autos)wants.push(`Auto-Konfiguration ${a.catName||a.cat}: ${a.option.name}`);
  for(const s of picks)wants.push(`Auto-Konfiguration ${s.catName}: ${s.name} wählen`);
  if(offsets.length)wants.push(`${offsets.length} Auto-Konfig-Offset(s)`);
  if((bundle.favorites||[]).length)wants.push(`${bundle.favorites.length} Favorit(en) zur Favoritenliste hinzufügen`);
  if(bundle.color&&doProcess)wants.push(`Farbe „${bundle.color.name}“ mit ${Object.keys(bundle.color.offsets||{}).length} Farb-Offset(s)`);
  if(!wants.length)return env.notify('Die Datei enthält nichts, was hier übernommen werden kann.',true);
  if(!await env.confirmRemove(`Aus „${label}“ einlesen:\n\n• ${wants.join('\n• ')}\n\nDas Einlesen ändert nur den Entwurf dieses Prozesses. Vorhandene Auto-Konfigurationen (z. B. andere Schichthöhen) werden nicht verändert. Gespeichert wird erst mit „Prozess speichern“; mit „Abbrechen“ im Prozessfenster ist alles wieder weg.`,{title:'Konfiguration einlesen',ok:'Einlesen'}))return;
  const report=[];
  if(doProcess){
    const data=env.clone(bundle.process.data||{});
    // Genau die Werte der Datei; Verweise (Ids) auf Optionen der Quelle werden unten neu gesetzt.
    proc.values=data.values||{};
    proc.origins=Object.fromEntries(Object.keys(proc.values).map(k=>[k,`Import: ${label}`]));
    if(data.tool!==undefined)proc.tool=data.tool;
    delete proc.library_id;delete proc.pending;proc.color_id='';
    report.push(`${Object.keys(proc.values).length} Prozesswerte`);
  }
  if(doPrinter&&doProcess)adoptPrinterValues(bundle.printer,proc,report);
  for(const a of autos)adoptAuto(a,proc,report);
  if(bundle.color&&doProcess)adoptColor(bundle.color,proc,report);
  if((bundle.favorites||[]).length){const have=new Set(env.state.favorites||[]),add=bundle.favorites.filter(k=>PLACE.has(k)&&!have.has(k));if(add.length){(env.state.favorites??=[]).push(...add);report.push(`${add.length} Favorit(en) hinzugefügt`)}}
  for(const s of picks){
    const option=env.autoList(s.cat,proc).find(o=>o.name===s.name);
    if(option){proc[env.autoField[s.cat]]=option.id;report.push(`${s.catName}: ${option.name} gewählt`)}
    else report.push(`${s.catName}: „${s.name}“ gibt es hier nicht (Auswahl unverändert)`);
  }
  if(offsets.length){
    const have=new Set(env.offsetsOf(proc).map(o=>JSON.stringify(o)));
    const add=offsets.filter(o=>!have.has(JSON.stringify(o)));
    if(add.length)((proc.pending??={}).offsets??=[]).push(...env.clone(add));
    report.push(`${add.length} neue Offset(s) im Entwurf`);
  }
  env.update();
  env.notify(`Eingelesen (noch nicht gespeichert):\n${report.join('\n')}\nMit „Prozess speichern“ sichern.`);
}
/** Simpliy-G-Code lesen. Nur G-Code, den Simpliy Slicing erzeugt hat. */
async function importGcodeConfig(file){
  try{
    const head=await file.slice(0,3*1024*1024).text();
    const r=P.readGcodeConfig(head);
    if(!r)return env.notify('Das ist kein G-Code von Simpliy Slicing. Nur Dateien, die Simpliy erzeugt hat, enthalten die Konfiguration.',true);
    if(r.kind==='exact')return await applyConfig(r.bundle,file.name);
    // Ältere Datei: nur die Einstellungsübersicht (Text). Werte werden zurück in Engine-Werte gewandelt,
    // die Auto-Konfigurationen werden über ihre Namen gewählt (nichts wird überschrieben).
    if(!env.baseFlat){await env.loadBase();if(!env.baseFlat)return env.notify('Die Engine ist noch nicht bereit.',true)}
    const proc=env.activeProcess();
    const values={},skipped=[],names={};
    for(const [key,text] of r.entries){
      if(['processName','printerName'].includes(key)&&!names[key])names[key]=text;
      if(key.startsWith('autoConfigure'))names[key]=text;
      if(key.startsWith('simpliy.')){try{values[key]=JSON.parse(text)}catch{skipped.push(key)}continue}
      const spec=env.catalogByKey.get(key);if(!spec)continue;
      try{values[key]=convert(text,spec,proc?.values?.[key]??env.baseFlat[key])}catch{skipped.push(key)}
    }
    const printer=P.makePrinter({name:names.printerName||'Drucker aus G-Code',base:values,byKey:env.catalogByKey,taken:[]});
    const picks=P.autoCategories(env.state).map(c=>({cat:c.id,catName:c.name,name:names[`autoConfigure${c.name.replace(/\s+/g,'')}`]})).filter(s=>s.name&&s.name!=='–');
    const bundle={format:P.CONFIG_FORMAT,version:2,process:{name:names.processName||'Prozess aus G-Code',data:{values:P.pick(values,env.catalogByKey,['print'])}},printer,auto:[],auto_select:picks,auto_offsets:[]};
    await applyConfig(bundle,`${file.name} (Zusammenfassung, Version ${r.info.app||'?'})`);
    if(skipped.length)env.notify(`${skipped.length} Werte konnten nicht gelesen werden: ${skipped.slice(0,6).join(', ')}${skipped.length>6?' …':''}`,true);
  }catch(e){env.notify(`G-Code lesen fehlgeschlagen: ${e.message||e}`,true)}
}
/** Eine Datei mit Konfiguration: Simpliy-G-Code, Simpliy-Konfiguration (.json) oder wie bisher Prusa-Dateien. */
async function importConfigFile(file,{only=''}={}){
  if(/\.(gcode|gco|g)$/i.test(file.name))return importGcodeConfig(file);
  if(/\.bgcode$/i.test(file.name))return env.notify('Binärer G-Code (.bgcode) kann nicht gelesen werden. Bitte als normalen G-Code (.gcode) erzeugen.',true);
  if(/\.json$/i.test(file.name)){
    let parsed;try{parsed=JSON.parse(await file.text())}catch{parsed=null}
    if(parsed?.format===P.CONFIG_FORMAT){try{return await applyConfig(P.readConfig(parsed),file.name,{only})}catch(e){return env.notify(e.message,true)}}
    if(parsed?.format==='SimpliyMaterial')return importPrusa(file,'material');
  }
  return importPrusa(file,only==='printer'?'printer':'process');
}
/** Prusa-Datei lesend uebernehmen. Nichts wird als Prozess gespeichert; Drucker und Material nur nach Rueckfrage. */
async function importPrusa(file,target){
  try{
    if(target==='material'&&/\.json$/i.test(file.name)){
      const parsed=JSON.parse(await file.text());
      if(parsed?.format==='SimpliyMaterial'){
        const m={...parsed.material,id:P.makeMaterial({name:'x',values:{},byKey:env.catalogByKey,taken:env.state.filaments.map(x=>x.id)}).id};
        if(env.state.filaments.some(x=>x.name===m.name))m.name=`${m.name} (Import)`;
        env.state.filaments.push(m);env.libraryActions.view.filamentEdit=m.id;env.update();return env.notify(`Material „${m.name}“ importiert.`);
      }
    }
    if(!await env.ensureEngine())return;
    if(!env.baseFlat){await env.loadBase();if(!env.baseFlat)return env.notify('Die Engine ist noch nicht bereit.',true)}
    env.setJobStatus('Prusa-Datei wird gelesen');
    const answer=await env.invoke('prusa_import',{enginePath:env.state.engine_path,filename:file.name,dataBase64:await env.fileBase64(file),skeleton:env.enginePreset()||P.DEFAULT_SKELETON});
    const r=P.translateImport(answer,env.catalogByKey,baseValues);
    const notes=[...r.notes];
    if(r.unknown.length)notes.push(`${r.unknown.length} Werte kennt PrusaSlicer 3.0 nicht; sie bleiben unter Fortgeschritten › Freie Parameter erhalten: ${r.unknown.slice(0,8).join(', ')}${r.unknown.length>8?' …':''}`);
    let summary='';
    if(target==='process'){
      const proc=env.activeProcess();
      if(!proc.values)return env.notify('Dieser Prozess wird gerade umgestellt. Bitte kurz warten.',true);
      Object.assign(proc.values,env.clone(r.process));
      proc.origins??={};for(const k of Object.keys(r.process))proc.origins[k]=`Import: ${file.name}`;
      summary=`${Object.keys(r.process).length} Werte in „${proc.name}“ geladen (nicht gespeichert)`;
      if(r.printer&&Object.keys(r.printer.settings).length&&await env.confirmRemove(`Die Datei enthält den Drucker „${r.printer.name}“ (${Object.keys(r.printer.settings).length} Werte). Als eigenen Drucker übernehmen und für diesen Prozess verwenden?`)){
        const pr=await addImportedPrinter(r.printer);proc.printer_id=pr.id;summary+=`, Drucker „${pr.name}“`;
      }
      if(r.material&&await env.confirmRemove(`Material „${r.material.name}“ zusätzlich in die zentrale Materialbibliothek aufnehmen?`)){
        const m=addImportedMaterial(r.material);proc.material_id=m.id;summary+=`, Material „${m.name}“ in der Bibliothek`;
      }
    }else if(target==='printer'){
      if(!r.printer||!Object.keys(r.printer.settings).length)return env.notify('Die Datei enthält keine Druckereinstellungen.',true);
      const pr=await addImportedPrinter(r.printer);env.libraryActions.view.printerEdit=pr.id;summary=`Drucker „${pr.name}“ mit ${Object.keys(r.printer.settings).length} Werten übernommen`;
    }else{
      if(!r.material||!Object.keys(r.material.values).length)return env.notify('Die Datei enthält keine Materialeinstellungen.',true);
      const m=addImportedMaterial(r.material);env.libraryActions.view.filamentEdit=m.id;summary=`Material „${m.name}“ mit ${Object.keys(m.settings).length} Werten übernommen`;
    }
    env.setJobStatus('Bereit');env.update();
    env.notify([summary,...notes].join('\n'),notes.length>0&&!summary);
  }catch(e){env.setJobStatus('Bereit');env.notify(`Import fehlgeschlagen: ${e.message||e}`,true)}
}

  return {exportConfig, importConfigFile, importPrusa, loadEnginePrinters, processBundle};
}
