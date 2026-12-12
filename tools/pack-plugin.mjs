// Packt einen Plugin-Ordner (plugin.json, optional README.md und LICENSE.txt) zu <Ordnername>.simpliy-plugin.
// Aufruf: node tools/pack-plugin.mjs <Ordner> [Zielordner]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [source, targetDir = 'plugins-examples/dist'] = process.argv.slice(2);
if (!source) throw Error('Aufruf: node tools/pack-plugin.mjs <Ordner> [Zielordner]');
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const local = [], central = [];
let offset = 0;
for (const name of ['plugin.json', 'README.md', 'LICENSE.txt']) {
  const file = path.join(source, name);
  if (!fs.existsSync(file)) { if (name === 'plugin.json') throw Error('plugin.json fehlt'); continue; }
  const data = fs.readFileSync(file), crc = zlib.crc32(data), label = Buffer.from(name);
  const common = Buffer.concat([u16(20), u16(0), u16(0), u16(0), u16(33), u32(crc), u32(data.length), u32(data.length), u16(label.length), u16(0)]);
  const head = Buffer.concat([u32(0x04034b50), common, label, data]);
  central.push(Buffer.concat([u32(0x02014b50), u16(20), common, u16(0), u16(0), u16(0), u32(0), u32(offset), label]));
  local.push(head);
  offset += head.length;
}
const directory = Buffer.concat(central);
const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length), u32(directory.length), u32(offset), u16(0)]);
fs.mkdirSync(targetDir, {recursive: true});
const target = path.join(targetDir, `${path.basename(path.resolve(source))}.simpliy-plugin`);
fs.writeFileSync(target, Buffer.concat([...local, directory, end]));
console.log(target);
