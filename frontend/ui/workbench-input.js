// Arbeitsbereich: 3D-Ansicht anbinden, Bemalen und die Aktionen und Eingaben der Werkzeuge.
// Aus app.js verschoben; Abhaengigkeiten kommen ausdruecklich ueber `env` (siehe actionEnv in app.js).
import {clampSectionPosition} from '../core/section.js';
import {visibleProcesses} from '../core/process-utils.js';
import {adaptiveRanges, layerLimits, LEVELS} from '../core/adaptive-layers.js';
import {display} from '../core/engine-config.js';
import {placement} from '../core/geometry.js';
import {plateModels} from '../core/plate-plan.js';
import {effectiveProcess} from '../core/slice-selection.js';

export function createWorkbenchInput(env) {
function layerFor(model,mesh){
  const painted=Object.values(model.paint||{}).some(layer=>Object.keys(layer).length);
  if(painted&&model.signature!==mesh.signature){
    env.notify('Die Datei wurde seit dem Anmalen geändert. Bitte die Bemalung zuerst löschen.',true);
    return null;
  }
  model.signature=mesh.signature;
  return ((model.paint??={})[env.toolOptions.kind]??={});
}
function paintAt(hit,{erase}){
  const model=hit.item.model;
  if(!env.strokeActive){
    env.models.remember();
    env.strokeActive=true;
    env.state.ui.selected_model_id=model.id;
  }
  if(env.toolOptions.kind==='color'&&env.toolCount()<2)return;
  const layer=layerFor(model,hit.item.mesh);
  if(!layer)return;
  const value=erase?0:env.toolOptions.state;
  const mesh=hit.item.mesh,mode=env.toolOptions.paintMode;
  // Flaechen-Werkzeuge wirken einmal pro Klick, nicht bei jeder Mausbewegung des Zugs.
  if(['face','fill','bucket'].includes(mode)){if(env.strokeApplied)return;env.strokeApplied=true}
  const changed=mode==='triangle'?mesh.paintTriangle(layer,hit.triangle,value)
    :mode==='face'?mesh.paintFace(layer,hit.triangle,value,{planeAngle:env.toolOptions.planeAngle,smoothAngle:env.toolOptions.smoothAngle})
    :mode==='fill'?mesh.fill(layer,hit.triangle,value,env.toolOptions.fillAngle)
    :mode==='bucket'?mesh.bucket(layer,hit.triangle,value)
    :mesh.brush(layer,hit.point,env.toolOptions.radius,value,env.toolOptions.front?hit.view:null);
  if(changed){env.viewport.refreshPaint(model.id);if(mode!=='brush'&&mode!=='triangle')env.viewport.showFlatFace(null)}
}
function bindViewport(){
  if(!window.__TAURI__)return;
  try{
    env.viewport=new env.Viewport({
      select(key,mods){if(!env.assignByClick(key))env.selectModel(key,mods)},
      menu:env.modelMenu,
      move(key,position){env.models.moveTo(key,position);env.update()},
      gizmo(key,name,values){if(env.models.gizmo(key,name,values))env.update()},
      rotate(key,rotation){if(env.models.gizmo(key,'rotate',rotation))env.update()},
      face(key,normal){env.models.layOnFace(key,normal);env.update()},
      pick(tool,hit){env.features.pick(tool,hit)},
      paint:paintAt,
      strokeEnd(){env.strokeActive=false;env.strokeApplied=false;env.update()},
      supportPoint(point){env.onSupportPick(point)},
      pathPick(index){env.pathPicked(index,false)},
      pathEdit(index){env.pathPicked(index,true)},
      supportWipe(points){env.onSupportWipe(points)},
      supportPreview(point){return env.supportPreview(point)},
      sectionPoint(point){const index={X:0,Y:1,Z:2}[env.sectionState.orientation[1]];env.sectionState.position=clampSectionPosition(point[index],env.currentBed(),env.sectionState.orientation);env.sectionState.pickPoint=false;env.scheduleRender()},
    });
  }catch(e){
    env.notify(`3D-Ansicht nicht verfügbar: ${e}`,true);
  }
}
/** Aktionen des Arbeitsbereichs. true = erledigt. */
function workbenchAction(action,el){
  if(action==='preview-play'){env.togglePlayback();return true;}
  if(action==='support-mode'){env.setSupportMode(el.dataset.mode);return true;}
  if(action==='support-fold'){env.supportTabs.fold=env.supportTabs.fold==='open'?'closed':'open';env.update();return true;}
  if(action==='support-tab'){if(el.dataset.group in env.supportTabs){env.supportTabs[el.dataset.group]=el.dataset.tab;env.supportMode='none';env.supportMoving=null;env.update()}return true;}
  if(action==='support-style'){env.changeSupportSetting('style',el.dataset.style);return true;}
  if(env.supportAction(action))return true;
  if(action==='rename-plate'){env.renamePlate(el.dataset.id);return true;}
  const d=el.dataset||{};
  const model=env.selectedModel();
  let changed=true;
  switch(action){
    case'undo':changed=env.models.undo();break;
    case'redo':changed=env.models.redo();break;
    case'copies-model':env.copyMany();return true;
    case'duplicate-model':if(env.markedModels().length>1){env.duplicateModels();return true}changed=env.models.duplicate();break;
    case'delete-model':
      if(env.markedModels().length>1){env.removeModels();return true}
      if(model&&!env.meshes.has(model.path)){
        env.models.remember();
        env.state.models=env.state.models.filter(m=>m!==model);
        env.state.ui.selected_model_id=plateModels(env.state).at(-1)?.id||'';
      }else changed=env.models.remove();
      break;
    case'open-gcode':env.openGcodeFile();return true;
    case'arrange-models':changed=env.models.arrangeAll();break;
    case'model-order-up':changed=env.models.moveInOrder(-1);break;
    case'model-order-down':changed=env.models.moveInOrder(1);break;
    case'auto-orient':changed=env.models.autoOrient();break;
    case'center-model':changed=env.models.center();break;
    case'mirror-model':changed=env.models.mirror(Number(d.axis));break;
    case'turn-model':changed=env.models.turn(Number(d.axis),Number(d.degrees));break;
    case'reset-scale':changed=env.models.resetScale();break;
    case'reset-rotation':changed=env.models.resetRotation();break;
    case'add-volume':changed=env.models.addVolume(d.kind);break;
    case'remove-volume':changed=env.models.removeVolume(Number(d.index));break;
    case'restore-volume':{const back=model&&env.models.restoreType(model.id,Number(d.index));if(back)env.loadMesh(back.path);changed=!!back;break}
    case'add-range':changed=env.models.addRange();break;
    case'auto-layers':{
      const mesh=model&&env.meshes.get(model.path);if(!mesh)return true;
      const proc=effectiveProcess(model,visibleProcesses(env.state.processes),env.activeProcess()?.id);
      const limits=layerLimits(proc?.values?env.resolve(env.processProfile(proc),proc).values:env.plateValues());
      const ranges=adaptiveRanges(mesh,placement(model,mesh,env.currentBed()),{...limits,cusp:LEVELS[d.level]});
      changed=env.models.setRanges(ranges);
      if(changed)env.notify(ranges.length?ranges.length===1?'1 Höhenbereich berechnet. Er lässt sich von Hand ändern oder mit Strg+Z zurücknehmen.':`${ranges.length} Höhenbereiche berechnet. Sie lassen sich von Hand ändern oder mit Strg+Z zurücknehmen.`:'Dieses Modell braucht keine abweichende Schichthöhe.');
      break;
    }
    case'remove-range':changed=env.models.removeRange(Number(d.index));break;
    case'remove-extra':changed=env.models.setExtra(d.owner,Number(d.index),d.key,undefined);break;
    case'cut-axis':env.toolOptions.cutAxis=Number(d.axis);env.toolOptions.cutHeight=null;env.render();return true;
    case'cut-model':{
      const {cutHeight,meshHeight}=env.dockContext(env.plateValues());
      if(!(cutHeight>0&&cutHeight<meshHeight)){env.notify('Die Schnitthöhe muss im Modell liegen.',true);return true}
      changed=env.models.cut(cutHeight,d.keep,env.toolOptions.cutAxis,env.toolOptions.cutTilt);
      break;
    }
    case'toggle-triangles':env.state.ui.show_triangles=!env.state.ui.show_triangles;break;
    case'toggle-detail':env.state.ui.detail_shadows=env.state.ui.detail_shadows===false;break;
    case'toggle-process-colors':env.state.ui.process_colors=!env.state.ui.process_colors;env.assignProcessId='';break;
    case'legend-process':env.assignProcessId=env.assignProcessId===d.id?'':d.id;env.render();return true;
    case'adopt-bed':env.adoptBed();return true;
    case'toggle-bed-texture':env.state.ui.show_bed_texture=env.state.ui.show_bed_texture===false;break;
    case'toggle-bed-model':env.state.ui.show_bed_model=env.state.ui.show_bed_model===false;break;
    case'paint-kind':env.toolOptions.kind=d.kind;env.toolOptions.state=1;env.render();return true;
    case'paint-state':{
      const value=Number(d.value);
      if(value===0||env.paintStates(env.toolOptions.kind,env.toolCount()).some(([v])=>v===value))env.toolOptions.state=value;
      env.render();
      return true;
    }
    case'paint-mode':if(['brush','triangle','face','fill','bucket'].includes(d.mode))env.toolOptions.paintMode=d.mode;env.render();return true;
    case'paint-height':{
      const mesh=model&&env.meshes.get(model.path);
      if(!mesh)return true;
      const layer=layerFor(model,mesh);
      if(!layer)return true;
      env.models.remember();
      changed=mesh.heightRange(layer,placement(model,mesh,env.currentBed()).rows,Number(env.toolOptions.heightFrom),Number(env.toolOptions.heightTo),env.toolOptions.state);
      if(!changed)env.notify('Im Höhenbereich ändert sich nichts (von muss kleiner als bis sein, und der Bereich im Modell liegen).');
      break;
    }
    case'paint-gaps':{
      const mesh=model&&env.meshes.get(model.path);
      if(!mesh)return true;
      const layer=layerFor(model,mesh);
      if(!layer)return true;
      env.models.remember();
      changed=mesh.gapFill(layer,Number(env.toolOptions.gapArea),env.toolOptions.state);
      if(!changed)env.notify('Keine umschlossenen Lücken bis zu dieser Fläche gefunden.');
      break;
    }
    case'paint-clear':
      if(!model?.paint)return true;
      env.models.remember();
      delete model.paint[env.toolOptions.kind];
      break;
    case'paint-overhangs':{
      const mesh=model&&env.meshes.get(model.path);
      if(!mesh)return true;
      env.models.remember();
      const layer=layerFor(model,mesh);
      if(!layer)return true;
      changed=mesh.markOverhangs(layer,env.toolOptions.angle,placement(model,mesh,env.currentBed()).rows);
      if(!changed)env.notify('Keine neuen Überhänge bei diesem Winkel gefunden.');
      break;
    }
    case'camera':env.viewport?.setView(d.view);return true;
    case'section-flip':env.sectionState.orientation=(env.sectionState.orientation[0]==='+'?'-':'+')+env.sectionState.orientation[1];env.scheduleRender();return true;
    case'section-pick':if(env.sectionState.enabled){env.sectionState.pickPoint=!env.sectionState.pickPoint;env.scheduleRender()}return true;
    case'cancel-slice':env.cancelAll=true;env.setJobStatus('Wird abgebrochen');env.invoke('cancel_slicing').catch(e=>env.notify(String(e),true));return true;
    default:return false;
  }
  if(changed)env.update();
  return true;
}
/** Eingaben des Arbeitsbereichs. true = erledigt. */
function workbenchChange(el){
  const d=el.dataset;
  if(d.supportSetting){
    const value=el.type==='checkbox'?el.checked:['placement','build','existing','contactPattern','contactLoops','bodyPattern'].includes(d.supportSetting)?el.value:Number(el.value);
    env.changeSupportSetting(d.supportSetting,value);
    return true;
  }
  const index=Number(d.index);
  if(d.modelEnabled){
    const model=env.state.models.find(m=>m.id===d.modelEnabled);
    if(model)model.enabled=el.checked;
  }else if(d.modelTool!==undefined){
    const model=env.selectedModel();
    if(!model)return true;
    env.models.remember();
    if(Number(el.value))model.tool=Number(el.value);else delete model.tool;
  }else if(d.processTool!==undefined){
    const proc=env.activeProcess();
    if(Number(el.value))proc.tool=Number(el.value);else delete proc.tool;
  }else if(d.slotFilament){
    const preset=env.state.ui.prusa_preset;
    const list=Array.from({length:env.toolCount()},(_,i)=>preset.filaments?.[i]||'');
    list[Number(d.slotFilament)]=el.value;
    preset.filaments=list;
    env.syncPrusaPrinter();
  }else if(d.slotMaterial){
    env.state.tool_materials??={};
    if(el.value)env.state.tool_materials[d.slotMaterial]=el.value;else delete env.state.tool_materials[d.slotMaterial];
  }else if(d.transform){
    env.models.transform(d.transform,Number(d.axis),el.value,env.toolOptions.uniform);
  }else if(d.toolOption){
    const key=d.toolOption;
    if(el.type==='checkbox'){
      env.toolOptions[key]=el.checked;
    }else if(el.value!==''&&Number.isFinite(Number(el.value))){
      const limits={radius:[0.2,100],angle:[1,89],fillAngle:[1,90],cutHeight:[0,1e5],cutTilt:[-60,60],planeAngle:[0.1,20],smoothAngle:[1,90],heightFrom:[0,1e5],heightTo:[0,1e5],gapArea:[0.1,1e4]}[key];
      if(!limits)return true;
      env.toolOptions[key]=Math.min(limits[1],Math.max(limits[0],Number(el.value)));
    }
    env.scheduleRender();
    return true;
  }else if(d.volume){
    env.models.editVolume(index,d.volume,Number(d.axis),el.value);
  }else if(d.range){
    env.models.editRange(index,d.range,el.value);
  }else if(d.extraKey){
    env.models.setExtra(d.owner,index,d.extraKey,el.type==='checkbox'?el.checked:env.parseValue(el.value));
  }else if(d.addExtra!==undefined){
    if(!el.value)return true;
    const spec=env.catalogByKey.get(el.value),{values}=env.resolve();
    const raw=values[el.value]??env.baseFlat?.[el.value]??spec.default;
    env.models.setExtra(d.owner,index,el.value,spec.type==='Bool'?[true,'true',1,'1'].includes(raw):display(raw,spec));
  }else{
    return false;
  }
  env.update();
  return true;
}

  return {bindViewport, workbenchAction, workbenchChange};
}
