import {parameters} from './parameters.js';
import {diagram,hasGraphic} from './graphics.js';
import {OPTION_LABELS} from '../core/option-labels.js';
const byId=new Map(parameters.map(p=>[p.id,p]));
// Deutsche Anzeige englischer Engine-Einheiten.
const UNITS_DE={layers:'Schichten','approximate seconds':'s (ca.)','money/kg':'Währung/kg'};
const SINGULAR_DE={Schichten:'Schicht'};
// Bezeichnungen wie im Stützenpanel.
const SUPPORT_LABELS={style:{auto:'Gemischt',pillar:'Pfeiler',mini:'Mini',tree:'Baum',fan:'Fächer',gusset:'Knotenblech'},build:{snug:'Nahtlos',process:'Wie Prozess'},
 existing:{replace:'Ersetzen',add:'Behalten, ergänzen'},contactPattern:{process:'Wie Prozess',rectilinear:'Linien',grid:'Gitter (nur eigene Körper)'},bodyPattern:{rectilinear:'Linien'},
 optimizeGoal:{off:'Aus'},tipMode:{strong:'Stabil',gentle:'Schonend (kleine Kontakte)'},contactLoops:{process:'Wie Prozess',on:'An',off:'Aus'}};
export const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const finite=Number.isFinite;
export function parseValue(raw,p){
 if(raw===undefined||raw===null)return raw;
 if(p.type==='b')return raw===true||raw===1||raw==='1'||raw==='true';
 if(p.type==='s'||p.type==='e')return String(raw);
 if(p.type==='a'||Array.isArray(raw)){if(Array.isArray(raw))return raw;try{return JSON.parse(raw)}catch{return String(raw)}}
 if(raw==='')return undefined;
 let v=typeof raw==='object'?raw.value:raw, percent=p.type==='p'||raw?.is_percent===true||String(v).endsWith('%');
 const n=Number(String(v).trim().replace('%','').replace(',','.'));if(!finite(n))return undefined;
 return percent?{value:n,is_percent:true}:n;
}
const autoZero=new Set(['extrusion_width','first_layer_extrusion_width','perimeter_extrusion_width','external_perimeter_extrusion_width','infill_extrusion_width','solid_infill_extrusion_width','top_infill_extrusion_width','support_material_extrusion_width','deretract_speed','max_volumetric_speed','filament_max_volumetric_speed','contactLayers','contactDensity','contactSpeed','bodySpeed','lineWidth','xyGap']);
const enums={auto:'Automatisch',none:'Keine',everywhere:'Überall',buildplate:'Nur Druckbett',rectilinear:'Geradlinig',grid:'Gitter',triangles:'Dreiecke',honeycomb:'Waben',gyroid:'Gyroid',concentric:'Konzentrisch',organic:'Organisch',pillar:'Pfeiler',mini:'Mini',tree:'Baum',fan:'Fächer',gusset:'Knotenblech',process:'Wie Prozess',on:'Ein',off:'Aus',replace:'Ersetzen',add:'Ergänzen',snug:'Eng anliegend',classic:'Klassisch',arachne:'Arachne',aligned:'Ausgerichtet',random:'Zufällig',nearest:'Nächste',rear:'Hinten',disabled:'Deaktiviert',enabled:'Aktiviert',balanced:'Intelligente Automatik',stability:'Maximale Stabilität',material:'Material sparen',time:'Druckzeit optimieren',removal:'Einfache Entfernbarkeit',enforcers_only:'Nur erzwungene Stellen',automatic_calibration:'Automatische Kalibrierung',time_estimate_only:'Nur Zeitabschätzung',emit_to_gcode:'In G-Code ausgeben',ignore:'Ignorieren'};
const enEnums={buildplate:'Build plate only',rectilinear:'Rectilinear',snug:'Snug',process:'Use process',time_estimate_only:'Time estimate only',emit_to_gcode:'Emit to G-code'};
const numeric=v=>finite(v)?v:v&&typeof v==='object'&&!Array.isArray(v)&&finite(v.value)?v.value:undefined;
export function model(id,ctx={},lang='de'){
 const p=byId.get(id);if(!p)return null;const de=lang!=='en',t=(a,b)=>de?a:b,f=x=>finite(x)?new Intl.NumberFormat(de?'de-DE':'en-US',{maximumFractionDigits:4}).format(x):'—';
 const v=parseValue(ctx.values?.[id],p), ref=parseValue(ctx.reference?.[id],p), n=numeric(v), rn=numeric(ref), percent=v?.is_percent===true;
 const base=ctx.percentBases?.[id], resolved=ctx.resolved?.[id];
 const automatic=(n===0&&autoZero.has(id))||(n===-1&&['contactZ','contactAngle','support_material_bottom_interface_layers'].includes(id))||(p.scope==='support'&&v==='process')||(n===0&&id.startsWith('first_layer_')&&id.endsWith('_speed'))||(n===0&&id.endsWith('_acceleration')&&!id.startsWith('machine_'));
 const absolute=finite(resolved)?resolved:percent?(finite(base)?n*base/100:undefined):automatic?undefined:n;
 const rawUnit=p.unit.includes('/')&&p.unit.endsWith('%')?p.unit.split(' / ')[0]:p.unit, unit=de?UNITS_DE[rawUnit]??rawUnit:rawUnit;
 const show=x=>{if(x===undefined||x===null)return t('Nicht verfügbar','Not available');if(typeof x==='boolean')return x?t('Ein','On'):t('Aus','Off');if(Array.isArray(x))return x.length?x.map(y=>Array.isArray(y)?`(${y.map(f).join('; ')})`:finite(y)?f(y):String(y)).join(' / ')+(unit?' '+unit:''):t('Leer','Empty');if(x?.is_percent)return f(x.value)+' %';if(finite(x))return f(x)+(unit?' '+(x===1&&SINGULAR_DE[unit]?SINGULAR_DE[unit]:x===1&&unit==='layers'?'layer':unit):'');if(p.type==='e')return (de?SUPPORT_LABELS[id]?.[x]??ctx.optionLabel?.(id,x)??OPTION_LABELS[id]?.[x]??enums[x]:enEnums[x])??String(x).replaceAll('_',' ');if(p.type==='s'&&(id.includes('gcode')||id.includes('script')||String(x).length>65))return String(x).length?t(`${String(x).split('\n').length} Zeile(n)`,`${String(x).split('\n').length} line(s)`):t('Leer','Empty');return String(x)||t('Leer','Empty');};
 const current=show(v)+(automatic?' · '+t('Automatik / Vererbung','Auto / inheritance'):'');
 let notes=[];const get=k=>{const q=byId.get(k);if(!q)return undefined;const x=parseValue(ctx.values?.[k],q);return finite(ctx.resolved?.[k])?ctx.resolved[k]:finite(x)?x:undefined;};const nozzle=get('nozzle_diameter'),h=get('layer_height'),w=get('extrusion_width');
 if(automatic&&finite(resolved))notes.push(t(`Wirksamer Wert: ${f(resolved)} ${unit}`,`Effective value: ${f(resolved)} ${unit}`));
 if(percent&&finite(absolute))notes.push(t(`Absoluter Wert: ${f(absolute)} ${unit.replace('%','').trim()}`,`Absolute value: ${f(absolute)} ${unit.replace('%','').trim()}`));
 if(id==='nozzle_diameter'&&n>0){if(h>0)notes.push(t(`Aktuelle Schichthöhe: ${f(h)} mm (${f(h/n*100)} % der Düse).`,`Current layer height: ${f(h)} mm (${f(h/n*100)}% of nozzle).`));const min=get('min_layer_height'),max=get('max_layer_height');if(min>0&&max>=min)notes.push(t(`Hinterlegte Schichtgrenzen: ${f(min)}–${f(max)} mm.`,`Configured layer limits: ${f(min)}–${f(max)} mm.`));}
 if(['layer_height','first_layer_height'].includes(id)&&absolute>0&&nozzle>0)notes.push(t(`Verhältnis zur ${f(nozzle)}-mm-Düse: ${f(absolute/nozzle*100)} %.`,`Ratio to ${f(nozzle)} mm nozzle: ${f(absolute/nozzle*100)}%.`));
 if(id.includes('extrusion_width')&&absolute>0&&nozzle>0)notes.push(t(`Sollbreite entspricht ${f(absolute/nozzle*100)} % der Düsenöffnung.`,`Target width equals ${f(absolute/nozzle*100)}% of nozzle diameter.`));
 if(id==='filament_diameter'&&n>0)notes.push(t(`Filamentquerschnitt: ${f(Math.PI*n*n/4)} mm².`,`Filament cross-section: ${f(Math.PI*n*n/4)} mm².`));
 if(id==='extrusion_multiplier'&&finite(n))notes.push(t(`Materialmenge gegenüber Faktor 1: ${f(n*100)} %.`,`Material amount relative to factor 1: ${f(n*100)}%.`));
 if(['top_solid_layers','bottom_solid_layers','infill_every_layers'].includes(id)&&n>=0&&h>0)notes.push(t(`Nominale Höhe bei gleichmäßigen Schichten: ${f(n*h)} mm.`,`Nominal height with uniform layers: ${f(n*h)} mm.`));
 if(id==='perimeters'&&n>=0&&w>0)notes.push(t(`Summe der Sollbahnbreiten: ${f(n*w)} mm (keine exakte Wandstärke).`,`Sum of target line widths: ${f(n*w)} mm (not exact wall thickness).`));
 if(id==='retract_before_wipe'&&finite(n)&&finite(get('retract_length')))notes.push(t(`Rückzug vor dem Wischen: ${f(n*get('retract_length')/100)} mm.`,`Retraction before wiping: ${f(n*get('retract_length')/100)} mm.`));
 if(id==='deretract_speed'&&n===0&&finite(get('retract_speed')))notes.push(t(`Geerbtes Einzugstempo: ${f(get('retract_speed'))} mm/s.`,`Inherited retract speed: ${f(get('retract_speed'))} mm/s.`));
 if(id==='retract_restart_extra'&&finite(n)&&finite(get('retract_length')))notes.push(t(`Rechnerischer Wiedervorschub: ${f(get('retract_length')+n)} mm.`,`Calculated restart feed: ${f(get('retract_length')+n)} mm.`));
 if(id==='retract_lift'&&h>0&&finite(n))notes.push(t(`Z-Anhebung entspricht ${f(n/h)} Schichthöhen.`,`Z lift equals ${f(n/h)} layer heights.`));
 if(['max_volumetric_speed','filament_max_volumetric_speed'].includes(id)&&n>0&&w>=h&&h>0){const area=h*(w-h)+Math.PI*h*h/4;notes.push(t(`Rechnerisches Tempo bei ${f(w)} × ${f(h)} mm: ${f(n/area)} mm/s (vereinfachter Querschnitt).`,`Calculated speed at ${f(w)} × ${f(h)} mm: ${f(n/area)} mm/s (simplified cross-section).`));}
 if(['overhangAngle','printableExtra','printableAuto'].includes(id)&&finite(get('overhangAngle'))&&finite(get('printableExtra'))){let bonus=ctx.values?.printableBonus;if(finite(bonus))notes.push(t(`Wirksame Winkelschwelle: ${f(get('overhangAngle')-get('printableExtra')-bonus)}° (vor weiteren Regeln).`,`Effective angle threshold: ${f(get('overhangAngle')-get('printableExtra')-bonus)}° (before other rules).`));}
 if(p.scope==='support'&&ctx.values?.useProcess===true&&['overhangAngle','branchAngle','tipWidth','bodyWidth'].includes(id))notes.push(t('Prozessübernahme aktiv: Der Prozess kann diesen Wert vorgeben.','Process inheritance active: the process may supply this value.'));
 const range=ctx.ranges?.[id], validRange=Array.isArray(range)&&range.length===2&&range.every(finite)&&range[0]<=range[1];
 const context=validRange?t(`Profilbereich: ${show(range[0])} – ${show(range[1])}`,`Profile range: ${show(range[0])} – ${show(range[1])}`):ref!==undefined&&ref!==null?t(`Profilreferenz: ${show(ref)}`,`Profile reference: ${show(ref)}`):'';
 if(validRange&&finite(absolute)&&(absolute<range[0]||absolute>range[1]))notes.push(t('Außerhalb des hinterlegten Profilbereichs.','Outside the configured profile range.'));
 if(!automatic&&!percent&&finite(n)&&((p.min!==null&&n<p.min)||(p.max!==null&&n>p.max)))notes.push(t('Außerhalb der hinterlegten Parametergrenzen.','Outside the recorded parameter bounds.'));
 return {p,t,title:de?p.de:p.en,description:de?p.descDe:p.descEn,current,value:v,numeric:n,absolute,automatic,referenceNumeric:rn,context,notes,escape,show};
}
export function renderTooltip(m){const graphic=diagram(m);return `<header><span class="ss-i" aria-hidden="true">i</span><strong>${escape(m.title)}</strong></header><p>${escape(m.description)}</p>${graphic}<div class="ss-current">${escape(m.t('Aktuell eingestellt','Current setting'))}: <b>${escape(m.current)}</b></div>${m.notes.map(x=>`<div class="ss-note">${escape(x)}</div>`).join('')}${m.context?`<div class="ss-reference">${escape(m.context)}</div>`:''}${graphic?`<small>${escape(m.t('Schematische Darstellung · nicht maßstabsgetreu','Schematic illustration · not to scale'))}</small>`:''}`;}
let instance=0;
export function attachTooltips(root,{getContext=()=>({}),getLanguage=()=> 'de',getTheme,delay=500}={}){
 const doc=root.ownerDocument||root,win=doc.defaultView,tip=doc.createElement('aside');tip.className='ss-tooltip';tip.id='ss-tooltip-'+(++instance);tip.setAttribute('role','tooltip');tip.hidden=true;doc.body.append(tip);let target=null,key=null,timer,oldTitle=null,titleNode=null,oldAria=null;
 function find(node){if(!node?.closest)return null;let el=node.closest('[data-tooltip],[data-setting],[data-support-setting],[data-support-style],[data-row]');if(!el){const row=node.closest('.s-row,tr,label.setting,.d-row,label.support-check');el=row?.querySelector('[data-setting],[data-support-setting],[data-tooltip]');}if(!el)return null;let id=el.dataset.tooltip||el.dataset.setting||el.dataset.supportSetting||(el.hasAttribute('data-support-style')?'style':el.dataset.row);return byId.has(id)?{el:el.closest('.s-row,label.setting,tr,.d-row,label.support-check')||el,id}:null;}
 function locate(){if(!target||tip.hidden)return;if(!target.isConnected){close();return;}const r=target.getBoundingClientRect(),b=tip.getBoundingClientRect();const right=r.right+10,left=r.left-b.width-10;tip.style.left=Math.max(8,Math.min(right+b.width<=win.innerWidth-8?right:left>=8?left:r.left,win.innerWidth-b.width-8))+'px';tip.style.top=Math.max(8,Math.min(r.top,win.innerHeight-b.height-8))+'px';}
 function refresh(){if(!target||!target.isConnected){close();return;}const ctx=getContext({id:key,element:target})||{};
 // Stilkarte: Bild und Wert der überfahrenen Karte zeigen, nicht nur den gewählten Stil.
 const lang=getLanguage(),hovered=target.dataset?.supportStyle;
 let m=model(key,ctx,lang);
 if(m&&hovered&&hovered!==ctx.values?.style){const shown=model(key,{...ctx,values:{...ctx.values,style:hovered}},lang);m={...shown,current:m.current,picture:shown.current,notes:[m.t(`Bild: ${shown.current}`,`Picture: ${shown.current}`),...m.notes]};}if(!m)return;tip.innerHTML=renderTooltip(m);if(getTheme)tip.dataset.theme=getTheme();tip.hidden=false;locate();}
 function close(){clearTimeout(timer);if(target){if(oldAria===null)target.removeAttribute('aria-describedby');else target.setAttribute('aria-describedby',oldAria);}if(titleNode&&oldTitle!==null)titleNode.setAttribute('title',oldTitle);target=null;key=null;titleNode=null;oldTitle=null;tip.hidden=true;}
 function open(e){const f=find(e.target);if(!f||(f.el===target&&f.id===key))return;close();target=f.el;key=f.id;oldAria=target.getAttribute('aria-describedby');target.setAttribute('aria-describedby',[oldAria,tip.id].filter(Boolean).join(' '));titleNode=e.target.closest?.('[title]')||target.closest('[title]');if(titleNode){oldTitle=titleNode.getAttribute('title');titleNode.removeAttribute('title');}timer=setTimeout(refresh,e.type==='focusin'?0:delay);}
 function out(e){if(!target)return;const next=find(e.relatedTarget);if(!next||next.el!==target||next.id!==key)close();}
 const update=()=>{if(!tip.hidden)refresh();},keydown=e=>{if(e.key==='Escape')close();};
 const events=[['pointerover',open],['pointerout',out],['focusin',open],['focusout',out],['input',update],['change',update]];events.forEach(([n,f])=>root.addEventListener(n,f));doc.addEventListener('keydown',keydown);win.addEventListener('resize',locate);win.addEventListener('scroll',locate,true);
 return {refresh:update,close,destroy(){close();tip.remove();events.forEach(([n,f])=>root.removeEventListener(n,f));doc.removeEventListener('keydown',keydown);win.removeEventListener('resize',locate);win.removeEventListener('scroll',locate,true);}};
}
