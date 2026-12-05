// Einstellungen → Erweiterungen. Nur Oberfläche: Prüfung, Speicherung und Berechtigungen liegen in Rust (plugins.rs).
// Alles aus einem Paket ist Text und wird als Text gezeigt.
import {gcodeReport} from '../core/plugin-report.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
export const PERMISSION_TEXT = {
  'gcode.read': 'G-Code-Vorschau lesen (keine Änderung)',
  'calibration.templates': 'Vorlagen für den Kalibrierdialog bereitstellen',
  'profiles.materials': 'Materialvorschläge bereitstellen (Übernahme nur durch dich)',
  network: 'Netzwerkzugriff', externalTools: 'Externe Programme', 'firmware.flash': 'Firmware flashen', 'gcode.write': 'G-Code verändern',
};
const permissionList = list => list?.length ? `<ul>${list.map(p => `<li>${esc(PERMISSION_TEXT[p] || p)} <span class="muted">(${esc(p)})</span></li>`).join('')}</ul>` : '<p class="muted">Keine besonderen Berechtigungen.</p>';

/** env: {invoke, confirm, rerender, preview(), applyTemplate(template), addMaterial(material)} */
export function createPluginPanel(env) {
  let data = null, view = null, error = '', message = '', busy = false;

  async function load() {
    try { data = await env.invoke('plugins_list'); error = ''; }
    catch (e) { data = null; error = String(e); }
  }
  async function open() { view = null; message = ''; await load(); env.rerender(); }
  const plugin = id => data?.plugins.find(p => p.id === id);

  function card(p) {
    const on = p.status === 'aktiviert';
    const button = (action, label, extra = '') => `<button data-action="plugin-${action}" data-id="${esc(p.id)}" ${extra}>${label}</button>`;
    const menu = p.enabled ? (p.contributes?.menu || []).map(m => button('view', esc(m.title), `data-view="${esc(m.view)}" class="primary"`)).join('') : '';
    return `<article class="plugin-card ${esc(p.status)}"><header><strong>${esc(p.name || p.id)}</strong> <span class="muted">${esc(p.version)} · ${esc(p.author || 'unbekannt')}</span><span class="plugin-state">${esc(p.status)}</span></header>
      <p>${esc(p.description || '')}</p>
      ${(p.errors || []).map(x => `<p class="bad">${esc(x)}</p>`).join('')}
      <details><summary>Berechtigungen</summary>${permissionList(p.permissions)}</details>
      <div class="button-row">${menu}
        ${on ? button('disable', 'Deaktivieren') : button('enable', 'Aktivieren', p.status === 'inkompatibel' || p.status === 'fehlerhaft' || data.safeMode ? 'disabled' : '')}
        ${p.enabled && p.settingsSchema ? button('configure', 'Einstellungen') : ''}
        ${button('update', 'Aktualisieren …')}
        ${p.previous ? button('rollback', `Zurück zu ${esc(p.previous)}`) : ''}
        ${button('remove', 'Deinstallieren')}</div></article>`;
  }

  function settingsForm(p) {
    const rows = (p.settingsSchema || []).map(s => {
      const value = p.settings?.[s.key];
      const input = s.type === 'bool'
        ? `<input type="checkbox" data-plugin-setting="${esc(s.key)}" data-id="${esc(p.id)}" data-kind="bool" ${value ? 'checked' : ''}>`
        : `<input ${s.type === 'number' ? 'type="number" step="any"' : ''} data-plugin-setting="${esc(s.key)}" data-id="${esc(p.id)}" data-kind="${esc(s.type)}" value="${esc(value)}">`;
      return `<div class="form-field"><label>${esc(s.label)}</label>${input}</div>`;
    }).join('');
    return `${rows}<div class="button-row"><button data-action="plugin-export" data-id="${esc(p.id)}">Einstellungen exportieren …</button><button data-action="plugin-import" data-id="${esc(p.id)}">Einstellungen importieren …</button></div>`;
  }

  function block(p, b) {
    if (b.type === 'text') return `<p>${esc(b.text)}</p>`;
    if (b.type === 'settings') return settingsForm(p);
    if (b.type === 'templates') return (p.contributes.calibrationTemplates || []).map((t, i) => `<div class="plugin-item"><div><strong>${esc(t.name)}</strong><span class="muted">${esc(t.description || '')}</span></div><button data-action="plugin-template" data-id="${esc(p.id)}" data-index="${i}">In Kalibrierung übernehmen</button></div>`).join('');
    if (b.type === 'materials') return (p.contributes.materials || []).map((m, i) => `<div class="plugin-item"><div><strong>${esc(m.name)}</strong></div><button data-action="plugin-material" data-id="${esc(p.id)}" data-index="${i}">Als eigenes Material übernehmen</button></div>`).join('');
    if (b.type === 'gcodeReport') {
      const report = gcodeReport(env.preview(), b.metrics, p.settings);
      if (!report) return '<p class="bad">Keine G-Code-Vorschau geladen. Bitte zuerst slicen oder eine G-Code-Datei öffnen.</p>';
      return `<table class="plugin-table">${report.rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`
        + report.tables.map(t => `<h4>${esc(t.title)}</h4><table class="plugin-table"><tr>${t.head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>${t.rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`).join('');
    }
    return '';
  }

  /** Ein Fehler in einer Erweiterung bleibt in ihrem Fenster. */
  function renderView() {
    try {
      const p = plugin(view.id);
      if (!p?.enabled) throw Error('Erweiterung ist nicht aktiv.');
      const page = view.page === null ? {title: 'Einstellungen', blocks: [{type: 'settings'}]} : p.contributes.views.find(v => v.id === view.page);
      return `<div class="button-row"><button data-action="plugin-back">← Zurück zur Liste</button></div><h3>${esc(page.title)} <span class="muted">${esc(p.name)}</span></h3>${page.blocks.map(b => block(p, b)).join('')}`;
    } catch (e) {
      return `<div class="button-row"><button data-action="plugin-back">← Zurück zur Liste</button></div><p class="bad">Diese Erweiterung meldet einen Fehler: ${esc(e.message || e)}</p>`;
    }
  }

  function render() {
    if (!data) return `<p class="${error ? 'bad' : 'muted'}">${esc(error || 'Erweiterungen werden geladen …')}</p>`;
    const note = (error ? `<p class="bad plugin-error">${esc(error)}</p>` : '') + (message ? `<p class="good">${esc(message)}</p>` : '');
    if (view) return `<div class="plugins">${note}${renderView()}</div>`;
    return `<div class="plugins">${note}
      ${data.safeMode ? '<p class="bad">Sicherer Start: Alle Erweiterungen sind in diesem Programmlauf abgeschaltet.</p>' : ''}
      <div class="button-row"><button class="primary" data-action="plugin-install">Plugin installieren …</button><button data-action="plugin-off" ${data.plugins.some(p => p.status === 'aktiviert') ? '' : 'disabled'}>Alle deaktivieren</button></div>
      ${data.plugins.map(card).join('') || '<p class="muted">Keine Erweiterungen installiert. Simpliy funktioniert vollständig ohne.</p>'}
      <p class="muted">Erweiterungen enthalten nur Beschreibungen, keine Programme. Plugin-API ${esc(data.apiVersion)} · Ordner: ${esc(data.folder)} · Start ohne Erweiterungen: <code>--ohne-plugins</code></p></div>`;
  }

  async function install() {
    const path = await env.invoke('choose_plugin_file', {settings: false});
    if (!path) return;
    const info = await env.invoke('plugin_inspect', {path});
    const text = `${info.name} ${info.version} von ${info.author}\n\n${info.description}\n\nBerechtigungen: ${info.permissions.map(p => PERMISSION_TEXT[p] || p).join('; ') || 'keine'}`
      + (info.installed ? `\n\nInstalliert ist ${info.installed}. Diese Version bleibt für die Rückkehr erhalten.` : '')
      + (info.errors.length ? `\n\nNicht kompatibel: ${info.errors.join(' ')}` : '');
    if (!await env.confirm(text, {title: info.installed ? 'Erweiterung aktualisieren?' : 'Erweiterung installieren?', ok: 'Installieren'})) return;
    await env.invoke('plugin_install', {path, digest: info.digest});
    message = `${info.name} ${info.version} installiert. Aktivieren musst du sie selbst.`;
  }

  const actions = {
    install, update: install,
    async enable(d) {
      const p = plugin(d.id);
      const list = p.permissions.map(x => '• ' + (PERMISSION_TEXT[x] || x)).join('\n') || 'keine';
      if (!await env.confirm(`„${p.name}“ erhält folgende Berechtigungen:\n\n${list}`, {title: 'Erweiterung aktivieren?', ok: 'Erlauben und aktivieren'})) return;
      await env.invoke('plugin_enable', {id: d.id, enabled: true, granted: p.permissions});
    },
    disable: d => env.invoke('plugin_enable', {id: d.id, enabled: false, granted: []}),
    off: () => env.invoke('plugins_disable_all'),
    rollback: d => env.invoke('plugin_rollback', {id: d.id}),
    async remove(d) {
      if (!await env.confirm(`„${plugin(d.id)?.name || d.id}“ mit allen Versionen und Einstellungen entfernen?`, {title: 'Erweiterung deinstallieren?', ok: 'Entfernen'})) return;
      await env.invoke('plugin_remove', {id: d.id});
    },
    view: d => { view = {id: d.id, page: d.view}; },
    configure: d => { view = {id: d.id, page: null}; },
    back: () => { view = null; },
    async export(d) {
      const path = await env.invoke('choose_output', {name: `${d.id}-einstellungen`, extension: 'json'});
      if (path) { await env.invoke('plugin_export_settings', {id: d.id, path}); message = `Gespeichert: ${path}`; }
    },
    async import(d) {
      const path = await env.invoke('choose_plugin_file', {settings: true});
      if (path) { await env.invoke('plugin_import_settings', {id: d.id, path}); message = 'Einstellungen übernommen.'; }
    },
    template: d => env.applyTemplate(plugin(d.id).contributes.calibrationTemplates[Number(d.index)]),
    material: d => { message = env.addMaterial(plugin(d.id).contributes.materials[Number(d.index)]); },
  };

  async function run(work) {
    if (busy) return;
    busy = true; error = ''; message = '';
    try { await work(); }
    catch (e) { error = String(e.message || e); }
    const keep = error;
    await load();
    error = keep || error;
    busy = false;
    env.rerender();
  }
  const action = (name, el) => { const key = name.slice('plugin-'.length); return Object.hasOwn(actions, key) ? run(() => actions[key](el.dataset || {})) : null; };
  const change = el => run(() => {
    const kind = el.dataset.kind;
    const value = kind === 'bool' ? el.checked : kind === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value;
    return env.invoke('plugin_settings', {id: el.dataset.id, values: {[el.dataset.pluginSetting]: value}});
  });

  return {open, render, action, change};
}
