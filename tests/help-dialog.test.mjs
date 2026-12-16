import test from 'node:test';
import assert from 'node:assert/strict';
import {renderHelp, renderEngine, fmtMB} from '../frontend/ui/help-dialog.js';
import {shell} from '../frontend/ui/dialog-shell.js';

const base = {state: {ui: {}, engine_path: 'C:/x/PrusaSlicer.exe'}, legal: {version: '9.9', license: 'L', notices: 'N', inventory: 'I'}, updateInfo: null, engineList: null, busy: ''};

test('Hilfe: jeder Reiter rendert und maskiert Eingaben', () => {
  const tabs = {usage: /Tastenkürzel/, about: /Version 9\.9/, updates: /Nach Updates suchen/, engine: /PrusaSlicer\.exe/, licenses: /Wird geladen|<pre class="legal">/};
  for (const [helpTab, expected] of Object.entries(tabs)) {
    const html = renderHelp({...base, helpTab});
    assert.match(html, expected, helpTab);
    assert.match(html, /data-action="help-tab"/);
  }
  const bad = renderHelp({...base, helpTab: 'engine', state: {ui: {}, engine_path: '<script>x</script>'}});
  assert.ok(!bad.includes('<script>x</script>'));
});

test('Hilfe: Updateanzeige und Engineliste', () => {
  const html = renderHelp({...base, helpTab: 'updates', updateInfo: {configured: true, current: '1', latest: '2', channel: 'alpha', newer: true, asset: {name: 'a.zip', size: 3145728}}});
  assert.match(html, /a\.zip herunterladen \(3 MB\)/);
  const engines = renderHelp({...base, helpTab: 'engine', engineList: {tested: '3.0.0-alpha15', releases: [{version: '3.0.0-alpha15', tested: true, installed: true, path: 'C:/x/PrusaSlicer.exe', size: 1048576, url: 'u', published: '2026-11-01'}]}});
  assert.match(engines, /aktiv/);
  assert.equal(fmtMB(1048576), '1 MB');
});

test('Dialograhmen: Titel, Fuß und Schließen', () => {
  const html = shell('Titel', 'Unter', '<p>x</p>', '<button>Ok</button>');
  assert.match(html, /<h2>Titel<\/h2>/);
  assert.match(html, /<button>Ok<\/button>/);
  assert.match(html, /data-action="close-modal"/);
  assert.doesNotMatch(shell('T', 'U', '', '', false), /class="primary" data-action="close-modal"/);
  assert.match(renderEngine({state: {engine_path: ''}}), /data-action="detect-engine"/);
});
