// Original procedural technical illustrations. No externally sourced images.
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const line=(x,y,X,Y,w=2,c='#efa04c')=>`<path d="M${x} ${y}L${X} ${Y}" stroke="${c}" stroke-width="${w}" stroke-linecap="round" fill="none"/>`;
const rect=(x,y,w,h,c='url(#orange)',r=2)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`;
const path=(d,c='url(#orange)',s='#a65a25')=>`<path d="${d}" fill="${c}" stroke="${s}" stroke-width="1"/>`;
const arrow=(x,y,X,Y,both=false)=>{let a=Math.atan2(Y-y,X-x);let head=(x,y,a)=>path(`M${x} ${y}l${-7*Math.cos(a-.45)} ${-7*Math.sin(a-.45)}L${x-7*Math.cos(a+.45)} ${y-7*Math.sin(a+.45)}Z`,'#f8c28c','#f8c28c');return line(x,y,X,Y,1.5,'#f8c28c')+head(X,Y,a)+(both?head(x,y,a+Math.PI):'');};
const road=(x,y,X,Y,w=5)=>line(x,y,X,Y,w+1,'#9b4b1f')+line(x,y,X,Y,w,'#ed923c');
const plate=()=>path('M12 102L118 102L143 83L37 83Z','#55565a','#77797c');
const nozzle=(x,y,r=5)=>`<g transform="translate(${x} ${y})">${path(`M-23 -45H23V-29L${r} -5H${-r}L-23 -29Z`,'url(#metal)','#b9ac9c')}${rect(-r,-5,r*2,5,'#b99064',0)}<ellipse cy="0" rx="${r}" ry="2" fill="#35261d"/></g>`;
const block=(x=24,y=88,w=90,h=52,n=7,c='#d17732')=>{let s=path(`M${x} ${y-h}l20 -15h${w}l-20 15Z`,'#f7ad62')+path(`M${x+w} ${y-h}l20 -15v${h}l-20 15Z`,'#a34f22')+rect(x,y-h,w,h,c,0);for(let i=1;i<n;i++)s+=line(x,y-i*h/n,x+w,y-i*h/n,1.2,'#8e491f')+line(x+w,y-i*h/n,x+w+20,y-i*h/n-15,1,'#793e20');return s;};
const grid=(x,y,w,h,n=5,ang=0)=>{let s='';for(let i=0;i<n;i++)s+=road(x,y+i*h/Math.max(1,n-1),x+w,y+i*h/Math.max(1,n-1),3);return `<g transform="rotate(${ang} ${x+w/2} ${y+h/2})">${s}</g>`;};
const frame=(x=20,y=18,w=115,h=76)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="none" stroke="#c57537" stroke-width="5"/>`;
const fan=(x=78,y=48,n=5)=>`<g transform="translate(${x} ${y})"><circle r="24" fill="#3b3b40" stroke="#a4a3a0"/>${Array.from({length:5},(_,i)=>`<path transform="rotate(${i*72})" d="M0 0Q-16 -23 2 -19Q13 -15 5 -4Z" fill="#b4b4b6"/>`).join('')}<circle r="5" fill="#e6a568"/></g>`+Array.from({length:n},(_,i)=>arrow(38+i*15,77,38+i*15,98)).join('');
const support=(kind='pillar',width=12,gap=5,count=3)=>{let s=plate()+block(18,34,105,14,2);const top=34+gap;
 // Fächer: ein Stamm, mehrere Spitzen unter einer kleinen Fläche.
 if(kind==='fan'){s+=line(78,92,78,66,width,'#b96b33');for(let i=0;i<5;i++)s+=line(78,67,38+i*20,top,width*.45,'#efaa65');return s;}
 // Knotenblech: schräge Strebe von der Bauteilwand zum Überhang.
 if(kind==='gusset'){s+=rect(18,34,16,58,'#8f8f94',0);for(let i=0;i<3;i++)s+=line(34,88-i*14,64+i*24,top,width*.55,'#efaa65');return s;}
 // Gemischt: Pfeiler, Baum und Mini nebeneinander.
 if(kind==='auto'){s+=rect(29,top,14,88-top,'#d58a4c')+line(80,92,80,64,width,'#b96b33')+line(80,65,67,top,width*.6,'#efaa65')+line(80,65,93,top,width*.6,'#efaa65')+rect(112,top,6,18,'#e0a066')+rect(112,top+22,6,18,'#e0a066');return s;}
 for(let i=0;i<count;i++){let x=35+i*87/Math.max(1,count-1);if(kind==='tree'){s+=line(x,86,x,62,width,'#b96b33')+line(x,63,x-13,top,width*.65,'#efaa65')+line(x,63,x+13,top,width*.65,'#efaa65');}
 else if(kind==='mini'){s+=rect(x-3,top,6,88-top,'#e0a066',1)+(i<count-1?rect(x+43.5/Math.max(1,count-1)-3,top,6,88-top,'#e0a066',1):'');}
 else s+=rect(x-width/2,top,width,Math.max(1,88-top),'#d58a4c');}return s;};
