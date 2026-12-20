// Hilfe-Dialog: Über Simpliy, Updates, Slicing-Engine, Lizenzen. Reine Darstellung, aller Zustand kommt als Parameter.
import {esc} from './process-dialog.js';
import {shell} from './dialog-shell.js';

export const fmtMB = b => `${(Number(b || 0) / 1048576).toFixed(0)} MB`;

/** Slicing-Engine: aktive Version, Suche und Installation. Gemeinsam für Hilfe und Einrichtung. */
export function renderEngineBox({state,engineList,busy}){
    const l=engineList;
    const rows=(l?.releases||[]).map(r=>{
      const active=state.engine_path&&r.path&&state.engine_path.toLowerCase()===r.path.toLowerCase();
      return `<tr class="${r.tested?'tested':''}"><td><b>${esc(r.version)}</b>${r.tested?' <span class="tag ok">geprüft</span>':' <span class="tag warn">nicht geprüft</span>'}</td>
        <td>${esc(String(r.published||'').slice(0,10))}</td><td>${r.flatpak?"Flatpak":fmtMB(r.size)}</td>
        <td>${active?'<b>aktiv</b>':r.installed?`<button data-action="use-engine" data-path="${esc(r.path)}">Verwenden</button>`:''}</td>
        <td><button data-action="install-engine" data-version="${esc(r.version)}" data-url="${esc(r.url)}" data-tested="${r.tested?1:0}" ${busy?'disabled':''}>${r.installed?'Neu installieren':'Installieren'}</button></td>
        <td>${r.installed&&!active&&!r.flatpak?`<button data-action="remove-engine" data-version="${esc(r.version)}" title="Diese Version aus Simpliys Engine-Ordner löschen" ${busy?'disabled':''}>Löschen</button>`:''}</td></tr>`}).join('');
    return `<div class="form-field"><label>Pfad zur Prusa-Engine (PrusaSlicer.exe unter Windows, prusa-slicer oder .AppImage unter Linux)</label><input data-field="engine-path" value="${esc(state.engine_path||'')}" placeholder="noch keine Engine gewählt" autocomplete="off"></div>
      <p>Zuletzt geprüft: <b>PrusaSlicer ${esc(l?.tested||'3.0.0-beta1')}</b>. Neuere 3.x-Versionen bietet Simpliy nach einer Rückfrage an. Ist eine Version neuer als die geprüfte, warnt Simpliy vor möglichen Problemen; die bisherige Version bleibt installiert.</p>
      <div class="row"><label class="check"><input type="checkbox" data-field="engine-auto-update" ${state.ui.engine_auto_update===false?'':'checked'}> Beim Start nach neuer Prusa-Engine suchen (installiert wird nur nach Rückfrage)</label><button data-action="engine-check-now" ${busy?'disabled':''}>Jetzt nach neuer Version suchen</button></div>
      <div class="row"><button data-action="list-engines" ${busy?'disabled':''}>Versionen von GitHub laden</button></div>
      ${l?.error?`<p class="bad">${esc(l.error)}</p>`:''}
      ${l?.note&&!rows?`<p class="warn">${esc(l.note)}</p>`:''}
      ${rows?`<table class="engines"><thead><tr><th>Version</th><th>Veröffentlicht</th><th>Größe</th><th></th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table>`:''}
      ${busy==='engine'?`<p id="download-state">Download läuft…</p>`:''}
      <p class="meta">Installiert wird nur in Simpliys eigenen Ordner (Windows: %LOCALAPPDATA%\\SimpliySlicing\\engines, Linux: ~/.local/share/SimpliySlicing/engines). Bestehende PrusaSlicer-Installationen und Prusa-Einstellungen bleiben unberührt. Quelle: github.com/prusa3d/PrusaSlicer (AGPLv3).</p>`;
}

