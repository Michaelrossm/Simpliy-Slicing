# Original bilingual content for groups of parameters with equivalent physical roles.
# The role-specific sentence and illustration identify the actual toolpath; no filler.
def template_rows():
    out=[]
    def add(key,de,en,kind,dd,ee): out.append((key,de,en,kind,dd,ee))
    roles={
      'perimeter':('Innenwände','inner perimeters','wallSpeed','Sie beeinflussen Wandstärke und Schichthaftung.','They influence wall thickness and layer bonding.'),
      'external_perimeter':('Außenwand','external perimeter','wallSpeed','Die sichtbare Oberfläche reagiert besonders auf Schwingungen und schwankenden Fluss.','The visible surface is particularly sensitive to vibration and uneven flow.'),
      'infill':('Füllung','sparse infill','infillSpeed','Die Füllung beeinflusst vor allem Steifigkeit, Verbrauch und Druckzeit.','Infill primarily affects stiffness, material use and print time.'),
      'solid_infill':('massive Füllung','solid infill','infillSpeed','Dicht liegende Bahnen müssen gleichmäßig verbinden, ohne sich aufzuwölben.','Closely spaced lines must bond evenly without ridging.'),
      'top_solid_infill':('Oberseite','top solid infill','topSpeed','Auf der sichtbaren Oberseite können ungleichmäßiger Fluss und Richtungswechsel auffallen.','Uneven flow and changes of direction can show on the visible top surface.'),
      'gap_fill':('Lückenfüllung','gap fill','gapFill','Kurze und schmale Bahnen benötigen eine gut kontrollierte Extrusion.','Short narrow lines require well-controlled extrusion.'),
      'support_material':('Stützen','support body','supportSpeed','Schmale oder geneigte Stützkörper können bei hohem Tempo instabil werden.','Narrow or inclined support bodies may become unstable at high speeds.'),
      'support_material_interface':('Stützen-Kontaktlagen','support interfaces','supportSpeed','Eine gleichmäßige Auflage ist wichtig für die Modellunterseite.','An even foundation is important for the model underside.'),
      'bridge':('Brücken','bridges','bridgeSpeed','Freitragende Bahnen müssen zwischen den Auflagen gleichmäßig gespannt werden.','Free-spanning lines must remain evenly tensioned between anchors.'),
      'over_bridge':('Bahnen über Brücken','lines above bridges','bridgeSpeed','Die erste Folgelage kann auf einer noch unebenen Brückenfläche liegen.','The first following layer may rest on an uneven bridge surface.'),
      'small_perimeter':('kleine Konturen','small perimeters','wallSpeed','Kleine Umfänge haben viele Richtungswechsel und kurze Abkühlzeit.','Small contours have frequent direction changes and short cooling time.')
    }
    # Width settings use geometry-specific feature emphasis and preserve automatic zero.
    widths={'first_layer':('erste Schicht','first layer','firstLayer'),'perimeter':('Innenwände','inner perimeters','widthWall'),'external_perimeter':('Außenwand','external perimeter','widthWall'),'infill':('Füllung','infill','widthInfill'),'solid_infill':('massive Füllung','solid infill','widthInfill'),'top_infill':('Oberseite','top surface','widthTop'),'support_material':('Stützen','supports','widthSupport')}
    for key,(de,en,k) in widths.items():
        add(key+'_extrusion_width','Extrusionsbreite – '+de,'Extrusion width – '+en,k,
            'Sollbreite der Extrusionsbahnen für '+de+'. Null verwendet die dafür vorgesehene automatische beziehungsweise geerbte Breite. Prozentwerte beziehen sich auf die in der Engine definierte Bezugsgröße. Düse, Schichthöhe und Fluss müssen zusammenpassen.',
            'Target width of extrusion lines for '+en+'. Zero uses the designated automatic or inherited width. Percentages use the reference defined by the engine. Match nozzle, layer height and flow.')
    for key,(de,en,k,dd,ee) in roles.items():
        add(key+'_speed','Druckgeschwindigkeit – '+de,'Print speed – '+en,k,
            'Sollgeschwindigkeit für '+de+'. '+dd+' Der tatsächliche Wert kann durch Volumenfluss, Beschleunigung und Maschinenlimits begrenzt werden.',
            'Target speed for '+en+'. '+ee+' Actual speed may be limited by volumetric flow, acceleration and machine limits.')
    for key in ['perimeter','external_perimeter','infill','solid_infill','top_solid_infill','gap_fill','support_material']:
        de,en,k,dd,ee=roles[key]; add('first_layer_'+key+'_speed','Erstschichttempo – '+de,'First-layer speed – '+en,'firstLayerSpeed',
          'Spezielle Geschwindigkeit für '+de+' in der ersten Schicht. Null übernimmt die dafür vorgesehene allgemeine Vorgabe. Ein angepasstes Tempo kann gleichmäßigen Auftrag und Betthaftung unterstützen.',
          'Specific speed for '+en+' in the first layer. Zero inherits the designated general setting. Adjusted speed can support even deposition and bed adhesion.')
    for key in ['perimeter','external_perimeter','infill','solid_infill','top_solid_infill','bridge']:
        de,en,k,dd,ee=roles[key];add(key+'_acceleration','Beschleunigung – '+de,'Acceleration – '+en,'acceleration',
          'Beschleunigung der Bewegungen für '+de+'. '+dd+' Null kann die übergeordnete Beschleunigung verwenden. Höhere Werte können kurze Wege verkürzen, erzeugen aber mehr mechanische Last.',
          'Acceleration of moves for '+en+'. '+ee+' Zero may inherit general acceleration. Higher values can shorten short moves but add mechanical load.')
    for i,ratio in enumerate([0,25,50,75]):
        desc='frei gespannte Bahn (Brücke)' if ratio==0 else f'zu {ratio} % von der vorherigen Schicht abgestützte Bahn'
        den='free-spanning line (bridge)' if ratio==0 else f'line with {ratio}% overlap on the preceding layer'
        add(f'overhang_fan_speed_{i}',f'Überhanglüfter bei {ratio} % Auflage',f'Overhang fan at {ratio}% overlap','overhangFan',
         f'Lüfter-Sollwert für eine {desc}. Bei aktivierter dynamischer Lüftersteuerung werden Zwischenwerte aus der Überlappung abgeleitet. Material und Schichthaftung berücksichtigen.',
         f'Fan target for a {den}. When dynamic fan control is enabled, intermediate values are derived from overlap. Consider material and layer bonding.')
        add(f'overhang_speed_{i}',f'Überhangtempo bei {ratio} % Auflage',f'Overhang speed at {ratio}% overlap','overhangSpeed',
         f'Geschwindigkeitsvorgabe für eine {desc}. Bei aktivierter dynamischer Überhanggeschwindigkeit werden Zwischenwerte aus der Auflage abgeleitet.',
         f'Speed target for a {den}. When dynamic overhang speed is enabled, intermediate values are derived from overlap.')
    for key,de,en,whenD,whenE in [
      ('filament_loading_speed_start','Ladegeschwindigkeit zu Beginn','Initial loading speed','beim Beginn des Ladens','at the start of loading'),('filament_loading_speed','Ladegeschwindigkeit','Loading speed','beim weiteren Laden','during subsequent loading'),('filament_unloading_speed_start','Entladegeschwindigkeit zu Beginn','Initial unloading speed','beim Beginn des Entladens','at the start of unloading'),('filament_unloading_speed','Entladegeschwindigkeit','Unloading speed','beim weiteren Entladen','during subsequent unloading'),('filament_cooling_initial_speed','Geschwindigkeit der ersten Kühlbewegung','Initial cooling move speed','bei der ersten Kühlbewegung','during the first cooling move'),('filament_cooling_final_speed','Geschwindigkeit der letzten Kühlbewegung','Final cooling move speed','bei der letzten Kühlbewegung','during the last cooling move'),('filament_stamping_loading_speed','Stamping-Geschwindigkeit','Stamping speed','beim Laden zur Spitzenformung','during loading for tip shaping')]:
        add(key,de,en,'feedSpeed','Filament-Fördergeschwindigkeit '+whenD+' im Wechselablauf. Zu hohe Werte können Schlupf oder einen misslungenen Wechsel verursachen. Die tatsächliche Fördermechanik ist maßgeblich.','Filament feed speed '+whenE+' in the change sequence. Excessive values may cause slipping or failed changes. The actual feed mechanism is authoritative.')
    for axis in ['x','y','z','e']:
        a=axis.upper(); de='Filamentförderung (E)' if a=='E' else a+'-Achse'; en='filament feed (E)' if a=='E' else a+' axis'
        add('machine_max_feedrate_'+axis,'Maximaler Vorschub '+a,'Maximum machine feed rate '+a,'axisSpeed',
           'Maschinengrenze für die Geschwindigkeit der '+de+'. Die Betriebsarten können unterschiedliche Werte verwenden. Nicht höher als die tatsächliche Maschinenfreigabe einstellen.',
           'Machine speed limit for the '+en+'. Operating modes may use different values. Do not set above the actual machine rating.')
        add('machine_max_acceleration_'+axis,'Maximale Beschleunigung '+a,'Maximum machine acceleration '+a,'acceleration',
           'Maschinengrenze für die Beschleunigung der '+de+'. Sie wirkt je nach Einstellung der Grenzverwendung und Firmware. Die tatsächliche mechanische Grenze bleibt maßgeblich.',
           'Machine acceleration limit for the '+en+'. Its effect depends on machine-limit usage and firmware. Actual mechanical limits remain authoritative.')
        add('machine_max_jerk_'+axis,'Maximaler Ruck '+a,'Maximum machine jerk '+a,'corner',
           'Grenzwert für den unmittelbaren Geschwindigkeitswechsel der '+de+' im firmwareabhängigen Bewegungsmodell. Nicht mit Beschleunigung verwechseln.',
           'Limit for instantaneous velocity changes of the '+en+' in the firmware-specific motion model. Do not confuse with acceleration.')
    for suffix,de,en in [('extruding','beim Drucken','during extrusion'),('retracting','beim Einzug','during retraction'),('travel','bei Leerfahrten','during travel')]:
        add('machine_max_acceleration_'+suffix,'Maximale Maschinenbeschleunigung '+de,'Maximum machine acceleration '+en,'acceleration',
            'Maschinenbezogene Beschleunigungsobergrenze '+de+'. Ob sie nur zur Zeitabschätzung oder auch im G-Code verwendet wird, entscheidet die Grenzverwendung.',
            'Machine acceleration cap '+en+'. Machine-limit usage determines whether it is used only for time estimates or also emitted to G-code.')
    return out