// Einzelner eigener Ast unter dem Bauteil; `hi` hebt ein Maß hervor (Galerieprüfung 2026-12-08: vorher gerade Pfeiler).
const ownBranch=(hi,z)=>{const k=v=>hi===v?z:1;const cw=clamp(11*k('contact'),5,24),nw=clamp(3*k('neck'),1.2,7),bw=5,th=clamp(16*k('tipheight'),6,30),bh=clamp(12*k('baseheight'),4,24),fw=clamp(26*k('base'),12,46);
 const top=40,ty=top+3+th,ft=88-bh;let s=plate()+block(18,34,105,14,2)+rect(78-cw,top,2*cw,3,hi==='contact'?'#ffcf8f':'#f4b77a',1)
 +path(`M${78-nw} ${top+3}L${78+nw} ${top+3}L${78+bw} ${ty}L${78+bw} ${ft}L${78+fw/2} 88L${78-fw/2} 88L${78-bw} ${ft}L${78-bw} ${ty}Z`,'#d58a4c','#a65a25');
 if(hi==='contact')s+=arrow(78-cw,51,78+cw,51,true);if(hi==='neck')s+=arrow(78-nw-7,45,78+nw+7,45,true);if(hi==='tipheight')s+=arrow(104,top+3,104,ty,true);
 if(hi==='base')s+=arrow(78-fw/2,96,78+fw/2,96,true);if(hi==='baseheight')s+=arrow(78+fw/2+6,ft,78+fw/2+6,88,true);return s;};
