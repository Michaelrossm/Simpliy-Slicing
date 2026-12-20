// Release-Vorbereitung: Drittanbieterliste erzeugen, Lizenzen prüfen, Quellcode-Vollständigkeit prüfen.
//   node tools/release-check.mjs [--liste] [--export <leerer Ordner>]
// --liste schreibt legal/KOMPONENTEN.md neu. --export kopiert genau den Quellstand, der zum Build gehört (für einen Probebau).
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lies = datei => fs.readFileSync(path.join(projekt, datei), 'utf8');
const run = (befehl, args, cwd = projekt) => execFileSync(befehl, args, {cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});

/** Lizenzen, die sich mit AGPL-3.0 vertragen. Bei „A OR B“ reicht eine, bei „A AND B“ müssen alle passen. */
const VERTRAEGLICH = new Set(['MIT', 'MIT-0', 'Apache-2.0', 'Apache-2.0 WITH LLVM-exception', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Zlib', '0BSD', 'Unlicense', 'CC0-1.0',
  'MPL-2.0', 'Unicode-3.0', 'CDLA-Permissive-2.0', 'BSL-1.0', 'LGPL-2.1-or-later', 'AGPL-3.0-or-later', 'GPL-3.0-or-later']);
export function vertraeglich(ausdruck) {
  const text = String(ausdruck || '').replace(/\//g, ' OR ').trim();
  if (!text) return false;
  const und = text.replace(/\(([^()]*)\)/g, (_, inner) => (vertraeglich(inner) ? 'MIT' : 'unbekannt'));
  return und.split(/\s+AND\s+/).every(teil => teil.split(/\s+OR\s+/).some(l => VERTRAEGLICH.has(l.trim())));
}

/** Verzeichnisse und Dateien, die nicht zum veröffentlichten Quellstand gehören. */
const AUSSEN = /^(Testprotokolle|Sicherungen|videos|target-dev|test-prusa-data|profiles|\.simpliy-patch-backups|node_modules)\/|^src-tauri\/(target[^/]*|gen\/schemas)\/|^(ENTWICKLUNGSSTAND|FUNKTIONSVERGLEICH_S3D|CLAUDE|AGENTS|CODEX)\.md$|^docs\/PROMPTS\.md$|^(test-cube\.(stl|gcode)|support-check\.gcode|profile-check\.gcode|profiles-query\.json|printer-query\.json)$|^docs\/SSC-ANALYSE\.md$|^legal\/rust-deps\.txt$|\.(log|tmp|bak|dmp|exe|msi)$|(^|\/)\.env$/;

export function quelldateien() {
  return run('git', ['-c', 'core.quotepath=false', 'ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0')
    .filter(datei => datei && !AUSSEN.test(datei) && fs.existsSync(path.join(projekt, datei)));
}

function komponenten() {
  const meta = JSON.parse(run('cargo', ['metadata', '--offline', '--format-version', '1', '--filter-platform', 'x86_64-pc-windows-msvc'], path.join(projekt, 'src-tauri')));
  const genutzt = new Set(meta.resolve.nodes.map(n => n.id));
  return meta.packages.filter(p => genutzt.has(p.id) && p.name !== 'simpliy-slicing')
    .map(p => ({name: p.name, version: p.version, lizenz: p.license || ''})).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function schreibeListe(rust, version) {
    fs.writeFileSync(path.join(projekt, 'legal', 'KOMPONENTEN.md'), `# Enthaltene Komponenten (automatisch erzeugt)

Stand: Version ${version}, erzeugt mit \`node tools/release-check.mjs --liste\` aus \`cargo metadata\` (Windows-Ziel, einschließlich Build-Abhängigkeiten).
Die vollständigen Lizenztexte stehen in den jeweiligen Paketen bzw. unter frontend/vendor.

## JavaScript

| Komponente | Lizenz |
|---|---|
| three.js (mit Erweiterungen), frontend/vendor | MIT, frontend/vendor/LICENSE-three.txt |
| opentype.js mit tiny-inflate, frontend/vendor/opentype | MIT |

## Rust (${rust.length} Pakete)

| Paket | Lizenz |
|---|---|
${rust.map(p => `| ${p.name} v${p.version} | ${p.lizenz || '–'} |`).join('\n')}
`);
}

/** Muster für persönliche Daten: Benutzerverzeichnisse, private Adressen, Entwicklungslaufwerke, Zugangsschlüssel. */
const PRIVAT = [/[A-Z]:[\\/]+Users[\\/]+(?!<|%|Name|name|x\b)[A-Za-z0-9._-]+/, /privaterelay\.appleid/, /\b[TF]:[\\/]+(Simply slicer|STEP-Surface)/i,
  /ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY/];
export const privateDaten = text => PRIVAT.some(muster => muster.test(text));

const PFLICHT = ['LICENSE', 'README.md', 'docs/BAUEN.md', 'docs/ENTWICKLUNGSUEBERSICHT.md', 'package.json', 'package-lock.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock',
  'src-tauri/tauri.conf.json', 'frontend/index.html', 'frontend/vendor/LICENSE-three.txt', 'frontend/vendor/opentype/LICENSE', 'legal/LIZENZ.md', 'legal/THIRD-PARTY-NOTICES.md',
  'legal/KOMPONENTEN.md', 'tools/e2e/_arbeitsbereich.mjs', 'tools/e2e/wuerfel-20.stl', 'Sstützen-teststl/Stützen.stl'];

function main() {
  const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; };
  const punkte = [], offen = [];
  const punkt = (name, probleme, info = '') => punkte.push({name, probleme, info});
  const versuch = (befehl, args, cwd) => { try { run(befehl, args, cwd); return []; } catch (e) { return [String(e.stderr || e.stdout || e.message).trim().split('\n').slice(-3).join(' ')]; } };

  const dateien = quelldateien();
  const vorhanden = new Set(dateien);
  punkt('Notwendige Dateien vorhanden', PFLICHT.filter(d => !vorhanden.has(d)).map(d => `fehlt: ${d}`), `${dateien.length} Quelldateien`);
  const neu = new Set(run('git', ['-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard', '-z']).split('\0'));
  const unversioniert = dateien.filter(d => neu.has(d)).length;
  if (unversioniert) offen.push(`${unversioniert} Quelldateien sind noch nicht in Git erfasst; ohne Commit fehlen sie in einer Veröffentlichung.`);

  const paket = JSON.parse(lies('package.json')), sperre = JSON.parse(lies('package-lock.json'));
  const ungesperrt = Object.keys({...paket.dependencies, ...paket.devDependencies}).filter(n => !sperre.packages?.[`node_modules/${n}`]).map(n => `nicht in package-lock.json: ${n}`);
  punkt('Abhängigkeiten reproduzierbar (Lockdateien)', [...ungesperrt, ...versuch('cargo', ['metadata', '--locked', '--offline', '--format-version', '1', '--filter-platform', 'x86_64-pc-windows-msvc'], path.join(projekt, 'src-tauri'))]);
  punkt('JavaScript-Syntaxprüfung', versuch(process.execPath, ['tools/check-js.mjs']));

  const rust = komponenten();
  const version = paket.version;
  if (process.argv.includes('--liste')) schreibeListe(rust, version);
  const lizenz = rust.filter(p => !vertraeglich(p.lizenz)).map(p => `nicht als verträglich bekannt: ${p.name} ${p.version} (${p.lizenz || 'keine Angabe'})`);
  if (!lies('LICENSE').includes('GNU AFFERO GENERAL PUBLIC LICENSE')) lizenz.push('LICENSE enthält nicht den AGPL-Text.');
  if (!/^license = "AGPL-3\.0-or-later"/m.test(lies('src-tauri/Cargo.toml')) || paket.license !== 'AGPL-3.0-or-later') lizenz.push('Cargo.toml oder package.json nennt nicht AGPL-3.0-or-later.');
  for (const datei of ['legal/LIZENZ.md', 'legal/THIRD-PARTY-NOTICES.md']) if (/\[(eintragen|E-Mail|vollständige)/i.test(lies(datei))) lizenz.push(`${datei} enthält Platzhalter.`);
  const liste = lies('legal/KOMPONENTEN.md');
  const fehlt = rust.filter(p => !liste.includes(`| ${p.name} v${p.version} |`));
  if (fehlt.length) lizenz.push(`KOMPONENTEN.md veraltet (${fehlt.length} Pakete fehlen), --liste ausführen`);
  punkt('Lizenz- und Drittanbieterhinweise', lizenz, `${rust.length} Rust-Pakete`);
  if (!lies('src-tauri/Cargo.toml').includes(`version = "${version}"`) || JSON.parse(lies('src-tauri/tauri.conf.json')).version !== version) punkt('Versionsangaben einheitlich', ['package.json, Cargo.toml und tauri.conf.json weichen ab']);
  else punkt('Versionsangaben einheitlich', [], version);

  const treffer = dateien.filter(d => /\.(m?js|rs|json|md|toml|ps1|cmd|sh|yml|html|txt|ini|css)$/.test(d) && !d.includes('/vendor/') && privateDaten(lies(d)));
  punkt('Keine persönlichen Pfade oder Schlüssel gefunden (Mustersuche)', treffer);

  if (process.argv.includes('--bauen')) punkt('Release-Build', versuch('cargo', ['build', '--release', '--locked'], path.join(projekt, 'src-tauri')));
  else offen.push('Release-Build in diesem Lauf nicht geprüft (--bauen oder Probebau eines Exports).');
  offen.push('Unit-, Engine- und GUI-Tests prüft dieses Werkzeug nicht: tools/run-all-tests.mjs.');

  const ziel = arg('--export');
  if (ziel) {
    if (fs.existsSync(ziel) && fs.readdirSync(ziel).length) throw Error('Exportordner ist nicht leer.');
    for (const datei of dateien) fs.cpSync(path.join(projekt, datei), path.join(ziel, datei), {recursive: true});
  }
  for (const p of punkte) {
    console.log(`${p.probleme.length ? 'FEHLER' : 'OK    '} ${p.name}${p.info ? ` (${p.info})` : ''}`);
    for (const text of p.probleme.slice(0, 15)) console.log(`         ${text}`);
  }
  for (const text of offen) console.log(`OFFEN  ${text}`);
  const schlecht = punkte.some(p => p.probleme.length);
  console.log(schlecht ? 'Prüfung nicht bestanden' : 'Automatische Prüfung bestanden; offene Punkte von Hand klären');
  process.exit(schlecht ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
