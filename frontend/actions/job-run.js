// Slicen ausfuehren, Vorschau laden, G-Code und Netze exportieren, G-Code-Datei oeffnen.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {readPreview} from '../core/preview-data.js';
import {BLOCK_ADVICE} from '../core/advice.js';
import {plateModels} from '../core/plate-plan.js';

export function createJobRun(env) {
const safeName=text=>text.replace(/[\\/:*?"<>|]/g,'_').trim()||'Druck';
function timeStamp(){
  const now=new Date(),two=n=>String(n).padStart(2,'0');
  return `${now.getFullYear()}${two(now.getMonth()+1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}
async function outputPath(extension,plate){
  const first=plateModels(env.state,plate).find(m=>m.enabled!==false);
  return env.invoke('choose_output',{name:`${safeName(first.name.replace(/\.[^.]+$/,''))}_${timeStamp()}`,extension});
}
function skippedNote(ignored){
  const keys=ignored.filter(x=>!x.key.startsWith('simpliy.')).map(x=>x.key);
  return keys.length?` · nicht übergeben: ${keys.join(', ')}`:'';
}
async function runEngine(prepared,plate,label=''){
  const poll=setInterval(async()=>{try{const [text,percent]=await Promise.all([env.invoke('slicing_status'),env.invoke('slicing_progress')]);if(!env.jobPolling||!engineBusy)return;if(text)env.setJobStatus(label+text);env.setProgress(Number(percent)*.84||0)}catch{}},120);
  let engineBusy=false,engineDone=false;
  env.jobPolling=true;
  try{
    // Rust slict und prüft als Text und wandelt für binäre Ausgabe genau diesen Stand um.
    const job=structuredClone(prepared.job),binary=job.config.configuration.printer_settings.binary_gcode===true;
    env.setProgress(1);const started=env.invoke('slice_preview',{enginePath:env.state.engine_path,job});
    setTimeout(()=>{engineBusy=env.jobPolling&&!engineDone},150);
    const result=await started;const ascii={...result,output:result.preview||result.output};engineDone=true;engineBusy=false;env.setProgress(84);
    await env.addThumbnails(ascii.output,plate);
    const supportInfo=ascii.supportInfo||null;
    if(env.cancelAll)throw Error('Slicing abgebrochen.');
    if(binary)await env.addThumbnails(result.output,plate);
    const first=plateModels(env.state,plate).find(m=>m.enabled!==false);
    const name=`${safeName(first?.name?.replace(/\.[^.]+$/,'')||'Druck')}_${timeStamp()}.${binary?'bgcode':'gcode'}`;
    env.setProgress(90);
    env.features.outputs.set(plate,{path:result.output,previewPath:ascii.output,stamp:prepared.stamp,name,supportInfo,partBottom:Number(ascii.partBottom)||0,printOrder:ascii.printOrder||[],notes:ascii.notes||[],gapNote:(ascii.notes||[]).some(n=>n.startsWith('Hinweis: Die Engine hat etwa'))});
    if(ascii.notes?.length)env.notify(ascii.notes.join('\n'));
    if(ascii.printOrder?.length>1)env.notify(`Druckreihenfolge (sequentiell): ${ascii.printOrder.join(' → ')}`);
    keepOutputFiles();

    env.previews.delete(plate);
    if(env.state.ui.active_plate===plate){env.preview=null;env.previewMode=false;env.previewPath='';env.previewStamp=''}
    return result;
  }finally{clearInterval(poll);env.jobPolling=false}
}
// Dateien aller gesliceten Platten vor dem Aufraeumen alter Vorschauen schuetzen (sonst fehlt der G-Code beim Senden/Anzeigen)
/** Sequentieller Druck: tatsächliche Druckreihenfolge aus dem G-Code der Engine (Anzeige neben dem Dateinamen). */
function orderNote(out){return (out?.printOrder?.length>1?' · Druckreihenfolge: '+out.printOrder.join(' → '):'')+(out?.gapNote?' · Hinweis: Schichten ohne druckbaren Inhalt ausgelassen (Wände zu dünn?)':'')}
function keepOutputFiles(){const paths=[...env.features.outputs.values()].flatMap(o=>[o.path,o.previewPath]).filter(Boolean);return env.invoke('keep_previews',{paths}).catch(()=>{})}
async function loadPreview(plate){
  const out=env.features.outputs.get(plate);if(!out)return false;
  let cached=env.previews.get(plate);
  const displayPath=out.previewPath||out.path;
  if(!cached||cached.path!==displayPath){
    // Rust meldet das Einlesen als 95 bis 100.
    const poll=env.jobRunning?setInterval(async()=>{
      try{const percent=Number(await env.invoke('slicing_progress'));if(env.jobRunning&&percent>=95)env.setProgress(90+(percent-95)*1.8)}catch{}
    },120):null;
    try{
      const data=readPreview(env.readPacket(await env.invoke('read_preview',{path:displayPath})));
      cached={data,path:displayPath,stamp:out.stamp};
    }finally{clearInterval(poll)}
    env.previews.set(plate,cached);
    if(env.previews.size>3)env.previews.delete(env.previews.keys().next().value);
  }
  if(env.state.ui.active_plate!==plate)return false;
  env.previewExternal=false;env.preview=cached.data;env.previewPath=out.savedPath?'Export: '+out.savedPath:(out.name||'Druck')+' - nur Vorschau, noch nicht exportiert'+orderNote(out);env.previewStamp=cached.stamp;
  env.stopPlayback();Object.assign(env.previewView,{layer:env.preview.layers.length-1,minLayer:0,role:'all',move:null});env.previewMode=true;return true;
}
/**
 * G-Code öffnen: nur ansehen und analysieren. Die Datei wird gelesen (.gcode, unkomprimiertes .bgcode) und in der G-Code-Ansicht gezeigt;
 * sie wird nicht verändert, nicht als Ergebnis der Platte geführt und nicht exportiert oder gesendet.
 */
/** Editor → 3D: die Bahn, die zu einer Zeile des G-Codes gehört, in der Vorschau zeigen (Schicht und Weg innerhalb der Schicht). */
function showPathAtLine(line){
  const lines=env.preview?.data?.line;
  if(!lines?.length){env.notify('Die Vorschau enthält keine Zeilenzuordnung. Bitte den G-Code neu analysieren.',true);return}
  let lo=0,hi=lines.length;while(lo<hi){const mid=(lo+hi)>>1;if(lines[mid]<line-1)lo=mid+1;else hi=mid}
  if(lo>=lines.length){env.notify(`Ab Zeile ${line} gibt es keine druckende Bahn.`,true);return}
  let layer=0;while(layer<env.preview.layers.length-1&&env.preview.layers[layer].end<=lo)layer++;
  const first=layer?env.preview.layers[layer-1].end:0;
  env.stopPlayback();Object.assign(env.previewView,{layer,minLayer:layer,role:'all',move:lo-first+1});env.previewMode=true;
  env.setJobStatus(`Zeile ${lines[lo]+1}: Schicht ${layer+1}, Weg ${lo-first+1} (die Anzeige reicht bis zu diesem Weg)`);env.render();
}
/** 3D → Editor: Bahn angeklickt (Strg+Klick: Editor an dieser Zeile öffnen). */
function pathPicked(index,edit){
  const lines=env.preview?.data?.line;if(!lines||index==null||lines[index]===undefined)return;
  env.pickedGcodeLine=lines[index]+1;
  let layer=0;while(layer<env.preview.layers.length-1&&env.preview.layers[layer].end<=index)layer++;
  env.setJobStatus(`Bahn: G-Code-Zeile ${env.pickedGcodeLine}, Schicht ${layer+1}, ${env.preview.roles?.[env.preview.data.role[index]]||'Weg'} (Strg+Klick öffnet den Editor an dieser Zeile)`);
  if(edit){env.gcodeEditor.openAtLine(env.pickedGcodeLine);env.pickedGcodeLine=0}
  env.render();
}
async function openGcodeFile(){
  if(env.jobRunning)return env.notify('Während des Slicens kann keine Datei geöffnet werden.',true);
  try{
    const path=await env.invoke('choose_gcode',{title:'G-Code öffnen'});if(!path)return;
    env.setJobStatus('G-Code wird gelesen');
    const data=readPreview(env.readPacket(await env.invoke('read_preview',{path})));
    env.preview=data;env.previewExternal=true;env.previewPath='Geöffnet (nur lesen): '+path.split(/[\\/]/).pop();env.previewStamp='';env.externalGcodePath=path;
    env.stopPlayback();Object.assign(env.previewView,{layer:env.preview.layers.length-1,minLayer:0,role:'all',move:null});env.previewMode=true;
    env.setJobStatus('G-Code geöffnet: '+env.preview.layers.length+' Schichten');env.render();
  }catch(e){env.setJobStatus('G-Code konnte nicht geöffnet werden');env.notify(String(e),true)}
}
async function sliceNow(){
  if(env.jobRunning)return;env.jobRunning=true;env.cancelAll=false;
  try{const plate=env.state.ui.active_plate,prepared=await env.prepareJob(plate);if(!prepared)return;
    env.beginProgress();env.setJobStatus('Slicing wird vorbereitet');env.render();await runEngine(prepared,plate);
    env.setJobStatus('Vorschau wird geladen');const shown=await loadPreview(plate);env.setProgress(100);
    const supports=env.features.outputs.get(plate)?.supportInfo;
    // Die Hinweise der Vorschau stehen vorn, damit diese Meldung sie nicht verdrängt.
    const messages=[...(env.features.outputs.get(plate)?.notes||[]),...(prepared.supportNotes||[]),...(supports?.warning?[supports.warning]:[])];
    if(messages.length)env.notify(messages.join('\n'),!!supports?.warning||prepared.warned);
    env.setJobStatus(`${shown?'Vorschau bereit: '+env.preview.layers.length+' Schichten':'Platte vorbereitet'}${supports?' · '+supports.text:''}${skippedNote(prepared.ignored)}`);
  }catch(e){env.setJobStatus(String(e).split('\n').slice(0,2).join(' '));env.notify(String(e),true)}finally{env.jobRunning=false;env.endProgress();env.render()}
}
async function sliceAllPlates(){
  if(env.jobRunning)return;const plates=env.state.plates.filter(p=>plateModels(env.state,p.id).some(m=>m.enabled!==false));
  if(!plates.length)return env.notify('Auf keiner Platte liegt ein Modell zum Drucken.',true);
  env.jobRunning=true;env.cancelAll=false;let done=0;
  try{const jobs=[];for(const plate of plates){const prepared=await env.prepareJob(plate.id);if(!prepared){env.setJobStatus(`Nicht gestartet: ${plate.name}`);return}jobs.push({plate,prepared})}
    env.beginProgress(0,jobs.length);env.render();for(const [i,{plate,prepared}] of jobs.entries()){if(env.cancelAll)break;env.beginProgress(i,jobs.length);await runEngine(prepared,plate.id,`Platte ${i+1}/${jobs.length}: `);done++}
    if(env.features.outputs.has(env.state.ui.active_plate))await loadPreview(env.state.ui.active_plate);
    const warnings=jobs.flatMap(({plate})=>{
      const warning=env.features.outputs.get(plate.id)?.supportInfo?.warning;
      return warning?[`${plate.name}: ${warning}`]:[];
    });
    const messages=[...(env.features.outputs.get(env.state.ui.active_plate)?.notes||[]),...jobs.flatMap(j=>j.prepared.supportNotes||[]),...warnings];
    if(messages.length)env.notify(messages.join('\n'),warnings.length>0||jobs.some(j=>j.prepared.warned));
    env.setJobStatus(env.cancelAll?`Abgebrochen, ${done} von ${jobs.length} Platten vorbereitet`:`${done} Platten vorbereitet; noch nicht exportiert`);
  }catch(e){env.setJobStatus(`${done} von ${plates.length} Platten fertig. ${String(e).split('\n')[0]}`);env.notify(String(e),true)}finally{env.jobRunning=false;env.endProgress();env.render()}
}
async function exportGcode(){
  const plate=env.state.ui.active_plate,out=env.features.outputs.get(plate);
  if(!out)return env.notify('Bitte zuerst diese Platte slicen.',true);
  if(out.stamp!==env.stampPlate(plate))return env.notify('Die Vorschau ist veraltet. Bitte vor dem Export neu slicen.',true);
  const info=out.supportInfo;
  if(info?.blocking?.length)return env.notify(`Export gesperrt: ${info.blocking.join(', ')}.\n${info.warning}\n${BLOCK_ADVICE}`,true);
  if(info?.warning&&!await env.confirmRemove(`${info.warning}\n\nG-Code trotzdem speichern?`))return;
  try{const extension=out.name?.toLowerCase().endsWith('.bgcode')?'bgcode':'gcode';const name=(out.name||'Druck.gcode').replace(/\.(?:bgcode|gcode)$/i,'');const path=await env.invoke('choose_output',{name,extension});if(!path)return;
    await env.invoke('export_preview',{source:out.path,output:path});out.savedPath=path;if(env.previewMode)env.previewPath='Export: '+path;env.setJobStatus(`G-Code gespeichert: ${path}`);env.render();
  }catch(e){env.notify(String(e),true)}
}
function renderExportDialog(){
  const row=(format,title,text)=>`<button class="full export-choice" data-action="export-as" data-format="${format}"><strong>${title}</strong><span>${text}</span></button>`;
  return `<div class="export-dialog">${row('3mf','3MF','Projekt mit Einstellungen, Bemalung und Stützen')}${row('stl','STL','Nur die Geometrie der Modelle in Bettlage')}${row('obj','OBJ','Nur die Geometrie, je Modell ein benanntes Objekt')}</div>`;
}
async function exportMeshes(format){
  try{
    const plate=env.state.ui.active_plate;
    const prepared=await env.prepareJob(plate,{quiet:true});
    if(!prepared)return;
    const output=await outputPath(format,plate);
    if(!output)return;
    const notes=await env.invoke('export_mesh',{enginePath:env.state.engine_path,job:prepared.job,output});
    if(notes.length)env.notify(notes.join('\n'));
    env.setJobStatus(`${format.toUpperCase()} gespeichert: ${output}`);
  }catch(e){
    env.notify(String(e),true);
  }
}
async function exportProject(){
  try{
    const plate=env.state.ui.active_plate;
    const prepared=await env.prepareJob(plate);
    if(!prepared)return;
    const output=await outputPath('3mf',plate);
    if(!output)return;
    await env.invoke('export_project',{enginePath:env.state.engine_path,job:prepared.job,output});
    env.setJobStatus(`3MF gespeichert: ${output}`);
  }catch(e){
    env.notify(String(e),true);
  }
}

  return {exportGcode, exportMeshes, exportProject, loadPreview, openGcodeFile, orderNote, pathPicked, renderExportDialog, runEngine, showPathAtLine, sliceAllPlates, sliceNow};
}
