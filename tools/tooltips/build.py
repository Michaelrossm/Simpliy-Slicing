import json,csv,pathlib,collections
from templates import template_rows
P=pathlib.Path(__file__).parent
help_rows=[x.split('|') for x in (P/'help-source.txt').read_text(encoding='utf-8').splitlines() if x and not x.startswith('#')]+template_rows()
assert all(len(x)==6 for x in help_rows)
helpmap={x[0]:x[1:] for x in help_rows}
assert len(helpmap)==len(help_rows)==405
params=[]
for scope,file,expected in [('engine','engine-snapshot.txt',0xa2f1a422),('support','support-snapshot.txt',0x1a92e0d2)]:
 keys=[]
 for line in (P/file).read_text(encoding='utf-8').splitlines():
  if line.startswith('#'): tab=line[2:]; continue
  if not line: continue
  k,label,typ,unit,default,lo,hi,opts=(line.split('|')+['']*8)[:8]; keys.append(k)
  if typ in ('q','p'):
   v=default.rstrip('%'); default={'value':float(v),'is_percent':default.endswith('%') or typ=='p'} if v else None
  else: default=json.loads(default) if default else None
  group=tab
  if tab=='Extruder':
   if k.startswith(('pressure_advance','enable_pressure_advance','filament_shrinkage','used_filament_compensation','filament_max_volumetric','filament_infill_max')): group='Material'
   elif k.startswith(('single_extruder_multi_material','filament_loading','filament_unloading','filament_toolchange','filament_cooling','filament_ramming','filament_stamping','filament_multitool','filament_flush','filament_purge','filament_minimal','cooling_tube','parking_pos','extra_loading','high_current','multimaterial_purging','filament_change_time')): group='Filamentwechsel'
   elif k.endswith('_extruder') or k.startswith(('extruder_offset','toolchange_ordering','interface_shells','mmu_segmented','interlocking')): group='Multimaterial'
  if k.startswith(('wipe_tower','ooze_prevention','standby_temperature_delta')): group='Multimaterial'
  if tab=='Geschwindigkeiten' and not k.startswith('machine_') and ('acceleration' in k or k.startswith(('max_print_speed','max_volumetric'))): group='Beschleunigung'
  if tab=='Andere': group='Material' if k.startswith('filament_') and k!='filament_notes' else 'Drucker' if k.startswith(('printer_vendor','printer_model','printer_variant','default_')) else 'Fortgeschritten'
  if tab=='Fortgeschritten' and k.startswith(('perimeter_generator','min_bead_width','min_feature_size','wall_transition','wall_distribution')): group='Wände'
  de,en,kind,dd,ee=helpmap[k]
  # Der Engine-Katalog nennt für diese Maschinengrenzen keine Einheit (Galerieprüfung 2026-12-08: „500 / 200“ ohne mm/s).
  if not unit and k.startswith(('machine_max_feedrate_','machine_max_jerk_')): unit='mm/s'
  if not unit and k.startswith('machine_max_acceleration_') and k[-2:] in ('_x','_y','_z','_e'): unit='mm/s²'
  params.append(dict(id=k,scope=scope,tab=group,label=label,de=de,en=en,kind=kind,descDe=dd,descEn=ee,type=typ,unit=unit,default=default,min=float(lo) if lo else None,max=float(hi) if hi else None,options=opts.split(',') if opts else []))
 h=2166136261
 for c in '\n'.join(sorted(keys)): h=((h^ord(c))*16777619)&0xffffffff
 assert h==expected,(scope,hex(h))
assert len({p['id'] for p in params})==405
params.append(dict(id='ui:tool',scope='ui',tab='Extruder',label='Werkzeugkopf',de='Extruder-Werkzeugkopfnummer',en='Extruder tool number',kind='none',descDe='Wählt den Werkzeugkopf aus, dessen Extrudereinstellungen bearbeitet werden. Die Auswahl ändert nicht automatisch die Werkzeugzuordnung der Druckbereiche.',descEn='Selects the tool head whose extruder settings are edited. Selection does not automatically change the tool assignment of print features.',type='i',unit='',default=1,min=None,max=None,options=[]))
(P.parent.parent/'frontend'/'tooltips'/'parameters.js').write_text('export const parameters = '+json.dumps(params,ensure_ascii=False,separators=(',',':'))+';\n',encoding='utf-8')
with (P/'Parameterliste.csv').open('w',encoding='utf-8-sig',newline='') as f:
 w=csv.writer(f,delimiter=';');w.writerow(['Schlüssel','Bereich','Reiter','Deutsch','English','Grafikfamilie']);w.writerows((p['id'],p['scope'],p['tab'],p['de'],p['en'],p['kind']) for p in params)
print(collections.Counter(p['tab'] for p in params));print('Text only:',sum(p['kind']=='none' for p in params))
