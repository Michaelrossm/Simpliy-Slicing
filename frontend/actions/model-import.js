// Modelle importieren (auch per Ablegen), Dateien waehlen und Profile verwalten.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).

export function createModelImport(env) {
function category(){return env.currentProfile().profile.categories.find(c=>c.id===env.profileEditorActions.view.editCat)}
function option(){return category()?.options.find(o=>o.id===env.profileEditorActions.view.editOpt)}
function makeProfile(){return {manifest:{format:'SimpliyProfile',schema_version:1,profile_id:env.id('profile'),engine_family:'PrusaSlicer',engine_target:'3.0.x',source:{kind:'created-in-simpliy'}},profile:{name:'Neues Profil',base_parameters:{},category_order:[],categories:[],processes:[]}}}
function addCategory(){const b=env.currentProfile().profile,c={id:env.id('cat'),name:`Kategorie ${b.categories.length+1}`,selection_mode:'single',selected:'',options:[]};b.categories.push(c);b.category_order.push(c.id);env.profileEditorActions.view.editCat=c.id;env.profileEditorActions.view.editOpt='';env.profileEditorActions.view.profilePanel='auto';if(env.modal!=='profile')env.openModal('profile');env.update()}
function selectDefaultOption(){const c=category(),o=option();if(c&&o)c.selected=o.id;env.update()}
function download(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000)}
async function importFile(file){if(!file)return;try{await env.sync();const r=await fetch('/api/import',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Filename':encodeURIComponent(file.name)},body:await file.arrayBuffer()});const obj=await r.json();if(!r.ok)throw Error(obj.error);env.state=obj.state;env.lastSynced=JSON.stringify(env.state);env.profileEditorActions.view.editCat='';env.profileEditorActions.view.editOpt='';env.modal='profile';env.profileEditorActions.view.profilePanel='auto';env.render();env.notify(`Profil importiert: ${env.currentProfile().profile.name}`)}catch(e){env.notify(`Import fehlgeschlagen: ${e.message}`,true)}}
async function exportCurrent(){try{await env.sync();const p=env.currentProfile();const r=await fetch(`/api/export/${encodeURIComponent(p.manifest.profile_id)}`);if(!r.ok){const j=await r.json();throw Error(j.error)}const blob=await r.blob();download(blob,`${p.profile.name.replace(/[\\/:*?"<>|]/g,'_')}.simpliyprofile`);env.notify('Simpliy-Profil als ZIP-Container exportiert.')}catch(e){env.notify(e.message,true)}}
function pickFile(accept,then){
  const input=document.createElement('input');input.type='file';input.accept=accept;input.hidden=true;
  input.addEventListener('change',()=>{const f=input.files[0];input.remove();if(f)then(f)});
  document.body.append(input);input.click();
}
async function fileBase64(file){
  const bytes=new Uint8Array(await file.arrayBuffer());let text='';
  for(let i=0;i<bytes.length;i+=0x8000)text+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
  return btoa(text);
}
function isDraft(bundle){
  // Auch eine Kopie aus einer Projektdatei bleibt gesperrt.
  return bundle.manifest.profile_id===env.DRAFT_ID||bundle.manifest.source?.kind==='s3d-fff-partial-port';
}
function needsReview(bundle){
  const source=bundle.manifest.source||{};
  return !!(source.kind==='s3d-fff-partial-port'||source.from_draft||source.requires_review)&&!source.reviewed;
}
/** Manuelle Aenderungen dorthin schreiben, woher der Wert sonst kommt. */
function absorbOverrides(bundle,proc){
  for(const [key,value] of Object.entries(proc.overrides||{})){
    const owner=env.orderedCats(bundle).reverse().map(c=>env.selectedOption(c,proc)).find(o=>Object.hasOwn(o?.assignments||{},key));
    if(owner)owner.assignments[key]=value;
    else bundle.profile.base_parameters[key]=value;
  }
  proc.overrides={};
}
function duplicateProfile(source){
  const copy=env.clone(source);
  copy.manifest.profile_id=env.id('profile');
  copy.manifest.source={kind:'duplicated-in-simpliy',...(needsReview(source)?{from_draft:true}:{})};
  copy.profile.name+=' – Kopie';
  return copy;
}
const MODEL_EXT=['stl','3mf','obj','step','stp','amf'];
async function importModels(dropped){
  try{
    if(!await env.ensureEngine())return;
    const chosen=Array.isArray(dropped)?dropped:await env.invoke('choose_models');
    if(!chosen.length)return;
    env.models.remember();
    env.setJobStatus('Modelle werden geladen');
    const failed=[];
    for(const file of chosen){
      env.meshes.delete(file.path);
      env.meshErrors.delete(file.path);
      await env.loadMesh(file.path);
      const mesh=env.meshes.get(file.path);
      if(!mesh){failed.push(`${file.name}: ${env.meshErrors.get(file.path)}`);continue}
      const model={...file,id:env.id('model'),plate:env.state.ui.active_plate};
      env.models.placeFree(model);
      env.state.models.push(model);
      env.state.ui.selected_model_id=model.id;
    }
    env.setJobStatus('Bereit');
    env.previewMode=false;
    env.update();
    if(failed.length)env.notify(failed.join('\n'),true);
  }catch(e){
    env.setJobStatus('Import fehlgeschlagen');
    env.notify(String(e),true);
  }
}
// Dateien aus dem Explorer auf das Fenster ziehen (Tauri meldet sie als Ereignis, nicht als HTML5-Drop).
function droppedModels(paths){
  const files=[],skipped=[];
  for(const path of paths||[]){
    const name=String(path).split(/[\\/]/).pop();
    if(MODEL_EXT.includes(name.split('.').pop().toLowerCase()))files.push({path,name});else skipped.push(name);
  }
  return {files,skipped};
}

  return {absorbOverrides, addCategory, category, download, droppedModels, duplicateProfile, exportCurrent, fileBase64, importFile, importModels, isDraft, makeProfile, needsReview, option, pickFile, selectDefaultOption};
}
