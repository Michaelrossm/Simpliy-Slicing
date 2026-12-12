// USB-Steuerung in der Oberfläche, gegen eine nachgebildete Rust-Schnittstelle (kein echter Port, kein Drucker).
import test from 'node:test';
import assert from 'node:assert/strict';

const fields = {'#serial-nozzle-target': {value: '215'}, '#serial-bed-target': {value: '60'}, '#serial-port': {value: 'COM9'}, '#serial-baud': {value: '115200'}};
globalThis.document = {querySelector: sel => fields[sel] ?? null, getElementById: () => null};
const {createSerialPanel} = await import('../frontend/ui/serial-panel.js');

function panel(status) {
  const calls = [];
  const invoke = async (name, args) => {
    calls.push([name, args]);
    if (name === 'serial_snapshot' || name === 'serial_connect') return status;
    if (name === 'serial_ports') return [{name: 'COM9', description: 'Test'}];
    return undefined;
  };
  return {calls, ui: createSerialPanel({invoke, rerender() {}, visible: () => false})};
}
const el = data => ({dataset: data});
const sent = calls => calls.filter(([n]) => n === 'serial_control').map(([, a]) => a.control);

test('ohne Verbindung: Steuerung gesperrt, nichts wird gesendet', async () => {
  const {calls, ui} = panel({connected: false, log: []});
  await ui.open();
  assert.match(ui.render(), /<fieldset class="serial-control" disabled>/);
  await ui.action('serial-home', el({axis: 'all'}));
  assert.deepEqual(sent(calls), []);
});

test('verbunden, aber nicht freigegeben: Bewegen und Heizen werden nicht gesendet', async () => {
  const {calls, ui} = panel({connected: true, homed: true, nozzle: 200, log: []});
  await ui.open();
  for (const [a, d] of [['serial-home', {axis: 'all'}], ['serial-jog', {axis: 'X', sign: '+'}], ['serial-heat', {heater: 'nozzle'}], ['serial-motors-off', {}]]) await ui.action(a, el(d));
  assert.deepEqual(sent(calls), []);
  assert.match(ui.render(), /Steuerung ist nicht freigegeben/);
});

test('nach Freigabe: feste Aktionen mit Schrittweite und Solltemperaturen', async () => {
  const {calls, ui} = panel({connected: true, homed: true, nozzle: 200, log: []});
  await ui.open();
  await ui.action('serial-control-toggle', {checked: true});
  await ui.action('serial-jog-step', {value: '1'});
  await ui.action('serial-home', el({axis: 'all'}));
  await ui.action('serial-jog', el({axis: 'X', sign: '-'}));
  await ui.action('serial-jog', el({axis: 'E', sign: '+'}));
  await ui.action('serial-heat', el({heater: 'nozzle'}));
  await ui.action('serial-heat', el({heater: 'bed'}));
  await ui.action('serial-cool', el({}));
  assert.deepEqual(sent(calls), [
    {action: 'home', axis: 'all'}, {action: 'jog', axis: 'X', distance: -1}, {action: 'jog', axis: 'E', distance: 5},
    {action: 'temperature', heater: 'nozzle', target: 215}, {action: 'temperature', heater: 'bed', target: 60}, {action: 'cool'},
  ]);
  const html = ui.render();
  assert.match(html, /data-action="serial-jog" data-axis="X" data-sign="-" +title/, 'Verfahren aktiv nach Referenzfahrt');
});

test('Verfahren ohne Referenzfahrt und Extruder bei kalter Düse sind gesperrt', async () => {
  const {ui} = panel({connected: true, homed: false, nozzle: 25, log: []});
  await ui.open();
  await ui.action('serial-control-toggle', {checked: true});
  const html = ui.render();
  assert.match(html, /data-axis="X" data-sign="\+" disabled/);
  assert.match(html, /data-axis="E" data-sign="\+" disabled/);
});

test('Not-Aus geht auch ohne Freigabe hinaus, Trennen nimmt die Freigabe zurück', async () => {
  const {calls, ui} = panel({connected: true, log: []});
  await ui.open();
  await ui.action('serial-emergency', el({}));
  assert.deepEqual(sent(calls), [{action: 'emergency'}]);
  await ui.action('serial-control-toggle', {checked: true});
  await ui.action('serial-disconnect', el({}));
  await ui.action('serial-home', el({axis: 'all'}));
  assert.equal(sent(calls).length, 1);
});
