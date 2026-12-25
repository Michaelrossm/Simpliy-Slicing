// Zentrale Testumgebung: JavaScript-, Rust-, Engine- und EXE-Tests in einem Lauf, vollständiges Protokoll.
//
// Aufruf:  node tools/run-all-tests.mjs [--nur js,rust,engine,e2e] [--engine <PrusaSlicer.exe>] [--exe <simpliy-slicing.exe>]
//                                       [--bauen] [--keine-uebersprungenen] [--zeitlimit-e2e <Sekunden>] [--zeitlimit-engine <Minuten>] [--engine-filter <Teil des Testnamens>] [--ordner <Protokollordner>]
// Während des Laufs steht der Zwischenstand in <Protokollordner>/zwischenstand.md (Fortschritt auch bei langen Engine-Tests sichtbar).
//
// Regeln (nichts wird beschönigt):
//  * Bestanden gilt nur, wenn der Prozess mit Code 0 endet, mindestens ein Test lief und kein Test fehlgeschlagen ist.
//  * Zeitüberschreitung, Absturz oder fehlende Ergebniszeile = „abgebrochen“ = nicht bestanden.
//  * Übersprungene Tests (z. B. ohne benötigte Eingabedatei) werden einzeln mit Grund aufgeführt; mit --keine-uebersprungenen
//    gilt der Gesamtlauf dann als nicht bestanden.
//  * Rohausgabe jeder Suite steht im Protokollordner (Testprotokolle/<Zeitstempel>/).
// Ausgabe: ergebnis.json, ergebnis.md, je Suite eine .log-Datei. Exit-Code: 0 alles bestanden, 1 Fehler/Abbruch, 2 nur Übersprungenes (mit Option).
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {passendeTests, geaendert} from './passende-tests.mjs';
import {testArbeitsbereich} from './e2e/_arbeitsbereich.mjs';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; };
const flag = name => process.argv.includes(name);
// --passend <Sicherungsordner>: nur die Tests, die zu den seither geänderten Dateien passen (Regel in CLAUDE.md).
const passend = arg('--passend') ? passendeTests(geaendert(projekt, path.resolve(arg('--passend')))) : null;
if (passend) console.log(`Passende Tests: ${passend.arten.join(', ') || 'keine'}; EXE: ${passend.e2e.join(', ') || '–'}; Engine: ${passend.engine.join(', ') || '–'}`);
const auswahl = new Set(passend ? passend.arten : (arg('--nur') || 'js,rust,engine,e2e').split(',').map(s => s.trim()));
const stempel = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const ordner = path.resolve(arg('--ordner') || path.join(projekt, 'Testprotokolle', stempel));
fs.mkdirSync(ordner, {recursive: true});
const exe = path.resolve(arg('--exe') || path.join(projekt, 'src-tauri', 'target', 'release', 'simpliy-slicing.exe'));
const e2eLimit = Number(arg('--zeitlimit-e2e') || 600) * 1000;
const engineLimit = Number(arg('--zeitlimit-engine') || 180) * 60 * 1000; // einzelne Engine-Tests (z. B. alle Herstellerprofile) dauern lange
const tauri = path.join(projekt, 'src-tauri');
const engine = arg('--engine') || process.env.SIMPLIY_TEST_ENGINE || ''; // nie aus dem Benutzerarbeitsbereich

const suiten = [];
const protokoll = (name, text) => fs.writeFileSync(path.join(ordner, `${name}.log`), text);
const sek = ms => (ms / 1000).toFixed(1);

/** Prozess ausführen, Ausgabe sammeln, bei Zeitüberschreitung den ganzen Prozessbaum beenden. */
function lauf(befehl, args, {cwd = projekt, env = {}, limit = 0} = {}) {
  return new Promise(resolve => {
    const start = Date.now();
    const kind = spawn(befehl, args, {cwd, env: {...process.env, ...env}, windowsHide: true});
    let text = '', abgelaufen = false;
    const sammeln = d => { text += d.toString('utf8'); };
    kind.stdout.on('data', sammeln); kind.stderr.on('data', sammeln);
    const uhr = limit ? setTimeout(() => { abgelaufen = true; if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(kind.pid), '/T', '/F'], {stdio: 'ignore'}); else kind.kill('SIGKILL'); }, limit) : null;
    kind.on('error', e => { clearTimeout(uhr); resolve({code: -1, abgelaufen, ms: Date.now() - start, text: text + String(e)}); });
    kind.on('close', code => { clearTimeout(uhr); resolve({code, abgelaufen, ms: Date.now() - start, text}); });
  });
}
const summe = (text, muster) => [...text.matchAll(muster)].reduce((s, m) => s + Number(m[1]), 0);

