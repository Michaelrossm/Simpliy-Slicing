// Bedienung der Düsenwerte im Prozessdialog. Gespeichert wird im Drucker.
import {baseSet, setNozzleValue, setNozzleOffset, resetNozzle, applyNozzleSet, explainNozzle, nozzleStepOf} from '../core/nozzle-sets.js';
import {originalNozzle} from '../core/nozzle-derive.js';
import {limitAuto, minAutoTemp} from '../core/auto-limits.js';
import {withOffsets, withAutoWidth} from '../core/profiles.js';
import {prusaEntry} from '../core/bed-match.js';
import {NOZZLE_SIZES} from '../core/profiles.js';

const first = v => Number(String(Array.isArray(v) ? v[0] : v ?? '').split(/[;,]/)[0]);

/** env: {processes(), ui(), printerOf(proc), proc(), values(proc), catalog(), defaults(), presets(), render, update, notify} */
export function createNozzleValues(env) {
  let rulesOpen = false;
  let viewed = null; // {printer, size}: angesehene Düse, sonst die des Prozesses

  const sizeOf = (values, printer) => first(values?.nozzle_diameter) || first(printer?.settings?.nozzle_diameter) || 0.4;
  const entryOf = printer => prusaEntry(printer, env.catalog());

  /** Originaldüse des Druckers: eigene Wahl, sonst nach Katalog und den Prozessen dieses Druckers. */
  const originalOf = printer => originalNozzle(printer, env.catalog().find(e => e.id === printer?.catalog_id), env.processes().filter(p => env.printerOf(p)?.id === printer?.id).map(p => first(p.values?.nozzle_diameter)));

  function context(proc) {
    const printer = proc && env.printerOf(proc);
    if (!printer) return null;
    const values = {...(printer.settings || {}), ...env.values(proc)};
    const current = sizeOf(values, printer);
    const size = viewed?.printer === printer.id ? viewed.size : current;
    const entry = entryOf(printer), defaults = env.defaults();
    const sizes = [...new Set([...NOZZLE_SIZES, ...env.presets().map(p => first(p.values?.nozzle_diameter)).filter(n => n > 0), current])].sort((a, b) => a - b);
    const original = originalOf(printer);
    // Grundwerte so, wie sie ohne Düse gedruckt würden (mit automatischer Linienbreite, falls an).
    const {found, rows} = explainNozzle(withAutoWidth(values), proc, printer, defaults, entry, size, original);
    const changed = !!(printer.nozzle_offsets?.[String(size)] || printer.nozzle_sets?.[String(size)]);
    return {rulesOpen, rows, changed, originalSize: original, originalChosen: Number(printer.original_nozzle) || 0, automatic: originalOf({...printer, original_nozzle: undefined}), derived: found.derived, printer: printer.name, size, current, sizes, auto: printer.nozzle_auto !== false, isOriginal: !!found.original, own: printer.nozzle_sets?.[String(size)] || {},
      source: defaults?.[entry?.id]?.source || 'Herstellerprofilen'};
  }

  /** Was die Düse in den übrigen Reitern verändert: Schlüssel -> {base, result}. */
  function effects(proc) {
    const printer = proc && env.printerOf(proc);
    if (!printer || printer.nozzle_auto === false) return new Map();
    const values = {...(printer.settings || {}), ...env.values(proc)};
    const {rows} = explainNozzle(withAutoWidth(values), proc, printer, env.defaults(), entryOf(printer), sizeOf(values, printer), originalOf(printer));
    return new Map(Object.entries(rows).filter(([, r]) => JSON.stringify(r.result) !== JSON.stringify(r.base)).map(([key, r]) => [key, r]));
  }

  /** Prozesswerte mit den Düsenwerten des Druckers (nur wenn dort eingeschaltet). */
  function apply(values, proc) {
    const printer = env.printerOf(proc);
    return applyNozzleSet(values, proc, printer, env.defaults(), entryOf(printer), sizeOf(values, printer), printer && originalOf(printer));
  }

  /** Werte fürs Slicen: Düsenwerte, Offsets und Farbe, am Ende die Untergrenzen für Auto-Konfigurationen. */
  function slicing(values, proc, ...offsetArgs) {
    return limitAuto(values, withOffsets(apply(values, proc), proc, ...offsetArgs), proc, minTemp(), env.materialTemp?.(proc));
  }
  const minTemp = () => minAutoTemp(env.ui().min_auto_temp);

  function change(el) {
    const d = el.dataset || {};
    if (d.minAutoTemp !== undefined) {
      const n = Number(String(el.value).replace(',', '.'));
      if (String(el.value).trim() === '' || !(n >= 0 && n <= 500)) env.notify('Bitte eine Temperatur zwischen 0 und 500 °C eingeben.', true);
      else env.ui().min_auto_temp = n;
      env.update();
      return true;
    }
    if (d.field === 'nozzle-original') {
      const printer = env.printerOf(env.proc());
      if (Number(el.value) > 0) printer.original_nozzle = Number(el.value);
      else delete printer.original_nozzle;
      env.update();
      return true;
    }
    if (d.field !== 'nozzle-size' && d.nozzleKey === undefined && d.nozzleFlag === undefined && d.nozzleAuto === undefined) return false;
    const proc = env.proc(), printer = env.printerOf(proc);
    if (d.field === 'nozzle-size') {
      viewed = {printer: printer.id, size: Number(el.value)};
      env.render();
    } else if (d.nozzleAuto !== undefined) {
      printer.nozzle_auto = el.checked;
      env.update();
    } else if (d.nozzleFlag !== undefined) {
      setNozzleValue(printer, {}, context(proc).size, d.nozzleFlag, el.value);
      env.update();
    } else {
      if (!setNozzleOffset(printer, context(proc).size, d.nozzleKey, el.value, nozzleStepOf(context(proc).rows[d.nozzleKey]) ?? 0)) env.notify('Bitte eine Abweichung eingeben, z. B. +0,05 oder -5.', true);
      env.update();
    }
    return true;
  }

  const actions = {
    'nozzle-rules-toggle'() {
      rulesOpen = !rulesOpen;
      env.render();
    },
    'nozzle-values-reset'() {
      const proc = env.proc();
      resetNozzle(env.printerOf(proc), context(proc).size);
      env.update();
    },
  };

  return {context, effects, apply, slicing, minTemp, change, actions};
}
