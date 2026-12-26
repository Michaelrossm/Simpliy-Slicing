// Prozesswerte: Offsets, Temperaturen, Luefter, Werkzeuganzahl und der Entwurf fuer den Prozessdialog.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {baseOf, ownKeys} from '../core/process-variants.js';
import {getLanguage} from '../ui/i18n.js';
import {prusaEntry} from '../core/bed-match.js';
import {compileConfig, display} from '../core/engine-config.js';
import {renderMaterials} from '../ui/feature-panels.js';
import * as P from '../core/profiles.js';

export function createProcessValues(env) {
/** Grundwert der Engine-Konfiguration für Regeln auf Parameter, die nicht im Prozess stehen (nur bekannte Engine-Schlüssel). */
const ruleDefault=key=>env.catalogByKey.has(key)?env.baseFlat?.[key]:undefined;
function offsetMap(proc){const m=new Map();for(const [key,list] of P.effectiveRules(proc,env.offsetsOf(proc),proc.values||{},nozzleSizeOf)){const d=list.filter(r=>r.mode==='delta').reduce((s,r)=>s+Number(r.amount),0);if(d)m.set(key,d)}return m}
/** Düsengröße einer Option der Auto-Konfiguration „Düsendurchmesser“ (auch eigene Optionen). */
function nozzleSizeOf(optionId){return Number((env.state.presets||[]).find(p=>p.kind==='nozzle'&&p.id===optionId)?.values?.nozzle_diameter)}
// Weitere Temperatur-Sollwerte pro Schicht (eigener Simpliy-Wert): {t0:[[Schicht,Temp]],…,bed:[…],chamber:[…]}.
const tempsOf=proc=>structuredClone(proc?.values?.['simpliy.temps']&&typeof proc.values['simpliy.temps']==='object'?proc.values['simpliy.temps']:{});
function editTemps(change){
  const proc=env.activeProcess();
  if(!proc?.values)return env.notify('Weitere Sollwerte gibt es nur bei Prozessen der neuen Profilverwaltung.',true);
  const t=tempsOf(proc);change(t);
  env.writeSetting('simpliy.temps',t,proc,env.processProfile(proc));
}
// Zusaetzliche Luefter des Prozesses (eigener Simpliy-Wert, geht nicht an die Engine).
const fansOf=proc=>structuredClone(Array.isArray(proc?.values?.['simpliy.fans'])?proc.values['simpliy.fans']:[]);
function editFans(change){
  const proc=env.activeProcess();
  if(!proc?.values)return env.notify('Zusätzliche Lüfter gibt es nur bei Prozessen der neuen Profilverwaltung.',true);
  const fans=fansOf(proc);change(fans);
  env.writeSetting('simpliy.fans',fans,proc,env.processProfile(proc));
}
// Werkzeuganzahl kommt aus der Engine-Grundlage des Druckers: eine Grundlage mit einem Werkzeug mehr/weniger waehlen.
// Die Druckerwerte bleiben die eigenen (wie beim Wechsel im Drucker-Dialog).
async function changeToolCount(step){
  const pr=env.printerOf(env.activeProcess());
  if(!pr)return env.notify('Dem Prozess ist kein Drucker zugeordnet.',true);
  const want=Math.min(8,env.toolCount()+step);
  if(want<1||want===env.toolCount())return;
  pr.engine=P.neutralSkeleton(want);env.baseKey='';
  env.toolListsActions.view.activeExtruder=Math.min(env.toolListsActions.view.activeExtruder,want-1);
  env.update();env.notify(`${want} Extruder. Druckerwerte bleiben unverändert.`);
}
// G-Code-Kopf: Prozess, Auto-Konfigurationen, Modelle, Drucker und jeder Wert, wie er in Simpliy eingestellt ist.
function settingsSummary(layers,models,values){
  const main=layers[0].process,printer=env.printerOf(main),out=[];
  for(const l of layers)out.push(['processName',l.process.name]);
  if(main.values)for(const c of P.autoCategories(env.state)){
    const chosen=env.autoList(c.id,main).find(x=>x.id===main[env.autoField[c.id]]);
    out.push([`autoConfigure${c.name.replace(/\s+/g,'')}`,chosen?.name||'–']);
  }
  out.push(['targetModels',models.filter(m=>m.enabled!==false).map(m=>m.name).join(', ')]);
  out.push(['printerName',printer?.name||''],['printerManufacturer',printer?.manufacturer||''],['toolCount',String(env.toolCount())]);
  for(const key of Object.keys(values).sort())out.push([key,key.startsWith('simpliy.')?JSON.stringify(values[key]):display(values[key],env.catalogByKey.get(key)||{})]);
  return out;
}
function draftPresets(proc){
  const own=env.state.presets||[],pend=Object.entries(proc?.pending||{}).filter(([c])=>!['material','quality','offsets'].includes(c)).flatMap(([,l])=>l);
  return pend.length?[...own,...pend]:own;
}
/** Drucker mit den eingelesenen, noch nicht gespeicherten Schichthöhen/Materialien. */
function draftPrinter(proc,printer){
  if(!printer||!proc?.pending)return printer;
  const q=env.pendingOf(proc,'quality'),m=env.pendingOf(proc,'material');
  if(!q.length&&!m.length)return printer;
  return {...printer,qualities:[...(printer.qualities||[]),...q],materials:printer.materials?.length?[...printer.materials,...m.map(x=>x.id)]:printer.materials};
}
function processContext(){
  const proc=env.activeProcess(),bundle=env.processProfile(proc),{values,sources}=env.resolve(bundle,proc);
  const printer=env.printerOf(proc),library=env.state.process_library||[];
  const errors=env.baseConfig?compileConfig(env.baseConfig,values,env.catalogByKey).errors:[];
  return {
    proc,bundle,values,sources,errors,
    tools:env.toolCount(),
    profiles:env.state.profiles,
    categories:env.orderedCats(bundle).map(category=>({category,selected:env.selectedOption(category,proc)})),
    byKey:env.catalogByKey,
    base:env.baseFlat,
    baseName:env.baseName(),
    tab:env.activeSettingTab,
    page:env.settingsPage[env.activeSettingTab]||0,
    extruder:env.toolListsActions.view.activeExtruder,fans:fansOf(proc),fan:env.toolListsActions.view.activeFan,temps:tempsOf(proc),
    favs:env.state.favorites||[],favSearch:env.favorites.search(),zoneOn:!!(proc.zone&&(proc.zone.fromOn||proc.zone.toOn)),offsets:env.offsetsOf(proc),offsetView:(env.offsets.force(env.activeSettingTab==='Düse'?'nozzle':''),env.offsets.viewOf(proc)),printerList:env.state.printers.map(p=>({id:p.id,name:p.name})),materialList:env.autoList('material',proc).map(m=>({id:m.id,name:m.name})),printerNozzles:(prusaEntry(env.printerOf(proc),env.catalogEntriesSync)?.nozzles||env.catalogEntriesSync.find(e=>e.id===env.printerOf(proc)?.catalog_id)?.nozzles||[]),nozzlePanel:env.activeSettingTab==='Düse'?env.nozzleValues.context(proc):null,minAutoTemp:env.state?env.nozzleValues.minTemp():185,nozzleOf:env.nozzleValues.effects(proc),offsetDefault:(cat,option,key)=>P.defaultOffset(cat,env.autoList(cat,proc),option,key),lang:getLanguage(),offsetOf:offsetMap(proc),colorOf:P.colorOffsetMap(env.activeColorOf(proc)),colorHex:env.activeColorOf(proc)?.colour||'',colorName:env.activeColorOf(proc)?.name||'',colors:env.colorsOf(proc),shift:P.shift,shiftClamped:P.shiftClamped,colorStyle:P.colorTextStyle,offsetCats:P.autoCategories(env.state).map(c=>({...c,options:env.autoList(c.id,proc)})),
    search:env.settingSearch,
    highlight:env.highlightKey,
    target:env.settingEditTarget,
    autoMenu:env.autoConfigActions.view.autoMenu,labels:env.state.auto_labels||{},autoCats:P.autoCategories(env.state),
    modern:!!proc.values,variant:proc.variant?{own:ownKeys(proc),base:baseOf(proc,env.state.processes)?.name||''}:null,printers:env.state.printers,printer:draftPrinter(proc,printer),materials:env.autoList('material',proc),presets:draftPresets(proc),library,
    dirty:!!proc.values&&P.unsaved(proc,library),
    resettable:proc.values?new Set(Object.keys(proc.values).filter(k=>Object.hasOwn(printer?.settings||{},k))):null,
    network:{printer,secret:env.features.printerSecret(printer?.id),message:env.netMessage},
    slots:proc.values?renderMaterials({tools:env.toolCount(),preset:env.enginePreset()||{},filaments:env.prusaProfiles.find(x=>x.name===env.enginePreset()?.print)?.filament_profiles||[],bundle,assigned:env.state.tool_materials,library:env.autoList('material',proc)}):'',
  };
}

  return {changeToolCount, draftPresets, editFans, editTemps, nozzleSizeOf, processContext, ruleDefault, settingsSummary};
}
