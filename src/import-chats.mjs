#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Turn a ChatGPT export into markdown notes, on this computer. See docs/CHATGPT-IMPORT.md.
//   node import-chats.mjs convert --from export.zip|folder --out DIR [--tz Europe/London]
//   node import-chats.mjs verify  --from export.zip|folder --out DIR     (--notes DIR to check a finished import)
// Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import { openZip, openFolder } from './importers/unzip.mjs';
import { loadChats, convert, verify, extOf, frontMatter } from './importers/chatgpt.mjs';
process.umask(0o077);
const [cmd, ...rest] = process.argv.slice(2); const opt = (n, d) => { const i = rest.indexOf('--' + n); return i < 0 ? d : rest[i + 1]; };
const from = opt('from'), out = opt('out');
if (!['convert', 'verify'].includes(cmd) || !from || !out) { console.error('Usage: import-chats.mjs convert|verify --from export.zip --out DIR [--tz ZONE] [--notes DIR]'); process.exit(2); }
const src = fs.statSync(from).isDirectory() ? openFolder(from) : openZip(from);
const chats = loadChats(src); const T = path.join(out, 'Transcripts'), A = path.join(out, 'Attachments');
if (cmd === 'convert') {
	if (fs.existsSync(out) && fs.readdirSync(out).length) { console.error('The output folder is not empty: ' + out); process.exit(2); }
	fs.mkdirSync(path.join(T, 'Unsorted'), { recursive: true }); fs.mkdirSync(A, { recursive: true }); const assets = new Map();
	for (const n of src.names.filter((x) => !/\.(json|html|txt)$/i.test(x) || /(^|\/)file[-_]/.test(x))) { const b = src.read(n); const id = path.posix.basename(n).replace(/\.[^.]*$/, '').replace(/[^\w.-]/g, '_'); const f = `${id}.${extOf(b)}`; assets.set(id, f); fs.writeFileSync(path.join(A, f), b); }
	const r = convert(chats, { assets, timeZone: opt('tz', 'UTC') }); let files = 0;
	for (const c of r.chats) for (const f of c.files) { fs.writeFileSync(path.join(T, 'Unsorted', f.name), frontMatter({ ...f.meta, tags: ['chatgpt'] }) + f.body); files++; }
	const index = r.chats.map((c) => ({ ...c, files: c.files.map((f) => ({ name: f.name, chars: f.body.length })) }));
	fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ chats: index, missing: r.missing, unlinked: [...assets.values()].filter((f) => !r.used.has(f)) }, null, 1));
	console.log(`${r.chats.length} chats, ${files} notes, ${assets.size} files, ${r.missing.length} missing file links`);
}
const dir = opt('notes', T); const list = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.md'));
const v = verify(chats, (function* () { for (const f of list) yield fs.readFileSync(path.join(dir, f), 'utf8'); })()); src.close();
console.log(`check: ${v.messages} messages, ${v.once} found once, ${v.extra} extra, ${v.bad.length} with a problem`); process.exit(v.bad.length || v.extra ? 1 : 0);
