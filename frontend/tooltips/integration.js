import {parameters} from './parameters.js';
import {attachTooltips} from './tooltip.js';
// All values are read-only snapshots, provided by the host for the selected tool.
export function mountSimpliyTooltips(root,{getProcessContext,getSupportContext,getLanguage,getTheme,settingState,delay=500}={}){
 return attachTooltips(root,{getLanguage,getTheme,delay,getContext({id}){
  const pc=getProcessContext?.()||{},sc=getSupportContext?.()||{};const values={};
  for(const p of parameters){if(p.scope!=='engine')continue;const k=p.id;let v=pc.effective?.[k];if(v===undefined&&settingState&&pc.byKey){try{v=settingState(k,pc)?.raw}catch{}}if(v===undefined)v=pc.values?.[k]??pc.base?.[k];if(v!==undefined)values[k]=v;}
  Object.assign(values,sc.settings||sc.values||{});if(pc.toolNumber!==undefined)values['ui:tool']=pc.toolNumber;
  return {values,reference:{...pc.base,...pc.reference,...sc.reference},ranges:{...pc.ranges,...sc.ranges},resolved:{...pc.resolved,...sc.resolved},percentBases:{...pc.percentBases,...sc.percentBases},optionLabel:pc.optionLabel};
 }});
}