/** Zwischenstand in eine Datei schreiben (auch bei langen Läufen lesbar). */
function zwischenstand(laeuft = '') {
  const zeilen = suiten.map(x => `${x.status.padEnd(14)} ${x.name} (${sek(x.ms || 0)} s) ${x.detail || ''}`);
  const text = ['Läuft: ' + (laeuft || '–'), 'Stand: ' + new Date().toISOString(), '', ...zeilen, ''].join('\n');
  fs.writeFileSync(path.join(ordner, 'zwischenstand.md'), text);
}
function eintragen(s) {
  suiten.push(s);
  zwischenstand();
  const symbol = {bestanden: 'OK       ', fehlgeschlagen: 'FEHLER   ', abgebrochen: 'ABGEBROCHEN', 'übersprungen': 'ÜBERSPRUNGEN', getrennt: 'GETRENNT   ', abgedeckt: 'ABGEDECKT  '}[s.status] || s.status;
  console.log(`${symbol} ${s.name} (${sek(s.ms || 0)} s) ${s.detail || ''}`);
}

// ---------------------------------------------------------------- JavaScript
if (auswahl.has('js')) {
  const r = await lauf('node', ['--test', 'tests/'], {limit: 20 * 60 * 1000});
  protokoll('js', r.text);
  const zahl = k => summe(r.text, new RegExp(`^ℹ ${k} (\\d+)`, 'gm'));
  const [tests, pass, fail, cancelled, skipped, todo] = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map(zahl);
  const fehler = [...r.text.matchAll(/^✖ (.+?) \(/gm)].map(m => m[1]);
  const ok = r.code === 0 && !r.abgelaufen && tests > 0 && fail === 0 && cancelled === 0;
  eintragen({name: 'JavaScript-Tests', art: 'js', status: r.abgelaufen ? 'abgebrochen' : ok ? 'bestanden' : 'fehlgeschlagen', ms: r.ms,
    zahlen: {tests, bestanden: pass, fehlgeschlagen: fail, abgebrochen: cancelled, uebersprungen: skipped, todo}, fehler: [...new Set(fehler)],
    detail: `${pass}/${tests} bestanden${skipped ? `, ${skipped} übersprungen` : ''}${cancelled ? `, ${cancelled} abgebrochen` : ''}`});
  if (skipped) eintragen({name: 'JavaScript: übersprungene Tests', art: 'js', status: 'übersprungen', ms: 0, detail: `${skipped} Tests (siehe js.log)`});
}

// ---------------------------------------------------------------- Rust (normale Tests)
if (auswahl.has('rust')) {
  const r = await lauf('cargo', ['test', '--release'], {cwd: tauri, limit: 40 * 60 * 1000});
  protokoll('rust', r.text);
  const bestanden = summe(r.text, /^test result: \w+\. (\d+) passed/gm);
  const fehlgeschlagen = summe(r.text, /^test result: \w+\. \d+ passed; (\d+) failed/gm);
  const ignoriert = summe(r.text, /^test result: \w+\. \d+ passed; \d+ failed; (\d+) ignored/gm);
  const fehler = [...r.text.matchAll(/^test (\S+) \.\.\. FAILED/gm)].map(m => m[1]);
  const ok = r.code === 0 && !r.abgelaufen && bestanden > 0 && fehlgeschlagen === 0;
  eintragen({name: 'Rust-Tests (cargo test --release)', art: 'rust', status: r.abgelaufen ? 'abgebrochen' : ok ? 'bestanden' : 'fehlgeschlagen', ms: r.ms,
    zahlen: {bestanden, fehlgeschlagen, ignoriert}, fehler,
    detail: `${bestanden} bestanden, ${fehlgeschlagen} fehlgeschlagen, ${ignoriert} ignoriert (siehe Engine-Tests)`});
}

// ---------------------------------------------------------------- Rust-Engine-Tests (ignorierte Tests mit der echten Engine)
// Benötigte Eingaben je Test. Ohne verfügbare Eingabe wird der Test einzeln als „übersprungen“ mit Grund geführt.
const ENGINE_BEDARF = {
  vendor_profiles_real_engine: ['SIMPLIY_CATALOG'], vendor_multi_tool_real_engine: ['SIMPLIY_CATALOG'],
  vendor_scripts_real_engine: ['SIMPLIY_BAMBU_MATRIX'],
  // Diese Eingaben erzeugt der Testdaten-Generator (supports::job_tests::write_test_inputs) aus der echten Engine und eigenen Netzen:
  real_preview_slice_and_export: ['SIMPLIY_TEST_CONFIG', 'SIMPLIY_TEST_MODEL'], real_binary_preview_export: ['SIMPLIY_TEST_CONFIG', 'SIMPLIY_TEST_MODEL'],
  real_internal_support_preview: ['SIMPLIY_TEST_SUPPORT_JOB', 'SIMPLIY_TEST_SUPPORT_OUTPUT'], mixed_support_binary_is_checked_like_text: ['SIMPLIY_TEST_SUPPORT_JOB_GEMISCHT'], real_gcode_detects_overlap_and_protected_paths: ['SIMPLIY_TEST_SUPPORT_JOB_GEMISCHT'],
  floating_fallback_real_engine: ['SIMPLIY_TEST_SUPPORT_JOB'], rotated_part_floating_is_repaired_real_engine: ['SIMPLIY_TEST_ROTATED_JOB'], wall_corner_is_repaired_real_engine: ['SIMPLIY_TEST_WALL_JOB'], pruned_shared_fan_real_engine: ['SIMPLIY_TEST_SUPPORT_JOB'], contact_speed_real_engine: ['SIMPLIY_TEST_SUPPORT_JOB', 'SIMPLIY_CONTACT_OUT'],
  real_files: ['SIMPLIY_TEST_IMPORT', 'SIMPLIY_TEST_IMPORT_OUT'], real_mesh_kinds: ['SIMPLIY_TEST_STL'],
};
// Echte Tests, deren Eingabe sich nicht ehrlich erzeugen lässt: bleiben „übersprungen“ (zählt nicht als bestanden)
const ENGINE_OHNE = {
};
// Kein Regressionstest: getrennt geführt, weder bestanden noch übersprungen gezählt
const ENGINE_GETRENNT = {
  diagnose_branch_probes: ['Diagnosewerkzeug', 'Ast-Prüfstellen eines aufgezeichneten Auftrags (SIMPLIY_DIAG_JOB, SIMPLIY_DIAG_GCODE)'],
  analyse_floating_in_gcode: ['Diagnosewerkzeug', 'Schwebende Stützbahnen einer G-Code-Datei (SIMPLIY_ANALYSE_GCODE)'],
  bgcode_dump: ['Diagnosewerkzeug', 'Dump einer bgcode-Datei (SIMPLIY_BGCODE_IN)'],
  engine_probe_expressions: ['Diagnosewerkzeug', 'Ausdrücke der Engine abfragen (SIMPLIY_PROBE_RAW)'],
  engine_probe_toolchange: ['Diagnosewerkzeug', 'Werkzeugwechsel abfragen (SIMPLIY_PROBE_TOOLCHANGE)'],
  support_performance_scene: ['Benchmark', 'Stützen-Zeitmessung (braucht große STL SIMPLIY_BENCH_STL; mit --benchmark-stl <Datei> startbar)'],
  adaptive_compare_real_engine: ['Benchmark', 'Vergleich bisheriger/adaptiver Stützengenerator über Modelle, Düsen, Schichthöhen, Material (SIMPLIY_COMPARE_STLS; ca. 2 h)'],
  slice_performance_scene: ['Benchmark', 'Slicing-Zeitmessung (braucht große STL SIMPLIY_BENCH_STL; mit --benchmark-stl <Datei> startbar)'],
  replay_captured_job: ['Diagnosewerkzeug', 'Mitgeschnittenen Auftrag erneut slicen (SIMPLIY_REPLAY_JOB, SIMPLIY_REPLAY_GCODE, SIMPLIY_REPLAY_AT)'],
  write_test_inputs: ['Testdaten-Generator', 'erzeugt die Eingabedateien für andere Engine-Tests (läuft vor ihnen)'],
};
if (auswahl.has('engine')) {
  if (!engine || !fs.existsSync(engine)) {
    eintragen({name: 'Engine-Tests (Rust, ignorierte Tests)', art: 'engine', status: 'fehlgeschlagen', ms: 0, detail: `Engine nicht gefunden: „${engine}“. Mit --engine <Pfad> angeben.`, fehler: ['Engine nicht gefunden']});
  } else {
    const bau = await lauf('cargo', ['test', '--release', '--lib', '--no-run', '--message-format=json'], {cwd: tauri, limit: 30 * 60 * 1000});
    const testExe = [...bau.text.matchAll(/"executable":"([^"]+)"/g)].map(m => JSON.parse(`"${m[1]}"`)).filter(p => /simpliy_slicing_lib-/.test(p)).pop();
    if (bau.code !== 0 || !testExe) {
      protokoll('engine-bau', bau.text);
      eintragen({name: 'Engine-Tests (Rust, ignorierte Tests)', art: 'engine', status: 'fehlgeschlagen', ms: bau.ms, detail: 'Testprogramm konnte nicht gebaut werden (engine-bau.log)', fehler: ['Bau fehlgeschlagen']});
    } else {
      // Eingaben erzeugen
      const eingaben = {SIMPLIY_TEST_ENGINE: engine};
      const katalog = path.join(ordner, 'katalog-aufgeloest.json'), matrix = path.join(ordner, 'bambu-matrix.json');
      const k = await lauf('node', ['tools/resolve-catalog.mjs', katalog, '--nur-voll']); protokoll('eingabe-katalog', k.text);
      if (k.code === 0 && fs.existsSync(katalog)) eingaben.SIMPLIY_CATALOG = katalog;
      const m = await lauf('node', ['tools/bambu-slice-matrix.mjs', matrix]); protokoll('eingabe-matrix', m.text);
      if (m.code === 0 && fs.existsSync(matrix)) eingaben.SIMPLIY_BAMBU_MATRIX = matrix;
      // Testdaten für Tests, die sonst übersprungen würden (aus der echten Engine und eigenen Netzen)
      const daten = path.join(ordner, 'testdaten');
      const gen = await lauf(testExe, ['--ignored', '--exact', 'supports::job_tests::write_test_inputs', '--test-threads=1'], {env: {SIMPLIY_TEST_ENGINE: engine, SIMPLIY_FIXTURE_OUT: daten}, limit: 15 * 60 * 1000});
      protokoll('eingabe-testdaten', gen.text);
      if (gen.code === 0 && fs.existsSync(path.join(daten, 'support-job.json'))) {
        const importOut = path.join(daten, 'import-ausgabe'); fs.mkdirSync(importOut, {recursive: true});
        Object.assign(eingaben, {SIMPLIY_TEST_CONFIG: path.join(daten, 'config.json'), SIMPLIY_TEST_MODEL: path.join(daten, 'cube.stl'),
          SIMPLIY_TEST_SUPPORT_JOB: path.join(daten, 'support-job.json'), SIMPLIY_TEST_SUPPORT_JOB_GEMISCHT: path.join(daten, 'support-job-gemischt.json'), SIMPLIY_TEST_SUPPORT_OUTPUT: path.join(daten, 'support-ausgabe.gcode'), SIMPLIY_CONTACT_OUT: path.join(daten, 'kontakt'),
          SIMPLIY_TEST_IMPORT: path.join(daten, 'import.ini'), SIMPLIY_TEST_IMPORT_OUT: importOut});
      }
      const stuetzenStl = path.join(projekt, 'Sstützen-teststl', 'Stützen.stl');
      if (fs.existsSync(stuetzenStl)) eingaben.SIMPLIY_TEST_STL = stuetzenStl;
      // Mitgeschriebener Auftrag des gedrehten Stützen-Testteils (tools/e2e/stuetzen-gemischt.mjs --drehen 37 --auftrag).
      const gedreht = path.join(projekt, 'Testprotokolle', 'beta', 'dreh-job.json');
      if (fs.existsSync(gedreht)) eingaben.SIMPLIY_TEST_ROTATED_JOB = gedreht;
      if (fs.existsSync(path.join(projekt, 'Testprotokolle', 'beta', 'wand-job.json'))) eingaben.SIMPLIY_TEST_WALL_JOB = path.join(projekt, 'Testprotokolle', 'beta', 'wand-job.json');
      const benchStl = arg('--benchmark-stl');
      if (benchStl && fs.existsSync(benchStl)) eingaben.SIMPLIY_BENCH_STL = path.resolve(benchStl);
      const liste = await lauf(testExe, ['--list', '--ignored']);
      const namen = [...liste.text.matchAll(/^(\S+): test$/gm)].map(x => x[1]);
      const kurz = n => n.split('::').pop();
      const einzel = [];
      let alles = '';
      const filter = arg('--engine-filter');
      for (const voll of namen) {
        const name = kurz(voll);
        if (filter && !voll.includes(filter)) continue;
        if (passend && !passend.engine.some(teil => voll.includes(teil))) continue;
        if (ENGINE_GETRENNT[name]) {
          const [art, was] = ENGINE_GETRENNT[name];
          const benchmarkLaeuft = art === 'Benchmark' && eingaben.SIMPLIY_BENCH_STL;
          if (!benchmarkLaeuft) { einzel.push({name: voll, status: 'getrennt', detail: `${art}: ${was}`}); continue; }
        }
        if (ENGINE_OHNE[name]) { einzel.push({name: voll, status: 'übersprungen', detail: ENGINE_OHNE[name]}); continue; }
        const bedarf = ENGINE_BEDARF[name] || [];
        const fehlt = bedarf.filter(v => !eingaben[v]);
        if (fehlt.length) { einzel.push({name: voll, status: 'fehlgeschlagen', detail: `Eingabe nicht erzeugbar: ${fehlt.join(', ')}`}); continue; }
        console.log(`... läuft: Engine-Test ${voll}`); zwischenstand(`Engine-Test ${voll}`);
        // Die Bambu-Matrix läuft in vier Modi (Standard, Düsenvarianten, Expertenregeln, erste Schicht); alle anderen Tests einmal
        const varianten = name === 'vendor_scripts_real_engine'
          ? [['', null], ['Düsenvarianten', '--duesen'], ['Expertenregeln', '--experte'], ['Erste Schicht', '--erste-schicht']]
          : [['', null]];
        for (const [titel, schalter] of varianten) {
          const umgebung = {...eingaben};
          if (name === 'mixed_support_binary_is_checked_like_text' || name === 'real_gcode_detects_overlap_and_protected_paths') umgebung.SIMPLIY_TEST_SUPPORT_JOB = eingaben.SIMPLIY_TEST_SUPPORT_JOB_GEMISCHT;
          if (schalter) {
            const datei = path.join(ordner, `bambu-matrix-${schalter.replace(/^--/, '')}.json`);
            const g = await lauf('node', ['tools/bambu-slice-matrix.mjs', datei, schalter]); protokoll(`eingabe-matrix-${schalter.replace(/^--/, '')}`, g.text);
            if (g.code !== 0 || !fs.existsSync(datei)) { eintragen({name: `Engine-Test ${voll} [${titel}]`, art: 'engine', status: 'fehlgeschlagen', ms: 0, detail: 'Matrix nicht erzeugbar', fehler: ['Matrix nicht erzeugbar']}); continue; }
            umgebung.SIMPLIY_BAMBU_MATRIX = datei;
          }
          const anzeige = `${voll}${titel ? ` [${titel}]` : ''}`;
          console.log(`... läuft: Engine-Test ${anzeige}`); zwischenstand(`Engine-Test ${anzeige}`);
          const r = await lauf(testExe, ['--ignored', '--exact', voll, '--test-threads=1'], {env: umgebung, limit: engineLimit});
          alles += `\n===== ${anzeige} (code ${r.code}, ${sek(r.ms)} s)\n${r.text}`;
          let ok = r.code === 0 && !r.abgelaufen && /test result: ok\. 1 passed/.test(r.text);
          let meldung = (/panicked at[^\n]*\n([^\n]*)/.exec(r.text) || [])[1] || '';
          if (ok && name === 'real_files') {
            // real_files schreibt je Importdatei eine Antwort (<n>.json) und prüft selbst nichts: Fehlerantworten und fehlende Antworten gelten als Fehlschlag
            const dir = umgebung.SIMPLIY_TEST_IMPORT_OUT;
            const antworten = (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')) : []).map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
            const fehler = antworten.filter(a => a.error);
            if (!antworten.length || fehler.length) { ok = false; meldung = antworten.length ? `Importantwort mit Fehler: ${fehler[0].error}` : 'keine Importantwort geschrieben'; }
          }
          const e = {name: anzeige, status: r.abgelaufen ? 'abgebrochen' : ok ? 'bestanden' : 'fehlgeschlagen', ms: r.ms, detail: ok ? '' : meldung.slice(0, 240)};
          eintragen({name: `Engine-Test ${e.name}`, art: 'engine', status: e.status, ms: e.ms, detail: e.detail, fehler: e.status === 'fehlgeschlagen' || e.status === 'abgebrochen' ? [e.detail] : []});
        }
      }
      protokoll('engine', alles);
      // Eingeschränkte Profile (Bambu-Vorschau): nicht in den Profiltests der Engine, deshalb einzeln und mit Grund aufgeführt (nicht als bestanden gewertet)
      const matrixOk = suiten.find(x => x.name === 'Engine-Test engine::neutral_tests::vendor_scripts_real_engine')?.status === 'bestanden';
      const auditOk = suiten.find(x => x.name === 'JavaScript-Tests')?.status === 'bestanden';
      const matrixIds = new Set(JSON.parse(fs.readFileSync(matrix, 'utf8')).map(c => c.id));
      for (const entry of JSON.parse(fs.readFileSync(path.join(projekt, 'frontend', 'printer-catalog.json'), 'utf8')).filter(e => e.compat?.level === 'eingeschraenkt')) {
        // „abgedeckt“ = nicht selbst als Profiltest gelaufen, aber durch einen anderen Test dieses Laufs geprüft, der bestanden hat; sonst „übersprungen“
        const matrixProfil = matrixIds.has(entry.id);
        const gedeckt = matrixProfil ? matrixOk : auditOk;
        einzel.push({name: `Profil ${entry.id} (eingeschränkt)`, status: gedeckt ? 'abgedeckt' : 'übersprungen', ms: 0,
          detail: matrixProfil ? `nicht in den Profiltests; Engine-Prüfung über die Bambu-Matrix (vendor_scripts_real_engine): ${matrixOk ? 'bestanden' : 'NICHT bestanden/nicht gelaufen'}` : `Flavor „${entry.flavor}“, reine Vorschau ohne Druck; Datenprüfung tests/vendor-catalog-audit.test.mjs (JavaScript-Tests): ${auditOk ? 'bestanden' : 'NICHT bestanden/nicht gelaufen'}`});
      }
      for (const e of einzel) eintragen({name: `Engine-Test ${e.name}`, art: 'engine', status: e.status, ms: e.ms || 0, detail: e.detail, fehler: e.status === 'fehlgeschlagen' || e.status === 'abgebrochen' ? [e.detail] : []});
    }
  }
}

// ---------------------------------------------------------------- EXE-Tests mit der echten Engine
const E2E = [
  ['prozessauswahl', []], ['tooltips', []], ['vorschau-usb', []], ['bambu-drucker', []], ['expert-regeln', []], ['duese-linienbreite', []], ['duese-regeln', []],
  ['gcode-oeffnen', []], ['gcode-editor', []], ['coasting', []], ['beta-einstellungen', []], ['engine-schema', []], ['dimension', []], ['zonen-mehrere-modelle', []],
  ['prozess-kollision', ['--szenario', 'hoch']], ['prozess-kollision', ['--szenario', 'eng']], ['prozess-kollision', ['--szenario', 'zone']],
  ['druckreihenfolge', ['--ui', '--reihe', 'AB']], ['druckreihenfolge', ['--reihe', 'BA']],
  ['kollision-bahnen', ['--szenario', 'ok']], ['kollision-bahnen', ['--szenario', 'brim']], ['kollision-bahnen', ['--szenario', 'xy']],
  ['zonen-ueberlappung', []], ['kugel-schichten', ['--szenario', 'echt']], ['kugel-schichten', ['--szenario', 'klein']],
  ['auswahl-wiederherstellung', []], ['transform-typ', []], ['pa-druckbett', []], ['duese-werte', []], ['duese-ableitung', []], ['stuetzen-gemischt', []], ['stuetzen-gemischt', ['--skala', '50']], ['stuetzen-gemischt', ['--skala', '50', '--drehen', '37']], ['stuetzen-gemischt', ['--skala', '50', '--drehen', '37', '--knotenblech']], ['stuetzen-gemischt', ['--skala', '50', '--knotenblech']], ['stuetzen-manuell-auto', []], ['stuetzen-fensterbreite', []], ['slice-abbruch', []], ['freigabe', []], ['start-warnungen', []], ['projekt-ablauf', []], ['profilwechsel', []],
];
if (auswahl.has('e2e')) {
  if (flag('--bauen')) { const b = await lauf('cargo', ['build', '--release'], {cwd: tauri, limit: 30 * 60 * 1000}); protokoll('bau', b.text); if (b.code !== 0) eintragen({name: 'Release-Build', art: 'e2e', status: 'fehlgeschlagen', ms: b.ms, detail: 'cargo build --release (bau.log)', fehler: ['Bau fehlgeschlagen']}); }
  if (!fs.existsSync(exe)) {
    eintragen({name: 'EXE-Tests', art: 'e2e', status: 'fehlgeschlagen', ms: 0, detail: `EXE fehlt: ${exe} (cargo build --release oder --bauen)`, fehler: ['EXE fehlt']});
  } else {
    if (engine) process.env.SIMPLIY_TEST_ENGINE = engine; // der erzeugte Testarbeitsbereich braucht die Engine aus --engine
    // Neutraler, erzeugter Testarbeitsbereich (tools/e2e/_arbeitsbereich.mjs) oder die mit --arbeitsbereich genannte Datei. Nie der echte.
    const vorlage = testArbeitsbereich(arg('--arbeitsbereich') ? path.resolve(arg('--arbeitsbereich')) : null);
    const heim = fs.mkdtempSync(path.join(os.tmpdir(), 'st-'));
    fs.mkdirSync(path.join(heim, 'SimpliySlicing'), {recursive: true});
    fs.copyFileSync(vorlage, path.join(heim, 'SimpliySlicing', 'workspace.json'));
    const umgebungE2e = {APPDATA: heim, npm_config_prefix: path.join(process.env.APPDATA || '', 'npm'), SIMPLIY_TEST_ENGINE: engine || ''};
    console.log(`GUI-Tests mit Testarbeitsbereich: ${arg('--arbeitsbereich') ? vorlage : 'neutral erzeugt'}`);
    for (const [skript, zusatz] of E2E.filter(([skript]) => !passend || passend.e2e.includes(skript))) {
      const name = [skript, ...zusatz].join(' ');
      console.log(`... läuft: EXE-Test ${name}`); zwischenstand(`EXE-Test ${name}`);
      const r = await lauf('node', [`tools/e2e/${skript}.mjs`, '--exe', exe, ...zusatz], {limit: e2eLimit, env: umgebungE2e});
      protokoll(`e2e-${name.replace(/[^a-z0-9]+/gi, '_')}`, r.text);
      const z = /(\d+) von (\d+) Prüfungen bestanden/.exec(r.text);
      const [n, m] = z ? [Number(z[1]), Number(z[2])] : [0, 0];
      const fehler = [...r.text.matchAll(/^FEHLER (.*)$/gm)].map(x => x[1].slice(0, 240));
      const ok = r.code === 0 && !r.abgelaufen && m > 0 && n === m && fehler.length === 0;
      eintragen({name: `EXE-Test ${name}`, art: 'e2e', status: r.abgelaufen ? 'abgebrochen' : ok ? 'bestanden' : 'fehlgeschlagen', ms: r.ms,
        zahlen: {bestanden: n, gesamt: m}, fehler: ok ? [] : (fehler.length ? fehler : [z ? `${n}/${m}, Exit-Code ${r.code}` : `keine Ergebniszeile, Exit-Code ${r.code}`]),
        detail: z ? `${n}/${m} Prüfungen` : 'keine Ergebniszeile'});
    }
  }
}

// ---------------------------------------------------------------- Ergebnis
const zaehl = s => suiten.filter(x => x.status === s).length;
const schlecht = suiten.filter(x => x.status === 'fehlgeschlagen' || x.status === 'abgebrochen');
const uebersprungen = suiten.filter(x => x.status === 'übersprungen');
const getrennt = suiten.filter(x => x.status === 'getrennt');
const abgedeckt = suiten.filter(x => x.status === 'abgedeckt');
const gesamt = {zeitpunkt: new Date().toISOString(), rechner: `${os.type()} ${os.release()}`, node: process.version, engine, exe,
  bestanden: zaehl('bestanden'), fehlgeschlagen: zaehl('fehlgeschlagen'), abgebrochen: zaehl('abgebrochen'), uebersprungen: uebersprungen.length, abgedeckt: abgedeckt.length, getrennt: getrennt.length,
  dauerSekunden: Number(sek(suiten.reduce((s, x) => s + (x.ms || 0), 0)))};
fs.writeFileSync(path.join(ordner, 'ergebnis.json'), JSON.stringify({gesamt, suiten}, null, 2));
const md = [`# Testprotokoll ${stempel}`, '',
  `Ergebnis: **${schlecht.length ? 'NICHT BESTANDEN' : 'bestanden'}** – ${gesamt.bestanden} bestanden, ${gesamt.fehlgeschlagen} fehlgeschlagen, ${gesamt.abgebrochen} abgebrochen, ${gesamt.uebersprungen} übersprungen, ${gesamt.abgedeckt} abgedeckt durch andere bestandene Tests, ${gesamt.getrennt} getrennt geführt (Diagnosewerkzeuge, Benchmarks, Testdaten-Generator). Gesamtdauer ${gesamt.dauerSekunden} s.`, '',
  `Rechner: ${gesamt.rechner}, Node ${gesamt.node}. Engine: ${engine || '–'}.`, '',
  '| Status | Test | Dauer (s) | Einzelheit |', '|---|---|---|---|',
  ...suiten.map(s => `| ${s.status} | ${s.name} | ${sek(s.ms || 0)} | ${(s.detail || '').replace(/\|/g, '/').replace(/\n/g, ' ')} |`), ''];
if (schlecht.length) { md.push('## Fehlgeschlagen oder abgebrochen', ''); for (const s of schlecht) { md.push(`- **${s.name}** (${s.status}): ${(s.fehler || []).join('; ') || s.detail}`); } md.push(''); }
if (uebersprungen.length) { md.push('## Übersprungen (nicht als bestanden gewertet)', ''); for (const s of uebersprungen) md.push(`- ${s.name}: ${s.detail}`); md.push(''); }
if (abgedeckt.length) { md.push('## Abgedeckt (nicht selbst gelaufen, aber durch einen bestandenen anderen Test geprüft; nicht als bestanden gezählt)', ''); for (const s of abgedeckt) md.push(`- ${s.name}: ${s.detail}`); md.push(''); }
if (getrennt.length) { md.push('## Getrennt geführt (kein Regressionstest, nicht mitgezählt)', ''); for (const s of getrennt) md.push(`- ${s.name}: ${s.detail}`); md.push(''); }
fs.writeFileSync(path.join(ordner, 'ergebnis.md'), md.join('\n'));
console.log(`\n${schlecht.length ? 'NICHT BESTANDEN' : 'BESTANDEN'}: ${gesamt.bestanden} bestanden, ${gesamt.fehlgeschlagen} fehlgeschlagen, ${gesamt.abgebrochen} abgebrochen, ${gesamt.uebersprungen} übersprungen, ${gesamt.abgedeckt} abgedeckt, ${gesamt.getrennt} getrennt (${gesamt.dauerSekunden} s)`);
console.log(`Protokoll: ${ordner}`);
process.exit(schlecht.length ? 1 : (flag('--keine-uebersprungenen') && uebersprungen.length ? 2 : 0));
