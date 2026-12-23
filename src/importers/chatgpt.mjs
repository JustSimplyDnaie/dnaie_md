// SPDX-License-Identifier: Apache-2.0
// The ChatGPT data export (Settings, Data controls): conversations.json or conversations-000.json, ... and the files in the chats.
// Shared parts are in notes.mjs. Code by JustSimplyDnaie (https://dnaie.com).
import * as N from './notes.mjs';
import { text, esc } from './notes.mjs';
export { NOTICE, frontMatter, extOf } from './notes.mjs';

export function chatFiles(src) {
	const files = src.names.filter((n) => /(^|\/)conversations(-\d+)?\.json$/.test(n)).sort();
	if (!files.length) throw new Error('No conversations file found: is this a ChatGPT export?');
	return files;
}
/** One conversations file at a time (large exports stay light on memory). seen: ids already loaded. */
export function readChats(src, file, seen = new Set()) {
	const out = []; let list;
	try { list = JSON.parse(src.read(file).toString('utf8')); } catch (e) { throw e instanceof SyntaxError ? new Error('A conversations file in the export cannot be read') : e; }
	if (!Array.isArray(list)) throw new Error('A conversations file in the export is not in the expected form');
	for (const c of list) {
		const id = String(c?.conversation_id || c?.id || ''); if (!/^[\w-]{8,80}$/.test(id) || !c.mapping) throw new Error('A chat in the export has no id or messages');
		if (seen.has(id)) continue; seen.add(id); out.push({ ...c, id });
	}
	return out.sort((x, y) => (x.create_time || 0) - (y.create_time || 0));
}
export function loadChats(src) { const seen = new Set(); return chatFiles(src).flatMap((f) => readChats(src, f, seen)).sort((x, y) => (x.create_time || 0) - (y.create_time || 0)); }
/** The export a piece at a time, for the converter: { chats, at (0 to 1) }. */
export async function* batches(src) { const seen = new Set(), files = chatFiles(src); for (let i = 0; i < files.length; i++) yield { chats: readChats(src, files[i], seen), at: (i + 1) / files.length }; }
const markers = (s) => s.replace(/\ue200([^\ue200\ue201]*)\ue201/g, (_, x) => { const [k, ...r] = x.split('\ue202'); return ` [${k}: ${r.join(k.includes('cite') ? ', ' : ' ')}]`; });
export const safeBody = (s) => N.safeBody(markers(s));
function* pointers(o) { if (Array.isArray(o)) for (const v of o) yield* pointers(v); else if (o && typeof o === 'object') { if (typeof o.asset_pointer === 'string') yield o.asset_pointer; for (const v of Object.values(o)) yield* pointers(v); } }
const pid = (p) => p.split('://').pop().split(/[#?]/)[0].split('/').pop();
/** Everything the person or the assistant wrote in a message, as raw strings (also used by verify). */
export function rawTexts(m) {
	const c = m.content || {}; const o = [];
	for (const t of c.thoughts || []) o.push(text(t.summary), text(t.content));
	for (const p of c.parts || []) o.push(typeof p === 'string' ? p : text(p?.text));
	for (const k of ['content', 'text', 'result']) o.push(text(c[k]));
	return o.filter(Boolean);
}
const thinking = (m) => ['thoughts', 'reasoning_recap'].includes(m.content?.content_type);
export const source = 'ChatGPT export';
export const who = (m) => { const r = m.author?.role; return thinking(m) ? 'ChatGPT (thinking)' : { user: 'You', assistant: 'ChatGPT' }[r] || r || 'Unknown'; };
export function body(m, media) {
	const k = m.content || {}, md = m.metadata || {}; const o = [], seen = new Set();
	for (const t of k.thoughts || []) o.push(`**${safeBody(text(t.summary))}**\n\n${safeBody(text(t.content))}`);
	for (const p of k.parts || []) {
		if (typeof p === 'string') { if (p) o.push(safeBody(p)); continue; }
		if (text(p?.text)) o.push((p.content_type === 'audio_transcription' ? '*(spoken)* ' : '') + safeBody(p.text));
		for (const q of pointers(p)) { const i = pid(q); if (!seen.has(i)) { seen.add(i); o.push(media(i)); } }
	}
	for (const f of ['content', 'text', 'result']) if (text(k[f])) o.push(safeBody(k[f]));
	for (const a of md.attachments || []) { if (seen.has(a.id)) { o.push('File name: ' + esc(text(a.name))); continue; } seen.add(a.id); o.push('Attached: ' + media(a.id, text(a.name))); }
	const s = N.sourceList(md.content_references); if (s) o.push(s);
	return o;
}
export const convert = (chats, o) => N.convert(chats, { who, body, source }, o);
export const verify = (chats, notes) => N.verify(chats, notes, function* (c) { for (const v of Object.values(c.mapping)) if (v.message) yield { ids: [v.message.id], raw: rawTexts(v.message) }; });
