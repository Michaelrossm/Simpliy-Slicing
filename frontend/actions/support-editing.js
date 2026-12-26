// Stuetzen setzen, entfernen, einstellen und exportieren.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {sectionRange} from '../core/section.js';
import {effectiveBed} from '../core/print-job.js';
import {placement} from '../core/geometry.js';
import {SUPPORT_MODES} from '../ui/support-panel.js';
import {supportCount} from '../core/support-plate.js';
import {createSupportClient} from '../core/support-client.js';
import {plateModels} from '../core/plate-plan.js';

export function createSupportEditing(env) {
const supports=createSupportClient({
  invoke:env.invoke,
  meshes:()=>env.meshes,
  resolve(plate){
    const layers=env.layersOf(plate),fallback=env.activeProcess();
    return model=>{
      const id=model.process||fallback?.id,layer=layers.find(l=>l.process.id===id)||layers[0];
      return {...env.baseFlat,...layer?.values,...model.settings};
    };
  },
  changed:()=>env.scheduleRender(),
  failed:text=>env.notify(text,true),
});
function supportContext(model){
  if(!model)return {model:null,mode:env.supportMode};
  const view=supports.views().get(model.id),stored=model.straightSupports;
  return {
    model,settings:supports.settings(model),schema:supports.schema(),mode:env.supportMode,tabs:env.supportTabs,
    automatic:stored?.automatic||[],manual:stored?.manual||[],count:supportCount(model),
    ready:env.meshes.has(model.path)&&model.enabled!==false,
    stale:!!view?.stale,cut:(model.volumes||[]).some(v=>v.cut),fallback:view?.fallback||0,substituted:view?.substituted||0,skipped:view?.skipped||0,
  };
}
function supportSource({allowCut=false}={}){
  const model=env.selectedModel(),mesh=model&&env.meshes.get(model.path);
  if(!model||!mesh||model.enabled===false){env.notify('Zuerst ein geladenes, aktives Modell auswählen.',true);return null;}
  if(!allowCut&&(model.volumes||[]).some(v=>v.cut)){
    env.notify('Bei geschnittenen Modellen ist die eigene Stützenerzeugung noch nicht verfügbar.',true);return null;
  }
  return {model,mesh,bed:env.currentBed()};
}
function setSupportMode(mode){
  if(mode!=='none'&&!SUPPORT_MODES[mode])return;
  env.supportMode=env.supportMode===mode?'none':mode;
  env.supportMoving=null;
  env.state.ui.tool='supports';
  env.state.ui.dock_open=true;
  env.update();
}
function supportScope(model){
  const plate=env.state.ui.active_plate;
  return {model,plate,models:()=>plateModels(env.state,plate),bed:env.currentBed};
}
async function supportPreview(point){
  const model=env.selectedModel();
  if(!model||!env.meshes.has(model.path)||model.id!==point.modelId||(model.volumes||[]).some(v=>v.cut))return null;
  try{return await supports.hover(supportScope(model),env.supportMode,!!env.supportMoving,{kind:point.kind,xyz:point.xyz})}
  catch{return null}
}
/** @returns Antwort aus Rust oder null */
async function editSupports(model,op,failure='Stützen'){
  try{
    return await supports.edit(supportScope(model),op,answer=>{
      if(answer.data){env.models.remember();model.straightSupports=answer.data;env.update()}
      if(answer.notice)env.notify(answer.notice,!!answer.error);
    });
  }catch(error){
    env.notify(`${failure}: ${error.message||error}`,true);
    env.scheduleRender();
    return null;
  }
}
const editStamp=()=>Date.now().toString(36);
async function onSupportPick(point){
  if(!SUPPORT_MODES[env.supportMode])return;
  const source=supportSource();if(!source)return;
  const {model}=source,mode=env.supportMode,moving=env.supportMoving;
  if(point.modelId!==model.id){env.notify('Bitte zuerst das zugehörige Modell auswählen.',true);return;}
  const at={kind:point.kind,xyz:point.xyz},stamp=editStamp(),area=mode.endsWith('area');
  const op=mode==='add'?{op:'add',point:at,id:`manual-${env.id('pillar')}`}
    :mode==='fill'?{op:'fill',point:at,id:`manual-${env.id('area')}`}
    :mode==='move'?(moving?{op:'move',support:moving.id,point:at,stamp}:{op:'select',point:at})
    :mode==='take'?{op:'take',point:at}
    :mode==='lock'?{op:'lock',point:at,stamp}
    :mode.startsWith('remove')?{op:'remove',point:at,area}
    :{op:'edit',point:at,area,stamp};
  const answer=await editSupports(model,op);
  if(!answer||answer.error||env.supportMode!==mode||env.selectedModel()!==model)return;
  if(mode==='move')env.supportMoving=answer.selected||null;
  else if(mode==='take')env.supportMode='none';
  else return;
  env.update();
}
async function onSupportWipe(points){
  const source=supportSource();if(!source||env.supportMode!=='wipe')return;
  const {model}=source;
  const own=points.filter(p=>p.modelId===model.id).map(p=>({kind:p.kind,xyz:p.xyz}));
  if(!own.length){env.notify('Bitte zuerst das zugehörige Modell auswählen.',true);return;}
  await editSupports(model,{op:'wipe',points:own});
}
async function changeSupportSetting(key,value){
  const source=supportSource();if(!source)return;
  await editSupports(source.model,{op:'setting',key,value,stamp:editStamp(),keep:env.supportTabs.view==='manual'},'Ungültige Stützeneinstellung');
}
/** @returns true, wenn die Aktion hierher gehoert */
function supportAction(action){
  if(action==='support-add'){setSupportMode('add');return true;}
  if(action==='support-remove'){setSupportMode('remove');return true;}
  if(action==='support-edit-all'||action==='support-generate'){
    const source=supportSource();
    if(source)editSupports(source.model,{op:action.slice('support-'.length),stamp:editStamp()});
    return true;
  }
  // Alte/geblockte Stützen lassen sich auch ohne geladenes Netz entfernen.
  if(action==='support-clear-auto'||action==='support-clear-all'){
    const model=env.selectedModel(),stored=model?.straightSupports,all=action==='support-clear-all';
    if(!stored||!(all?supportCount(model):stored.automatic?.length))return true;
    env.models.remember();
    model.straightSupports={...stored,automatic:[],manual:all?[]:stored.manual||[],erased:[],incomplete:false};
    if(all)env.supportMode='none';
    env.update();return true;
  }
  if(action==='support-export'){exportSupports();return true;}
  if(action==='support-optimize'){
    if(env.jobRunning)return true;
    const source=supportSource();
    if(source){
      const scope=supportScope(source.model);
      env.supportOptimizationRevision.set(scope.plate,(env.supportOptimizationRevision.get(scope.plate)||0)+1);
      supports.optimize({models:scope.models(),plate:scope.plate,bed:source.bed,
        marks:supports.settings(source.model).detectMinima?source.model.id:null});
      env.scheduleRender();
    }
    return true;
  }
  return false;
}
async function exportSupports(){
  const source=supportSource({allowCut:true});if(!source)return;
  const {model,bed}=source,plate=env.state.ui.active_plate;
  try{
    await supports.settled();
    const data=await env.invoke('support_stl',{plate:supports.request(plateModels(env.state,plate),plate,bed),id:model.id});
    env.download(new Blob([data instanceof ArrayBuffer?data:new Uint8Array(data)],{type:'model/stl'}),`${model.name.replace(/\.[^.]+$/,'')}-stuetzen.stl`);
    env.notify(`${supportCount(model)} Stützen als STL exportiert.`);
  }catch(error){env.notify(`Stützen: ${error.message||error}`,true)}
}
function dockContext(values){
  const model=env.selectedModel();
  const bed=effectiveBed(env.baseFlat,values,env.catalogByKey);
  const ctx={
    model,
    byKey:env.catalogByKey,
    paint:env.toolOptions,
    support:supportContext(model),
    section:env.sectionState,sectionRange:sectionRange(bed,env.sectionState.orientation),
    tools:env.toolCount(),
    featurePanel:['text','measure','repair'].includes(env.state.ui.tool)?env.features.panel(env.state.ui.tool):undefined,
    uniform:env.toolOptions.uniform,
    meshError:model&&(env.meshErrors.get(model.path)||(!model.path?'Datei bitte neu importieren.':!env.state.engine_path?'Prusa-Pfad fehlt.':'')),
    printer:env.state.ui.prusa_preset?.printer||env.state.printers.find(x=>x.id===env.state.active_printer_id)?.name||'Keiner',
    bedText:`${bed.maxX-bed.minX} × ${bed.maxY-bed.minY} × ${bed.height} mm`,
  };
  const mesh=model&&env.meshes.get(model.path);
  if(mesh){
    const box=placement(model,mesh,bed);
    const axis=env.toolOptions.cutAxis,lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
    for(let i=0;i<mesh.vertices.length;i++){lo[i%3]=Math.min(lo[i%3],mesh.vertices[i]);hi[i%3]=Math.max(hi[i%3],mesh.vertices[i])}
    let height=0;
    for(let i=2;i<mesh.vertices.length;i+=3)height=Math.max(height,mesh.vertices[i]);
    const extent=axis===2?height:hi[axis]-lo[axis];
    Object.assign(ctx,{size:box.size,position:[box.offset[0],box.offset[1],Number.isFinite(Number(model.bedZ))?Number(model.bedZ):-(Number(model.sink)||0)],meshHeight:extent,cutHeight:Math.min(env.toolOptions.cutHeight??extent/2,extent),cutAxis:axis,cutTilt:env.toolOptions.cutTilt});
  }
  return ctx;
}

  return {changeSupportSetting, dockContext, onSupportPick, onSupportWipe, setSupportMode, supportAction, supportPreview, supports};
}
