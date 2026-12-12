// Firmware aufspielen: nur Oberfläche. Prüfung und Ausführung liegen in Rust (flash.rs).
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const option = (value, label, selected) => `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
const hex = n => '0x' + Number(n).toString(16).toUpperCase().padStart(8, '0');
const base = path => String(path || '').split(/[\\/]/).pop();

/** env: {invoke, confirm, rerender, tools: () => gespeicherte Programmpfade, save} */
export function createFirmwarePanel(env) {
  let boards = [], addresses = [], ports = [];
  const view = {board: '', file: '', checked: null, port: '', address: 0x08008000, folder: '', fileName: '', error: '', log: '', busy: false};
  const board = () => boards.find(b => b.id === view.board);
  const program = () => ({avr: 'avrdude', dfu: 'dfu-util', bossac: 'bossac'}[board()?.method]);
  const tool = () => env.tools()[program()] || '';

  async function check() {
    view.checked = null; view.error = '';
    if (!view.file) return;
    try { view.checked = await env.invoke('flash_check', {board: view.board, file: view.file}); }
    catch (e) { view.error = String(e); }
  }

  async function open() {
    try {
      if (!boards.length) { const data = await env.invoke('flash_boards'); boards = data.boards; addresses = data.addresses; }
      if (!board()) { view.board = boards[0]?.id || ''; view.fileName = boards[0]?.fileName || ''; }
      ports = await env.invoke('serial_ports');
      if (!ports.some(p => p.name === view.port)) view.port = ports[0]?.name || '';
    } catch (e) { view.error = String(e); }
    env.rerender();
  }

  const ready = () => {
    const b = board();
    if (!b || !view.checked || view.busy) return false;
    if (b.method === 'sd') return !!view.folder && !!view.fileName;
    return !!tool() && (b.method === 'dfu' || !!view.port);
  };

  function render() {
    const b = board();
    if (!b) return `<p class="bad">${esc(view.error || 'Board-Liste wird geladen …')}</p>`;
    const field = (label, body) => `<div class="form-field"><label>${label}</label>${body}</div>`;
    const choose = (action, text, value) => `<div class="button-row"><button data-action="${action}" ${view.busy ? 'disabled' : ''}>${text}</button><span class="muted" title="${esc(value)}">${esc(value ? base(value) || value : 'nichts gewählt')}</span></div>`;
    const portField = () => field('COM-Port', `<div class="button-row"><select data-flash="port">${ports.length ? ports.map(p => option(p.name, `${p.name} ${p.description}`, p.name === view.port)).join('') : option('', 'kein Port gefunden', true)}</select><button data-action="flash-refresh">Aktualisieren</button></div>`);
    let target = '';
    if (b.method === 'sd') {
      target = field('SD-Karte', choose('flash-folder', 'Ordner wählen …', view.folder))
        + field('Dateiname auf der Karte', `<input data-flash="fileName" value="${esc(view.fileName)}">`)
        + '<p class="muted">Die Datei wird kopiert und zurückgelesen. Das Board spielt sie beim nächsten Einschalten ein. Manche Boards verlangen einen anderen Namen als beim letzten Mal.</p>';
    } else {
      target = field(`Programm ${program()}`, choose('flash-tool', 'Programm wählen …', tool()))
        + `<p class="muted">Simpliy liefert ${program()} nicht mit. Es steckt z. B. in der Arduino-IDE oder in PlatformIO.</p>`;
      if (b.method === 'dfu') target += field('Startadresse (hängt vom Bootloader ab)', `<select data-flash="address">${addresses.map(a => option(a, hex(a), a === view.address)).join('')}</select>`)
        + (view.address === 0x08000000 ? '<p class="bad">0x08000000 überschreibt einen vorhandenen Bootloader.</p>' : '<p class="muted">Board vorher in den DFU-Modus versetzen (BOOT0).</p>');
      else target += portField();
    }
    const checked = view.checked ? `<p class="good">Datei geprüft: ${view.checked.bytes} Bytes${view.checked.reset ? `, Programmstart ${hex(view.checked.reset)}` : ''}.</p>${view.checked.warnings.map(w => `<p class="bad">${esc(w)}</p>`).join('')}` : '';
    return `<div class="firmware-panel">
      ${field('Board', `<select data-flash="board" ${view.busy ? 'disabled' : ''}>${boards.map(x => option(x.id, `${x.name} · .${x.extension}`, x.id === view.board)).join('')}</select>`)}
      ${field(`Firmware (.${b.extension})`, choose('flash-file', 'Datei wählen …', view.file))}
      ${checked}
      ${target}
      <p class="muted">Eine falsche Firmware kann das Board unbrauchbar machen. Nicht während eines Drucks flashen, Strom und USB nicht trennen.</p>
      ${view.error ? `<p class="bad flash-error">${esc(view.error)}</p>` : ''}
      <div class="button-row"><button class="primary" data-action="flash-start" ${ready() ? '' : 'disabled'}>${view.busy ? 'Läuft, bitte warten …' : b.method === 'sd' ? 'Auf SD-Karte schreiben …' : 'Firmware flashen …'}</button></div>
      ${view.log ? `<pre class="flash-log">${esc(view.log)}</pre>` : ''}
    </div>`;
  }

  async function start() {
    const b = board();
    await check();
    if (!ready()) return;
    const where = b.method === 'sd' ? `SD-Karte: ${view.folder} → ${view.fileName}` : b.method === 'dfu' ? `DFU, Startadresse ${hex(view.address)}` : `Port: ${view.port}`;
    const warnings = view.checked.warnings.length ? '\n\n' + view.checked.warnings.join('\n') : '';
    if (!await env.confirm(`Board: ${b.name}\nDatei: ${base(view.file)}\n${where}${warnings}\n\nPasst die Firmware wirklich zu diesem Board?`, {title: 'Firmware flashen?', ok: 'Flashen'})) return;
    const request = {board: view.board, file: view.file, tool: tool() || '', port: view.port, baud: 0, address: view.address, folder: view.folder, fileName: view.fileName, overwrite: false};
    view.busy = true; view.log = ''; view.error = ''; env.rerender();
    try {
      try { view.log = await env.invoke('flash_run', {request}); }
      catch (e) {
        if (String(e) !== 'EXISTS') throw e;
        if (!await env.confirm(`Auf der Karte gibt es „${view.fileName}“ bereits. Ersetzen?`, {title: 'Datei ersetzen?', ok: 'Ersetzen'})) return;
        view.log = await env.invoke('flash_run', {request: {...request, overwrite: true}});
      }
      view.log = 'Fertig.\n' + view.log;
    } catch (e) { view.error = 'Fehlgeschlagen.'; view.log = String(e); }
    finally { view.busy = false; env.rerender(); }
  }

  async function action(name) {
    if (view.busy) return;
    try {
      if (name === 'flash-refresh') return open();
      if (name === 'flash-start') return start();
      if (name === 'flash-file') { const path = await env.invoke('choose_flash_file', {kind: board().extension}); if (path) { view.file = path; view.log = ''; await check(); } }
      if (name === 'flash-tool') { const path = await env.invoke('choose_flash_file', {kind: 'tool'}); if (path) { env.tools()[program()] = path; env.save(); view.error = ''; } }
      if (name === 'flash-folder') { const path = await env.invoke('choose_folder'); if (path) view.folder = path; }
    } catch (e) { view.error = String(e); }
    env.rerender();
  }

  async function change(el) {
    const key = el.dataset.flash;
    if (!key || view.busy) return;
    view[key] = key === 'address' ? Number(el.value) : el.value;
    if (key === 'board') { view.fileName = board()?.fileName || ''; view.log = ''; if (view.file && !view.file.toLowerCase().endsWith('.' + board().extension)) view.file = ''; await check(); }
    env.rerender();
  }

  return {open, render, action, change, busy: () => view.busy};
}
