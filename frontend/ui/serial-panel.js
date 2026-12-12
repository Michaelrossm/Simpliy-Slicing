// USB-Monitor mit einfacher Maschinensteuerung. Kein Druck über USB und kein freier G-Code: Die Steuerung kennt nur
// festgelegte Aktionen (Referenzfahrt, Verfahren in festen Schritten, Solltemperaturen, Motoren aus, Not-Aus), die Rust
// (serial_control.rs) prüft und in G-Code übersetzt. Sie muss je Verbindung ausdrücklich freigegeben werden.
const safe = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const BAUD = [115200, 250000, 57600, 230400, 9600, 500000];
export const JOG_STEPS = [0.1, 1, 10, 50];
const MAX_NOZZLE = 300, MAX_BED = 120;
const QUERIES = [
  ['M105', 'Temperatur'],
  ['M114', 'Achsenposition'],
  ['M115', 'Firmware'],
  ['M27', 'SD-Druckfortschritt'],
];

function temperature(value, target) {
  return Number.isFinite(value)
    ? `${Number(value).toFixed(1)} °C` + (Number.isFinite(target) ? ` / ${Number(target).toFixed(1)} °C Soll` : '')
    : '–';
}

const CONTROL = {
  'serial-home': el => ({action: 'home', axis: el.dataset.axis}),
  'serial-jog': el => ({action: 'jog', axis: el.dataset.axis, distance: (el.dataset.sign === '-' ? -1 : 1) * (el.dataset.axis === 'E' ? 5 : jogStepOf())}),
  'serial-heat': el => ({action: 'temperature', heater: el.dataset.heater, target: Number(document.querySelector(el.dataset.heater === 'bed' ? '#serial-bed-target' : '#serial-nozzle-target')?.value)}),
  'serial-cool': () => ({action: 'cool'}),
  'serial-motors-off': () => ({action: 'motorsOff'}),
  'serial-emergency': () => ({action: 'emergency'}),
};
let currentJogStep = 10;
const jogStepOf = () => currentJogStep;

