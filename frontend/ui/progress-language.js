// Fortschrittsanzeige sowie Sprach- und Engine-Katalog der Parameter.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {PLACE, setEngineExtras} from '../core/settings-layout.js';
import {newSpecs} from '../core/engine-schema.js';
import {applyEngineTexts} from '../core/option-labels.js';
import {getLanguage} from './i18n.js';
import * as P from '../core/profiles.js';

export function createProgressLanguage(env) {
function progressHtml(){
  return `<div class="job-progress" id="job-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(env.progress.value)}" ${env.progress.shown?'':'hidden'}><i style="width:${env.progress.value}%"></i><b>${Math.round(env.progress.value)} %</b></div>`;
}
function beginProgress(index=0,count=1){
  if(!index)env.progress.value=0;
  Object.assign(env.progress,{shown:true,from:100*index/count,span:100/count});
  setProgress(0);
}
function setProgress(percent){
  env.progress.value=Math.max(env.progress.value,env.progress.from+env.progress.span*Math.max(0,Math.min(100,percent))/100);
  const bar=env.$('#job-progress');if(!bar||!bar.querySelector)return;
  bar.hidden=!env.progress.shown;
  bar.setAttribute('aria-valuenow',String(Math.round(env.progress.value)));
  bar.querySelector('i').style.width=`${env.progress.value}%`;
  bar.querySelector('b').textContent=`${Math.round(env.progress.value)} %`;
}
function endProgress(){env.progress.shown=false;const bar=env.$('#job-progress');if(bar)bar.hidden=true}
async function refreshLanguageCatalog() {
  if (!env.rawLanguageCatalog) return;
  const lang=getLanguage();
  const texts=window.__TAURI__&&env.state.engine_path
    ? await env.invoke('engine_texts',{enginePath:env.state.engine_path,language:lang}).catch(()=>({})) : {};
  const original=env.rawLanguageCatalog.map(c=>({...c,options:(c.options||[]).map(o=>({...o}))}));
  env.catalog=applyEngineTexts(original,texts,lang)
    .map(c=>({...c,label:lang==='de'?(PLACE.get(c.key)?.label||c.label):c.label}));
  for(const spec of [...P.AUTO_WIDTH_SPECS,...P.COASTING_SPECS])if(!env.catalog.some(c=>c.key===spec.key))env.catalog.push({...spec,tab:'Extruder',group:'',options:[]});
  applyEngineSchema();
}
function applyEngineSchema(){
  env.catalog=env.catalog.filter(c=>!c.fromSchema);
  const extra=newSpecs(env.engineSchema,env.catalog).map(c=>({...c,fromSchema:true}));
  env.catalog.push(...extra);setEngineExtras(extra);
  env.catalogByKey=new Map(env.catalog.map(c=>[c.key,c]));
}
/** Schema der aktiven Engine laden, sobald sich die Engine ändert. */
function syncEngineSchema(){
  if(!window.__TAURI__||!env.rawLanguageCatalog)return;
  const path=env.state.engine_path||'';
  if(path===env.schemaPath)return;
  env.schemaPath=path;
  (path?env.invoke('engine_schema',{enginePath:path}):Promise.resolve(null)).catch(error=>{console.error('Engine-Schema:',error);return null}).then(schema=>{
    if(path!==env.schemaPath)return;
    env.engineSchema=schema;applyEngineSchema();env.render();
  });
}

  return {beginProgress, endProgress, progressHtml, refreshLanguageCatalog, setProgress, syncEngineSchema};
}