export function renderHelp({state, legal, updateInfo, engineList, helpTab, busy, expertHtml = ''}){
  const tabs=[['usage','Bedienung'],['about','Über'],['updates','Updates'],['engine','Slicing-Engine'],['expert','Experte'],['licenses','Lizenzen']]
    .map(([id,l])=>`<button class="${helpTab===id?'active':''}" data-action="help-tab" data-tab="${id}">${l}</button>`).join('');
  let body='';
  if(helpTab==='usage'){
    const keys=[['Strg + S','Projekt speichern'],['Strg + Z / Strg + Y','Rückgängig / Wiederholen'],['Entf','Markierte Modelle oder Prozess löschen'],['Strg + A','Alles in der Liste markieren'],['Strg + C / Strg + V','Modell kopieren / einfügen'],['Strg + G','Modelle gruppieren (mit Umschalt: Gruppe lösen)'],['F2','Platte umbenennen'],['Esc','Dialog schließen, Werkzeug abbrechen']];
    body=`<div class="help-text"><h3>In fünf Schritten zum G-Code</h3>
      <ol><li>Drucker einrichten (Menü „Einrichtung“, nur beim ersten Mal).</li><li>Modell importieren oder STL-Datei ins Fenster ziehen.</li><li>Bei Überhängen: Werkzeug „Stützen“, Reiter „Automatisch“, „Stützen erzeugen“.</li><li>Schichthöhe, Material und Füllung im Prozess einstellen („Prozesseinstellungen bearbeiten“).</li><li>„Jetzt slicen“, Vorschau prüfen, „G-Code speichern“ oder „An Drucker senden“.</li></ol>
      <h3>Stützen</h3><p>„Automatisch“ erzeugt Stützen mit einem Klick. „Manuell“ setzt, füllt und entfernt einzelne Stützen. Beides lässt sich mischen: Neu erzeugen behält die von Hand gesetzten Stützen. Alle weiteren Einstellungen stehen unter „Erweitert“.</p>
      <h3>3D-Ansicht</h3><p>Linke Maustaste dreht, rechte verschiebt, Mausrad zoomt. Die Knöpfe „Oben“, „Vorne“ und „Einpassen“ setzen die Ansicht zurück.</p>
      <h3>Tastenkürzel</h3><table class="engines"><tbody>${keys.map(([k,t])=>`<tr><td><b>${k}</b></td><td>${t}</td></tr>`).join('')}</tbody></table>
      <h3>Probleme melden</h3><p>Nenne bitte die Version (Reiter „Über“), was du getan hast und die Meldung im roten Hinweis unten rechts.</p></div>`;
  }else if(helpTab==='about'){
    body=`<div class="about"><img class="about-logo" src="${esc(state.ui.app_logo||'assets/logo.png')}" alt="Logo">
      <div><h3>Simpliy Slicing</h3><p>Version ${esc(legal?.version||'')}</p><p>© 2026 Michael Roßmann · Freie Software unter AGPL-3.0-or-later, ohne Gewährleistung</p>
      <p class="meta">Simpliy ist ein eigenständiges Programm und kein Fork von PrusaSlicer. Als externer Slicing-Kern startet es das unveränderte, separat installierte PrusaSlicer (AGPLv3, Prusa Research und Mitwirkende). Simpliy ist kein offizielles Prusa-Produkt.</p>
      <details><summary>Aussehen anpassen</summary><div class="row wrap"><button data-action="choose-app-icon">Programmsymbol ändern…</button><button data-action="choose-app-logo">Logo ändern…</button><button data-action="reset-branding">Standard wiederherstellen</button></div>
      <p class="meta">Eigenes Symbol: PNG oder ICO (quadratisch, bis 1 MB). Eigenes Logo: PNG/JPG/WebP bis 2 MB.</p></details></div></div>
      <div class="help-text">
      <h3>Ablauf</h3><p>Modell importieren, im Prozess Drucker, Material und Schichthöhe wählen, „Jetzt slicen“.</p>
      <h3>Ansicht</h3><p>Linke Taste dreht, rechte verschiebt, Mausrad zoomt.</p>
      <h3>Vorrang der Werte</h3><p>Drucker, Auto-Konfigurationen, manuelle Änderung im Prozess; Auto-Konfig-Offsets beim Slicen.</p>
      <h3>Upload</h3><p>Sendet nur die Datei. Der Druck wird immer am Drucker gestartet.</p></div>`;
  }else if(helpTab==='updates'){
    const u=updateInfo;
    const channel=state.ui.update_channel||'alpha';
    const channelSelect=`<div class="form-field"><label>Update-Kanal (gilt für Simpliy und die Prusa-Engine)</label>
      <select data-field="update-channel"><option value="alpha" ${channel==='alpha'?'selected':''}>Alpha – alle Versionen, auch Vorabtests</option><option value="beta" ${channel==='beta'?'selected':''}>Beta – Beta, Release-Kandidaten und Releases</option><option value="release" ${channel==='release'?'selected':''}>Release – nur stabile Versionen</option></select></div>`;
    body=`${channelSelect}<div class="form-field"><label>GitHub-Repository für Simpliy-Updates (besitzer/name)</label>
      <input data-field="update-repo" value="${esc(state.ui.update_repo||'')}" placeholder="noch nicht eingerichtet"></div>
      <div class="row"><button data-action="check-update" ${busy?'disabled':''}>Nach Updates suchen</button></div>
      ${u?.error?`<p class="bad">${esc(u.error)}</p>`:''}
      ${u&&!u.error&&u.available?`<p class="meta">Angeboten: Alpha <b>${esc(u.available.alpha||'–')}</b> · Beta <b>${esc(u.available.beta||'–')}</b> · Release <b>${esc(u.available.release||'–')}</b></p>`:''}
      ${u&&!u.error?(!u.configured?`<p>${esc(u.message)}</p>`:u.latest?`<p>Installiert: <b>${esc(u.current)}</b> · Neueste im Kanal „${esc(u.channel)}“: <b>${esc(u.latest)}</b> ${u.newer?'– <b>neue Version verfügbar</b>':'– aktuell'}</p>
        ${u.newer&&u.asset?`<div class="row"><button class="primary" data-action="download-update" ${busy?'disabled':''}>${esc(u.asset.name)} herunterladen (${fmtMB(u.asset.size)})</button></div>`:''}
        ${u.notes?`<pre class="notes">${esc(u.notes)}</pre>`:''}`:`<p>${esc(u.message||'')}</p>`):''}
      ${busy==='app'?`<p id="download-state">Download läuft…</p>`:''}
      <p class="meta">Das Update wird in den Download-Ordner geladen und nicht automatisch ausgeführt.</p>`;
  }else if(helpTab==='expert'){
    body=`<h3>Expertenmodus: Herstellerregeln</h3>${expertHtml}`;
  }else if(helpTab==='engine'){
    body=renderEngineBox({state,engineList,busy});
  }else{
    const which=state.ui.legal_tab||'license';
    body=`<div class="row"><button class="${which==='license'?'active':''}" data-action="legal-tab" data-tab="license">Lizenz</button>
      <button class="${which==='notices'?'active':''}" data-action="legal-tab" data-tab="notices">Drittanbieter</button>
      <button class="${which==='inventory'?'active':''}" data-action="legal-tab" data-tab="inventory">Komponenten</button></div>
      <pre class="legal">${esc(legal?.[which]||'Wird geladen…')}</pre>`;
  }
  return shell('Hilfe','Simpliy Slicing',`<nav class="pd-subtabs help-tabs">${tabs}</nav>${body}`);
}

export function renderEngine({state}){return shell('PrusaSlicer 3.0 – Engine-Konfiguration','Prusa-Engine im Hintergrund',`<div class="form-field"><label>Pfad zur installierten PrusaSlicer-3.0-Anwendung</label><div class="row"><input data-field="engine-path" placeholder="z. B. C:\\Program Files\\Prusa3D\\...\\prusa-slicer-console.exe" value="${esc(state.engine_path||'')}"><button data-action="detect-engine">Automatisch suchen</button></div></div><div class="hint">PrusaSlicer berechnet den G-Code im Hintergrund ohne eigenes Fenster. Geprueft ist Version 3.0.0-alpha14. Deine Prusa-Profile werden nicht veraendert.</div><div id="engine-results" class="muted small-text" style="margin-top:15px"></div>`)}
