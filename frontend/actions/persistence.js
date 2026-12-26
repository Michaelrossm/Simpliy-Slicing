// Meldungen, Speichern des Arbeitsbereichs, Neuzeichnen anstossen und ungespeicherte Prozesse.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {syncVariants} from '../core/process-variants.js';
import * as P from '../core/profiles.js';

export function createPersistence(env) {
function notify(message,error=false){
  let el=env.$('#toast');
  if(!el){el=document.createElement('div');el.id='toast';document.body.append(el)}
  el.className=`toast ${error?'error':''}`;
  el.textContent=message;
  el.hidden=false;
  clearTimeout(env.toastTimer);
  env.toastTimer=setTimeout(()=>{el.hidden=true},error?9000:4500);
}
function markSave(){
  clearTimeout(env.saveTimer);
  env.saveTimer=setTimeout(sync,430);
  const status=env.$('#save-label');
  if(status)status.textContent='Arbeitsbereich wird gespeichert ...';
}
// Speichervorgaenge laufen nacheinander, sonst ueberholt ein alter Stand den neuen.
function sync(){
  if(!env.state)return env.saveChain;
  clearTimeout(env.saveTimer);
  env.saveTimer=null;
  env.saveChain=env.saveChain.then(async()=>{
    const snapshot=JSON.stringify(env.state);
    const status=env.$('#save-label');
    if(snapshot!==env.lastSynced){
      try{
        const r=await fetch('/api/state',{method:'PUT',headers:{'Content-Type':'application/json'},body:snapshot});
        const body=await r.json();
        if(!r.ok)throw Error(body.error||'Speichern fehlgeschlagen');
        env.lastSynced=snapshot;
      }catch(e){
        notify(`Speichern fehlgeschlagen: ${e.message}`,true);
        if(status)status.textContent='Speicherfehler';
        return;
      }
    }
    if(status)status.textContent='Arbeitsbereich gespeichert';
  });
  return env.saveChain;
}
// Nicht zwischen Maustaste unten und oben zeichnen, sonst geht der Klick verloren.
function scheduleRender(){
  env.renderQueued=true;
  setTimeout(()=>{
    if(!env.renderQueued||env.pointerDown)return;
    env.renderQueued=false;
    env.render();
  },0);
}
function update(){if(env.state&&!env.jobRunning&&!env.temporaryChange)syncVariants(env.state.processes);markSave();scheduleRender();reportUnsaved()}
// Rust haelt das Schliessen nur an, wenn hier ungespeicherte Prozesse gemeldet sind.
let unsavedTimer=null,unsavedSent=null;
function unsavedProcesses(){
  const library=env.state?.process_library||[];
  return (env.state?.processes||[]).filter(p=>p.values&&p.library_id&&P.unsaved(p,library));
}
function reportUnsaved(){
  if(!window.__TAURI__)return;
  clearTimeout(unsavedTimer);
  unsavedTimer=setTimeout(()=>{const now=unsavedProcesses().length>0;if(now!==unsavedSent){unsavedSent=now;env.invoke('set_unsaved',{value:now}).catch(()=>{})}},300);
}
async function closeRequested(){
  const open=unsavedProcesses();
  if(open.length&&!await env.confirmRemove(`${open.length===1?`Der Prozess „${open[0].name}“ hat`:`${open.length} Prozesse haben`} ungespeicherte Änderungen gegenüber dem gespeicherten Prozess.\n\nTrotzdem schließen? (Abbrechen = offen lassen und mit „Prozess speichern“ sichern)`))return;
  try{if(env.saveTimer)await sync()}catch{}
  await env.invoke('close_app');
}

  return {closeRequested, markSave, notify, reportUnsaved, scheduleRender, sync, update};
}
