#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Turn a ChatGPT or Claude export into markdown notes, on this computer. See docs/CHATGPT-IMPORT.md.
//   node import-chats.mjs convert --from export.zip|folder --out DIR [--tz Europe/London]
//   node import-chats.mjs verify  --from export.zip|folder --out DIR     (--notes DIR to check a finished import)
// Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import { openZip, openFolder } from './importers/unzip.mjs';
import { extOf, frontMatter, isMedia } from './importers/notes.mjs';
import { detect } from './importers/kinds.mjs';
process.umask(0o077);
const [cmd, ...rest] = process.argv.slice(2); const opt = (n, d) => { const i = rest.indexOf('--' + n); return i < 0 ? d : rest[i + 1]; };
const from = opt('from'), out = opt('out');
if (!['convert', 'verify'].includes(cmd) || !from || !out) { console.error('Usage: import-chats.mjs convert|verify --from export.zip --out DIR [--tz ZONE] [--notes DIR]'); process.exit(2); }
const src = fs.statSync(from).isDirectory() ? openFolder(from) : openZip(from);
const T = path.join(out, 'Transcripts'), A = path.join(out, 'Attachments');
if (cmd === 'convert' && fs.existsSync(out) && fs.readdirSync(out).length) { console.error('The output folder is not empty: ' + out); process.exit(2); }
let kind; try { kind = await detect(src); } catch (e) { console.error(e.message); process.exit(2); } const K = kind.read;
// ChatGPT: all chats at once, in date order. Claude: chat by chat, as its one file can be very large.
const parts = K.loadChats ? [{ chats: K.loadChats(src) }] : K.batches(src);
const byChat = new Map(); const index = (dir) => { for (const f of fs.readdirSync(dir, { recursive: true }).map(String)) if (f.endsWith('.md')) { const p = path.join(dir, f), id = /^chat_id: "([\w-]+)"$/m.exec(fs.readFileSync(p, 'utf8'))?.[1]; if (id) byChat.set(id, [...(byChat.get(id) || []), p]); } };
const assets = new Map(), used = new Set(), stems = new Set(), missing = [], done = []; let find, other, skipped = [];
if (cmd === 'convert') {
	fs.mkdirSync(path.join(T, 'Unsorted'), { recursive: true }); fs.mkdirSync(A, { recursive: true });
	const save = (n) => { const b = src.read(n); const id = path.posix.basename(n).replace(/\.[^.]*$/, '').replace(/[^\w.-]/g, '_'); const f = `${id}.${extOf(b)}`; assets.set(id, f); fs.writeFileSync(path.join(A, f), b); return f; };
	if (K.finder) find = K.finder(src, save); else src.names.filter(isMedia).forEach(save);
} else index(opt('notes', T));
const v = { messages: 0, once: 0, extra: 0, bad: 0 }; let files = 0;
for await (const p of parts) {
	if (cmd === 'convert') {
		const r = K.convert(p.chats, { assets, find, timeZone: opt('tz', 'UTC'), stems, used, missing });
		for (const c of r.chats) { for (const f of c.files) { const to = path.join(T, 'Unsorted', f.name); fs.writeFileSync(to, frontMatter({ ...f.meta, tags: [kind.tag] }) + f.body); files++; byChat.set(c.id, [...(byChat.get(c.id) || []), to]); } done.push({ ...c, files: c.files.map((f) => ({ name: f.name, chars: f.body.length })) }); }
	}
	const texts = p.chats.flatMap((c) => { const l = byChat.get(c.id) || []; byChat.delete(c.id); return l; }); const x = K.verify(p.chats, (function* () { for (const f of texts) yield fs.readFileSync(f, 'utf8'); })());
	v.messages += x.messages; v.once += x.once; v.extra += x.extra; v.bad += x.bad.length; other = p.other; skipped = p.skipped || skipped;
}
v.extra += K.verify([], (function* () { for (const l of byChat.values()) for (const f of l) yield fs.readFileSync(f, 'utf8'); })()).extra;
if (cmd === 'convert') {
	fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ chats: done, missing, unlinked: [...assets.values()].filter((f) => !used.has(f)), ...(K.left ? { otherBlocks: Object.fromEntries(other || []), skipped, notImported: K.left(src) } : {}) }, null, 1));
	console.log(`${done.length} chats, ${files} notes, ${assets.size} files, ${missing.length} missing file links`);
}
if (other?.size) console.log('kept as plain data (block types not known here): ' + [...other].map(([t, n]) => `${n} ${t}`).join(', '));
if (skipped.length) console.log('not imported: ' + skipped.map((x) => `"${x.title || 'Untitled'}" (${x.why === 'big' ? 'too big: ' + Math.round(x.size / 1048576) + ' MB' : 'no id or messages'})`).join(', '));
src.close(); console.log(`check: ${v.messages} messages, ${v.once} found once, ${v.extra} extra, ${v.bad} with a problem`); process.exit(v.bad || v.extra ? 1 : 0);
