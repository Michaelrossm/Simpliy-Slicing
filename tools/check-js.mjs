// Syntaxprüfung aller eigenen JavaScript-Dateien (ohne Drittcode unter vendor).
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const projekt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dateien = ['frontend', 'tools', 'tests'].flatMap(ordner => fs.readdirSync(path.join(projekt, ordner), {recursive: true})
  .filter(name => /\.(m?js)$/.test(name) && !/(^|[\\/])(vendor|node_modules)[\\/]/.test(name)).map(name => path.join(projekt, ordner, name)));
const fehler = dateien.filter(datei => {
  const lauf = spawnSync(process.execPath, ['--check', datei], {encoding: 'utf8'});
  if (lauf.status) console.error(lauf.stderr);
  return lauf.status;
});
console.log(`${dateien.length - fehler.length} von ${dateien.length} Dateien ohne Syntaxfehler`);
process.exit(fehler.length || !dateien.length ? 1 : 0);
