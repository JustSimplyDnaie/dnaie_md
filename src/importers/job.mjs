// SPDX-License-Identifier: Apache-2.0
// Converts an uploaded export into a staging folder, in its own process (own memory limit, and Node's permission model:
// it can only touch the staging folder). Progress and the result go to stdout as JSON lines.
// Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import { openZip } from './unzip.mjs';
import { chatFiles, readChats, convert, verify, extOf, frontMatter } from './chatgpt.mjs';
const [zip, stage, optsJson] = process.argv.slice(2); const o = JSON.parse(optsJson); const say = (x) => process.stdout.write(JSON.stringify(x) + '\n');
process.umask(0o077);
try {
	const src = openZip(zip, { maxFile: o.maxFile, maxTotal: o.maxUnpacked }); const files = chatFiles(src);
	const T = path.join(stage, 'Transcripts'), A = path.join(stage, 'Attachments'); fs.mkdirSync(T, { recursive: true }); fs.mkdirSync(A, { recursive: true });
	let kept = 0; const keep = (n) => { kept += n; if (o.maxKept && kept > o.maxKept) throw Object.assign(new Error('This export is bigger than the space for imports here'), { code: 'BIG' }); };
	const assets = new Map(); const media = src.names.filter((n) => !/\.(json|html|txt)$/i.test(n) || /(^|\/)file[-_]/.test(n)); let i = 0;
	for (const n of media) {
		const b = src.read(n); keep(b.length); const id = path.posix.basename(n).replace(/\.[^.]*$/, '').replace(/[^\w.-]/g, '_').replace(/^\.+/, '').slice(0, 100) || 'file'; const f = `${id}.${extOf(b)}`;
		assets.set(id, f); fs.writeFileSync(path.join(A, f), b); if (++i % 50 === 0) say({ progress: Math.round((i / media.length) * 40) });
	}
	const seen = new Set(), stems = new Set(), used = new Set(), missing = []; const total = { messages: 0, bad: 0, notes: 0, chats: 0 }; i = 0;
	const list = fs.openSync(path.join(stage, 'chats.jsonl'), 'w');
	for (const f of files) {
		const chats = readChats(src, f, seen); const r = convert(chats, { assets, timeZone: o.tz, notice: o.notice, stems, used, missing, source: o.source });
		const written = [];
		for (const c of r.chats) {
			const year = /^\d{4}/.exec(c.created)?.[0] || 'Undated'; fs.mkdirSync(path.join(T, year), { recursive: true });
			for (const x of c.files) { const s = frontMatter({ ...x.meta, tags: ['chatgpt'] }) + x.body; keep(Buffer.byteLength(s)); fs.writeFileSync(path.join(T, year, x.name), s, { flag: 'wx' }); written.push(path.join(T, year, x.name)); total.notes++; }
			fs.writeSync(list, JSON.stringify({ id: c.id, title: c.title, stem: c.stem, created: c.created, messages: c.messages, year, files: c.files.map((x) => x.name) }) + '\n');
		}
		const v = verify(chats, (function* () { for (const w of written) yield fs.readFileSync(w, 'utf8'); })());
		total.messages += v.messages; total.bad += v.bad.length + v.extra; total.chats += v.chats; say({ progress: 40 + Math.round((++i / files.length) * 55) });
	}
	fs.closeSync(list); src.close();
	if (total.bad) throw new Error(`${total.bad} messages did not pass the check, so nothing was imported`);
	say({ done: { ...total, files: assets.size, missing: missing.length, missingNames: missing.slice(0, 2000).map((m) => ({ name: m.name, chat: m.chat })), kept } });
} catch (e) { say({ error: e.code === 'ERR_ACCESS_DENIED' ? 'The converter was stopped by its own limits' : /ENOSPC/.test(e.code) ? 'The disk is full' : String(e.message).slice(0, 200), big: e.code === 'BIG' }); process.exitCode = 1; }
