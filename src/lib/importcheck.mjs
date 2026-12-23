// SPDX-License-Identifier: Apache-2.0
// The main process checks everything the converter hands back before a single file is moved. The converter reads a file somebody
// uploaded, so its folder is treated like any other outside input: names, places, links, sizes and counts are all checked here.
// Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import { KINDS } from '../importers/kinds.mjs';
import { CHAT_ID } from '../importers/notes.mjs';

const MAX = { files: 200000, note: 32 * 1048576, attachment: 200 * 1048576, list: 256 * 1048576, line: 4 * 1048576 };
const YEAR = /^(\d{4}|Undated)$/, STEM = /^(?:\d{4}-\d\d-\d\d|undated) [\w \-&'(),.!+]{1,80} \([\w-]{1,20}\)$/, PART = /^(?: - part \d{1,6}| - branches(?: \d{1,6})?)?\.md$/;
const ATTACHMENT = /^[A-Za-z0-9_-][\w.-]{0,99}\.(?:png|jpg|gif|webp|pdf|mp3|m4a|ogg|wav|webm|mp4|zip|doc|bin|txt)$/, TIME = /^(?:\d{4}-\d\d-\d\d \d\d:\d\d|no time)$/;
const bad = (why) => { throw Object.assign(new Error('The converted files did not pass the safety check: ' + why), { code: 'UNSAFE' }); };
const count = (n, max = 1e9) => (Number.isSafeInteger(n) && n >= 0 && n <= max ? n : bad('a count is wrong'));
const words = (s, max = 200) => (typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').slice(0, max) : bad('a name is not text'));
const list = (x, max) => (Array.isArray(x) && x.length <= max ? x : bad('a list is wrong'));

/** What is really in a folder: name -> size. Only plain files (or only folders) may be there: no links, no devices, no second names. */
function read(dir, folders = false) {
	const st = fs.lstatSync(dir, { throwIfNoEntry: false }); if (!st?.isDirectory()) bad('a folder is missing or is a link');
	const out = new Map(); for (const n of fs.readdirSync(dir)) { const s = fs.lstatSync(path.join(dir, n)); if (folders ? !s.isDirectory() : !s.isFile() || s.nlink !== 1) bad('something that is not a plain file'); out.set(n, s.size); if (out.size > MAX.files) bad('too many files'); }
	return out;
}
/** The first lines of a note must say it is a chat of this import: that is how the app recognises it later. */
function head(file, id, source) {
	const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)); let s; try { const b = Buffer.alloc(65536); s = b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0)); } finally { fs.closeSync(fd); }
	const end = s.indexOf('\n---\n', 4), fm = (k) => s.slice(0, end).split('\n').filter((l) => l.startsWith(k + ': ')).map((l) => l.slice(k.length + 2));
	if (!s.startsWith('---\n') || end < 0 || fm('type').join() !== '"chat-transcript"' || fm('chat_id').join() !== JSON.stringify(id) || fm('source').join() !== JSON.stringify(source)) bad('a note is not marked as its chat');
}
/** stage: the converter's folder; done: its last message; max: bytes that may be kept (0 = no limit). Returns { kind, rows,
 *  attachments: [names], done } made only of checked values, or throws. */
export function checkStage(stage, done, { max = 0 } = {}) {
	if (!done || typeof done !== 'object') bad('no result'); const kind = Object.hasOwn(KINDS, done.kind) ? KINDS[done.kind] : bad('unknown kind of export');
	const top = fs.readdirSync(stage).sort(); if (top.join() !== 'Attachments,Transcripts,chats.jsonl') bad('unexpected files'); const T = path.join(stage, 'Transcripts'), L = path.join(stage, 'chats.jsonl');
	const ls = fs.lstatSync(L); if (!ls.isFile() || ls.nlink !== 1 || ls.size > MAX.list) bad('the list of chats');
	const here = new Map([...read(T, true).keys()].map((y) => [YEAR.test(y) ? y : bad('a folder name'), read(path.join(T, y))])); let bytes = 0, notes = 0;
	const rows = [], ids = new Set(), names = new Set();
	for (const l of fs.readFileSync(L, 'utf8').split('\n')) {
		if (!l) continue; if (l.length > MAX.line) bad('the list of chats'); let r; try { r = JSON.parse(l); } catch { bad('the list of chats'); }
		if (!r || typeof r.id !== 'string' || !CHAT_ID.test(r.id) || ids.has(r.id)) bad('a chat id'); ids.add(r.id);
		if (typeof r.year !== 'string' || !YEAR.test(r.year) || typeof r.stem !== 'string' || !STEM.test(r.stem) || typeof r.created !== 'string' || !TIME.test(r.created)) bad('the name or date of a chat');
		const files = list(r.files, 20000); if (!files.length) bad('a chat without notes');
		for (const n of files) {
			if (typeof n !== 'string' || !n.startsWith(r.stem) || !PART.test(n.slice(r.stem.length)) || names.has(n.toLowerCase())) bad('a file name'); names.add(n.toLowerCase());
			const s = here.get(r.year)?.get(n); if (s === undefined || s > MAX.note) bad('a note is missing or too big'); bytes += s; notes++; here.get(r.year).delete(n); head(path.join(T, r.year, n), r.id, kind.source);
		}
		rows.push({ id: r.id, title: words(r.title, 1000), stem: r.stem, created: r.created, messages: count(r.messages), year: r.year, files: [...files] });
	}
	if ([...here.values()].some((m) => m.size)) bad('notes that are not in the list');
	const att = read(path.join(stage, 'Attachments')); for (const [n, s] of att) { if (!ATTACHMENT.test(n) || s > MAX.attachment) bad('an attachment'); bytes += s; }
	if (max && bytes > max) bad('more than there is room for');
	if (rows.length !== count(done.chats) || notes !== count(done.notes) || att.size !== count(done.files) || rows.reduce((a, r) => a + r.messages, 0) !== count(done.messages) || done.bad !== 0) bad('the counts do not match');
	const other = {}; for (const [k, n] of Object.entries(done.other || {}).slice(0, 20)) other[words(k, 40)] = count(n);
	return { kind, rows, attachments: [...att.keys()], done: {
		chats: rows.length, messages: done.messages, notes, files: att.size, missing: count(done.missing), other, skippedCount: count(done.skippedCount ?? 0),
		skipped: list(done.skipped ?? [], 200).map((x) => ({ title: words(x?.title), why: x?.why === 'big' ? 'big' : 'unreadable' })), left: list(done.left ?? [], 20).map((x) => words(x, 40)),
		missingNames: list(done.missingNames, 2000).map((x) => ({ name: words(x?.name), chat: ids.has(x?.chat) ? x.chat : bad('a missing file belongs to no chat') })),
	} };
}