const chart=(slope=1,reverse=false)=>line(19,91,139,91,1,'#999')+line(19,91,19,14,1,'#999')+path(reverse?`M20 22L${45+slope*60} 88H136`:`M20 89L${45+slope*60} 23H136`,'none','#edaa65');
const groups={
 nozzle:'nozzle',filament:'filament',flow:'flow',bridgeFlow:'flow',width:'width',widthInfill:'width',widthWall:'width',widthTop:'width',widthSupport:'width',firstLayer:'first',layerHeight:'layers',layers:'layers',variableLayers:'variable',topLayers:'top',bottomLayers:'bottom',shell:'walls',perimeters:'walls',thinWall:'walls',branchWall:'walls',wallOrder:'walls',gapFill:'gap',density:'density',pattern:'pattern',spacing:'spacing',angle:'angle',direction:'angle',bridgeAngle:'angle',overlap:'overlap',anchor:'anchor',combine:'combine',retract:'retract',restart:'restart',feedSpeed:'feed',filamentPath:'feed',layerRetract:'retract',wipe:'wipe',wipeRatio:'wipe',lift:'lift',ramp:'ramp',threshold:'threshold',travel:'travel',travelCross:'travel',travelSpeed:'travel',speed:'speed',wallSpeed:'wallspeed',infillSpeed:'infillspeed',topSpeed:'topspeed',firstLayerSpeed:'firstspeed',bridgeSpeed:'bridgespeed',supportSpeed:'supportspeed',crossSpeed:'infillspeed',axisSpeed:'axis',overhangSpeed:'overhangspeed',acceleration:'accel',corner:'corner',flowSlope:'accel',volume:'volume',pressure:'pressure',temperature:'temp',bedTemp:'bedtemp',chamber:'chamber',fan:'fan',fanBridge:'fanbridge',fanSupport:'fantips',supportMini:'mini',overhangFan:'overhangfan',fanLayers:'fanlayers',coolingTime:'time',supportStyle:'support',nativeStyle:'support',supportPlacement:'placement',supportHeight:'supportheight',supportSpacing:'supportspacing',supportXY:'supportxy',supportZ:'supportz',supportBottom:'supportbottom',supportBase:'base',supportBaseHeight:'baseheight',branch:'branch',treeAngle:'treeangle',tip:'tip',tipHeight:'tipheight',contactHead:'contacthead',interface:'interface',taper:'taper',overhang:'overhang',bridge:'bridge',edge:'edge',minima:'minima',gusset:'gusset',fanArea:'fanarea',area:'area',bore:'bore',chamfer:'chamfer',brim:'brim',brimGap:'brimgap',skirt:'skirt',raft:'raft',draftShield:'shield',tower:'tower',towerCone:'towercone',purge:'purge',interlock:'interlock',materialBoundary:'boundary',seam:'seam',seamGap:'seamgap',scarf:'scarf',fuzzy:'fuzzy',ironing:'ironing',vase:'vase',scaleXY:'scalexy',scaleZ:'scalez',xyComp:'xycomp',elephant:'elephant',zOffset:'lift',offset:'offset',bedShape:'bedshape',buildVolume:'buildvolume',clearance:'clearance',resolution:'resolution',arc:'arc',sliceMode:'slice',swatch:'swatch'};
