// SPDX-License-Identifier: Apache-2.0
// Converts an uploaded export into a staging folder, in its own process (own memory limit, and Node's permission model:
// it can only touch the staging folder). Progress and the result go to stdout as JSON lines; the main process checks all of
// it again (lib/importcheck.mjs). Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import { openZip } from './unzip.mjs';
import { extOf, frontMatter, isMedia } from './notes.mjs';
import { detect } from './kinds.mjs';
const [zip, stage, optsJson] = process.argv.slice(2); const o = JSON.parse(optsJson); const say = (x) => process.stdout.write(JSON.stringify(x) + '\n');
let shown = 0; const progress = (n) => { n = Math.round(n); if (n > shown) say({ progress: (shown = n) }); };
process.umask(0o077);
try {
	const src = openZip(zip, { maxFile: o.maxFile, maxTotal: o.maxUnpacked }); const kind = await detect(src), K = kind.read;
	const T = path.join(stage, 'Transcripts'), A = path.join(stage, 'Attachments'); fs.mkdirSync(T, { recursive: true }); fs.mkdirSync(A, { recursive: true });
	let kept = 0; const keep = (n) => { kept += n; if (o.maxKept && kept > o.maxKept) throw Object.assign(new Error('This export is bigger than the space for imports here'), { code: 'BIG' }); };
	const assets = new Map(), saved = new Set(); let i = 0;
	const save = (n) => { const b = src.read(n); keep(b.length); const id = path.posix.basename(n).replace(/\.[^.]*$/, '').replace(/[^\w.-]/g, '_').replace(/^\.+/, '').slice(0, 100) || 'file'; const f = `${id}.${extOf(b)}`; assets.set(id, f); fs.writeFileSync(path.join(A, f), b); saved.add(f); return f; };
	// ChatGPT sends its files along: they come first. Claude leaves them out; the few there are get saved when a chat names them.
	const media = K.finder ? [] : src.names.filter(isMedia); for (const n of media) { save(n); if (++i % 50 === 0) progress((i / media.length) * 40); }
	const base = media.length ? 40 : 0, find = K.finder?.(src, save);
	const stems = new Set(), used = new Set(), missing = []; const total = { messages: 0, bad: 0, notes: 0, chats: 0 }; let other = new Map(), skipped = [];
	const list = fs.openSync(path.join(stage, 'chats.jsonl'), 'w');
	for await (const part of K.batches(src)) {
		const r = K.convert(part.chats, { assets, find, timeZone: o.tz, notice: o.notice, stems, used, missing }); other = part.other || other; skipped = part.skipped || skipped;
		const written = [];
		for (const c of r.chats) {
			const year = /^\d{4}/.exec(c.created)?.[0] || 'Undated'; fs.mkdirSync(path.join(T, year), { recursive: true });
			for (const x of c.files) { const s = frontMatter({ ...x.meta, tags: [kind.tag] }) + x.body; keep(Buffer.byteLength(s)); fs.writeFileSync(path.join(T, year, x.name), s, { flag: 'wx' }); written.push(path.join(T, year, x.name)); total.notes++; }
			fs.writeSync(list, JSON.stringify({ id: c.id, title: c.title, stem: c.stem, created: c.created, messages: c.messages, year, files: c.files.map((x) => x.name) }) + '\n');
		}
		const v = K.verify(part.chats, (function* () { for (const w of written) yield fs.readFileSync(w, 'utf8'); })());
		total.messages += v.messages; total.bad += v.bad.length + v.extra; total.chats += v.chats; progress(base + part.at * (95 - base));
	}
	fs.closeSync(list); const left = K.left?.(src) || []; src.close();
	if (total.bad) throw new Error(`${total.bad} messages did not pass the check, so nothing was imported`);
	if (!total.chats) throw new Error(skipped.length ? 'None of the chats in this export could be read' : 'There are no chats in this export');
	say({ done: { ...total, kind: kind.key, files: saved.size, missing: missing.length, missingNames: missing.slice(0, 2000).map((m) => ({ name: m.name.slice(0, 200), chat: m.chat })), other: Object.fromEntries([...other].slice(0, 20)), skippedCount: skipped.length, skipped: skipped.slice(0, 200).map((x) => ({ ...x, title: x.title.slice(0, 200) })), left, kept } });
} catch (e) { say({ error: e.code === 'ERR_ACCESS_DENIED' ? 'The converter was stopped by its own limits' : /ENOSPC/.test(e.code) ? 'The disk is full' : String(e.message).slice(0, 200), big: e.code === 'BIG' }); process.exitCode = 1; }