export function createSerialPanel({invoke, rerender, visible}) {
  let ports = [], selectedPort = '', selectedBaud = 115200;
  let status = {connected:false, log:[], lastError:''};
  let busy = false, error = '';
  let refreshInProgress = false;
  let timer = null;
  // Steuerung: nur nach ausdrücklicher Freigabe je Verbindung; Schrittweite für das Verfahren.
  let controlEnabled = false, jogStep = 10;

  async function loadPorts() {
    try {
      ports = await invoke('serial_ports');
      if (selectedPort && !ports.some(x => x.name === selectedPort)) selectedPort = '';
      error = '';
    } catch (e) { error = String(e); }
  }
  async function loadStatus() {
    if (refreshInProgress) return;
    refreshInProgress = true;
    try { status = await invoke('serial_snapshot'); }
    catch (e) { error = String(e); }
    finally { refreshInProgress = false; }
  }
  function summary() {
    return `<div class="serial-summary" id="serial-summary">
      <div><span>Verbindung</span><b data-serial-stat="connection">${status.connected ? 'Verbunden' : 'Getrennt'}</b></div>
      <div><span>Düse</span><b data-serial-stat="nozzle">${safe(temperature(status.nozzle,status.nozzleTarget))}</b></div>
      <div><span>Druckbett</span><b data-serial-stat="bed">${safe(temperature(status.bed,status.bedTarget))}</b></div>
      <div><span>SD-Fortschritt</span><b data-serial-stat="progress">${Number.isFinite(status.sdProgress) ? `${status.sdProgress.toFixed(1)} %` : '–'}</b></div>
    </div>`;
  }
  function controls() {
    const on = status.connected && controlEnabled && !busy;
    const dis = on ? '' : 'disabled';
    const homed = Boolean(status.homed);
    const jog = (axis, sign, label) => `<button data-action="serial-jog" data-axis="${axis}" data-sign="${sign}" ${on && homed ? '' : 'disabled'} title="${homed ? `${axis} um ${sign}${jogStep} mm` : 'Erst Referenzfahrt (alle Achsen)'}">${label}</button>`;
    const hot = Number.isFinite(status.nozzle) && status.nozzle >= 170;
    return `<fieldset class="serial-control" ${status.connected ? '' : 'disabled'}>
      <legend>Steuerung</legend>
      <label class="serial-enable"><input type="checkbox" id="serial-control-enable" ${controlEnabled ? 'checked' : ''} ${status.connected ? '' : 'disabled'}> Steuerung freigeben (bewegt und heizt den Drucker)</label>
      <div class="serial-control-grid">
        <div><b>Referenzfahrt</b><div class="row">
          <button data-action="serial-home" data-axis="all" ${dis}>Alle</button><button data-action="serial-home" data-axis="X" ${dis}>X</button><button data-action="serial-home" data-axis="Y" ${dis}>Y</button><button data-action="serial-home" data-axis="Z" ${dis}>Z</button></div></div>
        <div><b>Verfahren</b> <select id="serial-jog-step" ${dis}>${JOG_STEPS.map(s => `<option value="${s}" ${s === jogStep ? 'selected' : ''}>${String(s).replace('.', ',')} mm</option>`).join('')}</select>
          <div class="serial-jog">${jog('Y', '+', 'Y+')}${jog('X', '-', 'X−')}${jog('X', '+', 'X+')}${jog('Y', '-', 'Y−')}${jog('Z', '+', 'Z+')}${jog('Z', '-', 'Z−')}</div>
          <div class="row"><button data-action="serial-jog" data-axis="E" data-sign="+" ${on && hot ? '' : 'disabled'} title="${hot ? '5 mm extrudieren' : 'Düse unter 170 °C'}">Extruder +5</button><button data-action="serial-jog" data-axis="E" data-sign="-" ${on && hot ? '' : 'disabled'}>Extruder −5</button></div></div>
        <div><b>Temperaturen</b>
          <div class="row"><label>Düse <input id="serial-nozzle-target" type="number" min="0" max="${MAX_NOZZLE}" step="5" value="0" ${dis}> °C</label><button data-action="serial-heat" data-heater="nozzle" ${dis}>Setzen</button></div>
          <div class="row"><label>Bett <input id="serial-bed-target" type="number" min="0" max="${MAX_BED}" step="5" value="0" ${dis}> °C</label><button data-action="serial-heat" data-heater="bed" ${dis}>Setzen</button></div>
          <button data-action="serial-cool" ${dis}>Heizungen aus</button></div>
      </div>
      <div class="row"><button data-action="serial-motors-off" ${dis}>Motoren aus</button>
        <button class="danger" data-action="serial-emergency" ${status.connected ? '' : 'disabled'} title="Sofortiger Halt (M112), Drucker muss danach neu gestartet werden">NOT-AUS</button></div>
      <p class="muted">Verfahren erst nach der Referenzfahrt aller Achsen. Extruder nur über 170 °C. Höchstwerte: Düse ${MAX_NOZZLE} °C, Bett ${MAX_BED} °C. Nicht während eines laufenden Drucks verwenden.</p>
    </fieldset>`;
  }
  function render() {
    return `<div class="serial-monitor">
      <p class="hint">Serieller Monitor mit einfacher Steuerung, kein Druck über USB. Abfragen sind immer möglich; Bewegen und Heizen erst nach Freigabe unten. Das Öffnen eines COM-Ports kann manche Drucker-Controller neu starten.</p>
      <div class="serial-connect-row">
        <label>COM-Port <select id="serial-port" ${status.connected?'disabled':''}>
          <option value="">Port auswählen …</option>${ports.map(p=>`<option value="${safe(p.name)}" ${selectedPort===p.name?'selected':''}>${safe(p.name)} – ${safe(p.description)}</option>`).join('')}
        </select></label>
        <label>Baudrate <select id="serial-baud" ${status.connected?'disabled':''}>
          ${BAUD.map(b=>`<option value="${b}" ${selectedBaud===b?'selected':''}>${b}</option>`).join('')}
        </select></label>
        <button data-action="serial-refresh" ${busy?'disabled':''}>Ports suchen</button>
        ${status.connected ? '<button data-action="serial-disconnect">Trennen</button>' : `<button class="primary" data-action="serial-connect" ${busy?'disabled':''}>Verbinden</button>`}
      </div>
      ${summary()}
      <div class="serial-buttons">${QUERIES.map(([command,label])=>`<button data-action="serial-query" data-command="${command}" ${status.connected&&!busy?'':'disabled'}>${safe(label)} (${command})</button>`).join('')}</div>
      ${controls()}
      <div class="serial-info"><span>Firmware:</span> <span data-serial-stat="firmware">${safe(status.firmware||'–')}</span></div>
      <div class="serial-info"><span>Position:</span> <span data-serial-stat="position">${safe(status.position||'–')}</span></div>
      <div class="serial-error" data-serial-stat="error">${safe(error||status.lastError||'')}</div>
      <label class="serial-log-label">Empfangene Antworten und Abfragen (letzte 60 Zeilen)</label>
      <pre class="serial-log" id="serial-log">${safe((status.log||[]).join('\n'))}</pre>
      <p class="muted">Wichtig: Ein SD-Fortschritt ist nicht der Fortschritt eines vom PC gestreamten Drucks. Klipper und RepRapFirmware melden Status zum Teil anders; für Duet ist Netzwerksteuerung meist die bessere Wahl.</p>
    </div>`;
  }
  function setStat(key, value) {
    const element = document.querySelector(`[data-serial-stat="${key}"]`);
    if (element) element.textContent = value;
  }
  function repaintStatus() {
    if (!visible()) return;
    const connection = document.querySelector('[data-serial-stat="connection"]');
    if (!connection) return;
    setStat('connection', status.connected ? 'Verbunden' : 'Getrennt');
    setStat('nozzle', temperature(status.nozzle,status.nozzleTarget));
    setStat('bed', temperature(status.bed,status.bedTarget));
    setStat('progress', Number.isFinite(status.sdProgress)?`${status.sdProgress.toFixed(1)} %`:'–');
    setStat('firmware', status.firmware||'–');
    setStat('position', status.position||'–');
    setStat('error', error||status.lastError||'');
    const log = document.getElementById('serial-log');
    if (log) {
      const previous = log.textContent;
      const next = (status.log||[]).join('\n');
      if (previous!==next) { const atEnd = log.scrollTop+log.clientHeight >= log.scrollHeight-12; log.textContent=next; if(atEnd)log.scrollTop=log.scrollHeight; }
    }
    // If USB connection dropped, re-render controls to show Connect instead of Disconnect.
    const disconnectButton=document.querySelector('[data-action="serial-disconnect"]');
    if (disconnectButton && !status.connected) rerender();
  }
  async function open() {
    await Promise.all([loadPorts(),loadStatus()]);
    rerender();
    if (!timer) {
      timer=setInterval(async()=>{if (!visible()||refreshInProgress) return; await loadStatus();repaintStatus();},1800);
      timer?.unref?.(); // Node-based tests; browser timers are numeric and unaffected.
    }
  }
  async function action(action, el) {
    if (!action.startsWith('serial-')) return false;
    if (busy) return true;
    busy = true;
    try {
      if (action === 'serial-refresh') await loadPorts();
      else if (action === 'serial-connect') {
        selectedPort = document.querySelector('#serial-port')?.value || '';
        selectedBaud = Number(document.querySelector('#serial-baud')?.value||115200);
        if (!selectedPort) throw Error('Bitte einen COM-Port auswählen.');
        status = await invoke('serial_connect',{port:selectedPort,baud:selectedBaud});
        error = '';
      } else if (action === 'serial-disconnect') {
        controlEnabled = false;
        status = await invoke('serial_disconnect');
        error = '';
      } else if (action === 'serial-control-toggle') {
        controlEnabled = Boolean(el.checked) && status.connected;
      } else if (action === 'serial-jog-step') {
        const v = Number(el.value);
        if (JOG_STEPS.includes(v)) jogStep = currentJogStep = v;
      } else if (CONTROL[action]) {
        if (!status.connected) throw Error('Kein USB-Drucker verbunden');
        if (!controlEnabled && action !== 'serial-emergency') throw Error('Steuerung ist nicht freigegeben');
        await invoke('serial_control', {control: CONTROL[action](el)});
      } else if (action === 'serial-query') {
        const command = el.dataset.command;
        if (!QUERIES.some(([q])=>q===command)) throw Error('Abfrage nicht zulässig');
        await invoke('serial_query',{command});
      }
      await loadStatus();
    } catch (e) { error = String(e); }
    finally { busy=false;rerender(); }
    return true;
  }
  return {render,open,action};
}