export const hasGraphic=p=>!!groups[p.kind];
let serial=0;
export function diagram(m){
 const g=groups[m.p.kind];if(!g||m.value===undefined||m.value===null)return '';
 const {p,t}=m, n=m.absolute??m.numeric, valid=Number.isFinite(n), a=valid?Math.abs(n):0, bool=p.type==='b', val=m.value, ref=m.referenceNumeric;
 const ratio=valid?clamp(a/(Number.isFinite(ref)&&ref!==0?Math.abs(ref):Math.max(1,Math.abs(a))),0,4):1;
 const auto=m.automatic && m.absolute===undefined;
 const mag=auto?1:ratio, norm=clamp(mag,0,3), width=clamp(7+5*norm,3,23), count=clamp(Math.round(a),1,12), pct=clamp(a/100,0,1);
 function art(mode){let z=mode==='current'?norm:mode==='low'?.4:1.9;let w=clamp(5+z*6,3,22), nn=mode==='current'?count:mode==='low'?3:9;let b='';
 switch(g){
 case 'nozzle': {let r=mode==='current'?clamp(a*14,2,18):mode==='low'?3:12;return nozzle(77,65,r)+arrow(77-r,78,77+r,78,true)+road(30,93,125,93,r*1.6);}
 case 'filament':return `<circle cx="78" cy="50" r="${clamp((mode==='current'?a:mode==='low'?1.1:2.4)*14,6,36)}" fill="url(#orange)"/>`+arrow(49,50,107,50,true);
 case 'flow':case 'width':case 'spacing':return frame()+grid(30,26,95,58,g==='spacing'?Math.max(2,Math.round(9/(z+.5))):5).replaceAll('stroke-width="4"',`stroke-width="${w+1}"`).replaceAll('stroke-width="3"',`stroke-width="${w}"`)+arrow(140,32,140,32+w,true);
 case 'layers':{// Schichthöhe: geringere Höhe = mehr, dünnere Schichten (nicht weniger). Vergleichsbilder mit z = 0,4 / 1,9 × Wert.
   const height=p.id.includes('height'), h=a>0?(mode==='current'?a:a*z):0;
   return block(21,92,95,63,height?(h>0?clamp(Math.round(10*Math.sqrt(.2/h)),2,26):(mode==='low'?9:mode==='high'?3:nn)):nn);}
 case 'variable':return block(21,92,95,63,4)+Array.from({length:6},(_,i)=>line(21,39+i*4,116,39+i*4,1,'#8e491f')).join('');
 case 'first':case 'firstspeed':return plate()+road(38,85,119,85,w)+nozzle(80,82)+arrow(35,64,123,64);
 case 'top':case 'bottom':return block(21,91,95,63,9,'#66696e')+Array.from({length:Math.min(nn,8)},(_,i)=>road(23,g==='top'?29+i*7:88-i*7,115,g==='top'?29+i*7:88-i*7,5)).join('');
 case 'walls':case 'wallspeed':if(p.kind==='branchWall'){for(let i=0;i<Math.min(nn,5);i++)b+=`<circle cx="78" cy="55" r="${34-i*7}" fill="none" stroke="#efa04c" stroke-width="5"/>`;return b;}for(let i=0;i<Math.min(nn,5);i++)b+=frame(17+i*7,16+i*7,122-i*14,80-i*14);return b+(g==='wallspeed'?arrow(35,16,115,16):'');
 case 'gap':return rect(15,18,53,78,'#a66836')+rect(88,18,53,78,'#a66836')+road(78,20,78,95,w);
 case 'density':case 'pattern':case 'infillspeed':case 'topspeed':{let selected=String(val);let k=g==='density'?Math.max(0,Math.round((mode==='current'?(auto?.4:pct):clamp(pct>0?pct*z:(mode==='low'?.15:.7),0,1))*14)):6;// Vergleich relativ zum Wert (vorher fest 15/70 %: „Größer“ war bei 90 % dünner)
let s=frame();if(selected.includes('honeycomb')){for(let y=28;y<90;y+=22)for(let x=32;x<130;x+=25)s+=`<path d="M${x} ${y}l7 -10h12l7 10 -7 10h-12Z" fill="none" stroke="#ef9d4c" stroke-width="2"/>`;}else if(selected.includes('gyroid')){for(let i=0;i<4;i++)s+=path(`M25 ${30+i*15}q25 -15 50 0t55 0`,'none','#efa04c');}else if(selected.includes('concentric')){for(let i=1;i<5;i++)s+=frame(20+i*9,18+i*7,115-i*18,76-i*14);}else if(k){s+=grid(30,28,95,55,k);if(selected.includes('grid')||selected.includes('cubic')||selected.includes('triangle'))s+=grid(30,28,95,55,k,90);}return s+(g.endsWith('speed')?arrow(40,49,115,49):'');}
 case 'angle':return frame()+`<g transform="rotate(${mode==='current'&&valid?clamp(n,-360,360):mode==='low'?0:45} 78 55)">${road(35,55,121,55,7)}${arrow(78,55,122,55)}</g>`+line(78,55,140,55,1,'#888');
 case 'overlap':case 'anchor':return rect(18,17,17,80,'#b15a26')+grid(35-clamp(z*7,0,15),26,100,60,6)+arrow(35-clamp(z*7,0,15),13,35,13,true);
 case 'combine':return block(20,93,96,60,10,'#777')+Array.from({length:Math.min(nn,6)},(_,i)=>road(24,38+i*7,114,38+i*7,5)).join('');
 case 'retract':case 'restart':case 'feed':case 'wipe':return nozzle(78,95)+rect(72,10,12,43,'url(#orange)',6)+arrow(109,g==='restart'||(g==='feed'&&!p.id.includes('unloading'))?18:61,109,g==='restart'||(g==='feed'&&!p.id.includes('unloading'))?18+clamp(15+z*14,10,44):61-clamp(15+z*14,10,44))+(g==='wipe'?road(20,100,120,100,6)+arrow(110,83,27,83):'');
 case 'lift':case 'ramp':return plate()+nozzle(60,82-clamp(z*13,0,33))+arrow(115,82,115,82-clamp(z*13,0,33),true)+(g==='ramp'?path('M24 86L74 43L131 43','none','#f8bc79'):'');
 case 'threshold':return rect(40,13,72,82,'#68666a')+rect(40,50,72,45,'#d58a4c',0)+line(28,50,127,50,2,'#fbd0a0')+arrow(22,96,22,12);
 case 'travel':return rect(13,69,39,24)+rect(102,69,39,24)+nozzle(29,63)+arrow(43,60,121,60)+line(53,92,102,92,1,'#777');
 case 'speed':case 'axis':return nozzle(58,74)+road(15,91,136,91,6)+arrow(19,79,19+clamp(38+z*27,40,115),79);
 case 'accel':case 'pressure':return chart(clamp(1.3-z*.4,.1,1.3));
 case 'corner':return road(30,90,30,30,7)+road(30,30,125,30,7)+arrow(30,82,30,40)+arrow(42,30,116,30);
 case 'volume':return nozzle(75,64)+road(75,69,75,92,w)+road(26,94,130,94,w)+arrow(20,76,132,76);
 case 'temp':case 'bedtemp':case 'chamber':{let h=clamp(12+z*20,8,66);return (g==='temp'?nozzle(54,85):g==='bedtemp'?plate()+rect(24,83,100,7,'#ed8c3d'):frame(18,12,115,85))+rect(118,17,12,70,'#6a6662',6)+rect(121,87-h,6,h,'#f2994a',3)+`<circle cx="124" cy="89" r="11" fill="#ed8a38"/>`;}
 case 'fan':case 'fanbridge':case 'fansupport':case 'overhangfan':case 'fanlayers':return fan(78,43,mode==='current'&&bool&&!val?0:clamp(Math.round(z*3),0,6))+(g==='fanbridge'?road(20,107,137,107,4):'');
 case 'time':return `<circle cx="78" cy="56" r="39" fill="#414145" stroke="#dfa36c" stroke-width="2"/>`+line(78,56,78+Math.sin(z*1.8)*28,56-Math.cos(z*1.8)*28,3)+line(78,56,78,30,2,'#ddd');
 case 'support':case 'placement':case 'supportspacing':case 'supportheight':case 'supportxy':case 'supportz':case 'supportbottom':case 'supportspeed':case 'base':case 'baseheight':case 'branch':case 'treeangle':case 'tip':case 'tipheight':case 'contacthead':case 'interface':case 'taper':{let named=String(val);let st=g==='support'&&['fan','gusset','mini','auto','tree'].includes(named)?named:g==='branch'||g==='treeangle'||g==='tip'||named==='organic'?'tree':'pillar';let gap=g==='supportz'?clamp(z*9,0,28):5;let c=g==='supportspacing'?(/rate|density/.test(p.id)?clamp(Math.round(1+z*2.6),1,6):clamp(Math.round(5/(z+.4)),1,6)):3;// Dichte: mehr = mehr Äste; Abstand: mehr = weniger
{const one={contacthead:'contact',tip:'neck',tipheight:'tipheight',base:'base',baseheight:'baseheight'}[g];if(one&&(p.scope==='support'||p.id.startsWith('support_tree_')))return ownBranch(one,z);
 if(g==='supportxy'){const d=clamp(4+z*6,3,18);return plate()+block(18,34,105,14,2)+rect(112,48,16,40,'#8f8f94',0)+rect(112-d-10,40,10,48,'#d58a4c')+arrow(112-d,62,112,62,true);}}
 let s=support(st,g==='branch'||g==='tip'?w:11,gap,c);if(g==='base'||g==='baseheight')s+=rect(22,88,28+z*25,g==='baseheight'?3+z*5:7,'#f4af64');if(g==='interface')for(let i=0;i<Math.min(nn,5);i++)s+=rect(22,36+i*4,104,3,'#f4b77a');if(g==='supportz')s+=arrow(140,34,140,34+gap,true);if(g==='supportxy')s+=arrow(20,55,34,55,true);if(g==='tipheight'||g==='contacthead')s+=rect(28,35,25+z*10,5+z*3,'#ffb66d');if(g==='supportspeed')s+=arrow(24,65,123,65);return s;}
 case 'overhang':case 'overhangspeed':return block(18,98,40,56,7)+path('M18 42H133L105 61H58L18 60Z')+path('M58 62H104L58 96Z','#777','#999')+arrow(65,72,115,72);
 // Freie Unterkante: schmale Kante ohne Überhangfläche, darunter eine Stütze.
 case 'edge':return plate()+path('M40 20H118V44L79 62L40 44Z','#8f8f94','#b0b0b4')+line(79,62,79,62,7,'#ffcf8f')+(bool&&val?rect(76,66,6,22,'#d58a4c',1):'')+arrow(110,62,86,62);
 // Tiefster Punkt: Unterseite beginnt in der Luft, darunter eine Stütze.
 case 'minima':return plate()+`<ellipse cx="79" cy="42" rx="40" ry="24" fill="#8f8f94" stroke="#b0b0b4"/>`+`<circle cx="79" cy="66" r="4" fill="#ffcf8f"/>`+(bool&&val?rect(76,70,6,18,'#d58a4c',1):'')+arrow(118,66,88,66);
 // Spitzen je Fächer: ein Stamm mit der eingestellten Zahl Spitzen.
 case 'fantips':{let k=clamp(Math.round(a)||5,2,9);let s=plate()+block(18,34,105,14,2)+line(78,92,78,66,10,'#b96b33');for(let i=0;i<k;i++)s+=line(78,67,30+i*96/(k-1),39,4,'#efaa65');return s;}
 // Mini-Stützenbreite: viele schmale, kurze Stützen.
 case 'mini':return support('mini',w,5,3);
 // Knotenblech bis Wandabstand: Wand, Abstand, schräge Strebe.
 case 'gusset':{let d=clamp(14+z*18,10,62);return support('gusset',8,5,3)+arrow(34,24,34+d,24,true);}
 // Fächer bis Fläche: kleine Fläche mit einem Fächer.
 case 'fanarea':{let w2=clamp(30+z*25,20,100);return plate()+rect(78-w2/2,30,w2,10,'#8f8f94',2)+line(78,92,78,68,8,'#b96b33')+[0,1,2,3].map(i=>line(78,69,78-w2/2+6+i*(w2-12)/3,41,4,'#efaa65')).join('')+arrow(78-w2/2,22,78+w2/2,22,true);}
 case 'bridge':case 'bridgespeed':return rect(12,64,29,34)+rect(116,64,29,34)+Array.from({length:4},(_,i)=>road(21,47+i*4,137,47+i*4,3)).join('')+(g==='bridgespeed'?arrow(25,34,132,34):'');
 case 'area':case 'bore':case 'chamfer':return frame()+ (g==='bore'?`<circle cx="78" cy="55" r="${clamp(13+z*8,6,31)}" fill="none" stroke="#efa04c" stroke-width="7"/>`+(mode==='current'&&valid&&a===0?'':arrow(53,55,103,55,true)):g==='chamfer'?path('M26 27H130V62L98 94H26Z'):rect(48-z*6,31,34+z*17,24+z*10));
 case 'brim':case 'brimgap':case 'skirt':case 'shield':{let s=rect(46,34,64,43,'#a65a25');// „Kein Brim“/„Deaktiviert“ ohne Ringe
 if(['no_brim','disabled'].includes(String(val))&&mode==='current')return s;for(let i=1;i<=clamp(Math.round(z*3),1,6);i++)s+=`<rect x="${46-i*5-(g==='brimgap'?z*3:0)}" y="${34-i*4}" width="${64+i*10}" height="${43+i*8}" rx="5" fill="none" stroke="#ef9d4c" stroke-width="${g==='shield'?3:2}"/>`;return s;}
 case 'raft':return plate()+block(20,96,110,15,Math.min(nn,6))+block(42,73,70,43,5);
 case 'tower':case 'towercone':case 'purge':return block(18,95,45,47,7)+block(91,95,32+z*7,68,9)+(g==='purge'?nozzle(111,25)+arrow(66,55,99,42):'');
 case 'interlock':case 'boundary':return rect(18,18,60,77,'#ad6232')+rect(78,18,60,77,'#777d83')+Array.from({length:5},(_,i)=>rect(i%2?70:60,24+i*13,18+z*5,9,i%2?'#efa04c':'#777d83')).join('');
 case 'seam':case 'seamgap':case 'scarf':return frame(25,20,108,77)+line(25,54,25,54+clamp(8+z*12,5,40),6,'#ffe0b6')+arrow(13,48,25,56);
 case 'fuzzy':{let d='M25 92V25';for(let i=0;i<18;i++)d+=`L${30+i*5} ${25+(i%2?1:-1)*z*3}`;return path(d+'V92Z');}
 case 'ironing':return grid(22,32,112,59,9)+nozzle(90,41)+arrow(42,19,117,19);
 case 'vase':return path('M39 18H117L99 97H57Z','none','#ed9a4c')+Array.from({length:9},(_,i)=>line(41+i*2,24+i*8,115-i*2,25+i*8,3)).join('');
 case 'scalexy':case 'xycomp':return frame(30,25,96,65)+`<rect x="${30-z*4}" y="${25-z*3}" width="${96+z*8}" height="${65+z*6}" fill="none" stroke="#f2a355" stroke-dasharray="4 3"/>`+arrow(30-z*4,15,126+z*4,15,true);
 case 'scalez':case 'elephant':return block(26,93,98,42+z*10,6)+(g==='elephant'?rect(18,89,114,7):arrow(143,93,143,93-42-z*10,true));
 case 'offset':return `<circle cx="45" cy="62" r="15" fill="#888"/><circle cx="${45+z*30}" cy="33" r="12" fill="#eb9449"/>`+arrow(45,76,45+z*30,76,true);
 case 'bedshape':case 'buildvolume':case 'clearance':return plate()+path('M37 83V19L143 19V83M12 102V38L37 19M12 38H118L143 19M118 38V102','none','#ed9a4c')+(g==='clearance'?nozzle(80,72)+arrow(50,76,110,76,true):'');
 case 'resolution':case 'arc':return path('M25 94Q25 23 132 23','none','#ef9d4c')+path('M25 94L30 67L45 47L70 32L100 25L132 23','none','#92969b');
 case 'slice':return path('M24 85V26H67V48H130V85Z','none','#efa04c')+grid(30,52,94,26,4);
 case 'swatch':return rect(35,23,85,67,/^#[0-9a-f]{6}$/i.test(String(val))?val:'#e59143',8);
 default:return '';
 }}
 // Always use a current-value schematic; compare only when comparison is meaningful.
 const compare=!auto&&valid&&a>0&&['nozzle','filament','width','layers','density','brim','supportspacing','retract','lift','flow','perimeters'].includes(g);
 const panels=compare?[['low',t('Geringer','Lower')],['current',m.current],['high',t('Größer','Higher')]]:[['current',m.picture??m.current]];
 const id='ssg'+(++serial), defs=`<defs><linearGradient id="orange" x2="0" y2="1"><stop stop-color="#ffc17b"/><stop offset="1" stop-color="#c76b2c"/></linearGradient><linearGradient id="metal"><stop stop-color="#6c6259"/><stop offset=".4" stop-color="#ddd1c1"/><stop offset="1" stop-color="#776c62"/></linearGradient></defs>`;
 const html=`<svg viewBox="0 0 ${panels.length*160} 123" role="img" aria-label="${m.escape(m.title)}">${defs}${panels.map(([mode,label],i)=>`<g transform="translate(${i*160} 0)"><rect x="2" y="2" width="156" height="119" rx="7" fill="var(--diagram)" stroke="var(--edge)"/>${art(mode)}<text x="80" y="116" text-anchor="middle" font-size="9" fill="currentColor">${m.escape(label.length>28?label.slice(0,25)+'…':label)}</text></g>`).join('')}</svg>`;
 return html.replaceAll('id="orange"',`id="${id}o"`).replaceAll('url(#orange)',`url(#${id}o)`).replaceAll('id="metal"',`id="${id}m"`).replaceAll('url(#metal)',`url(#${id}m)`);
}
