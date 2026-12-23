// SPDX-License-Identifier: Apache-2.0
// The Claude data export (Settings, Privacy): conversations.json, a list of { uuid, name, created_at, updated_at, chat_messages }.
// Anthropic does not document it; this follows public parsers of real exports and keeps whatever it doesn't know.
// A message is a list of blocks (text, thinking, tool_use, tool_result, ...). What was said stays in the open; thinking, tool
// use, pasted files and unknown blocks become messages of their own beside it, so the Chats view can fold them.
// Shared parts are in notes.mjs. Code by JustSimplyDnaie (https://dnaie.com).
import path from 'node:path';
import * as N from './notes.mjs';
import { text, esc, safeBody, unmark } from './notes.mjs';
import { jsonItems } from './jsonstream.mjs';

export const source = 'Claude export';
const ROOT = '00000000-0000-4000-8000-000000000000', PIECE = 50000, LONG = 400000, MAX_CHAT = 64 * 1048576;
const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x); const arr = (x) => (Array.isArray(x) ? x : []);
const line = (s) => esc(text(s).replace(/[\s`]+/g, ' ').trim()).slice(0, 300);
const secs = (t) => { const s = (typeof t === 'number' ? (t > 1e11 ? t : t * 1000) : Date.parse(text(t))) / 1000; return s > 0 && s < 253402300799 ? s : 0; };
// The plain copy of a message says this in place of every block it can't show.
const STAND_IN = /```\s*This block is not supported on your current device yet\.\s*```/g;
const isArtifact = (b) => b.type === 'tool_use' && obj(b.input) && b.name === 'artifacts' && ['content', 'old_str', 'new_str'].some((k) => typeof b.input[k] === 'string');
const isOk = (b) => b.type === 'tool_result' && b.name === 'artifacts' && !b.is_error && (b.content === 'OK' || (arr(b.content).length === 1 && b.content[0]?.text === 'OK'));
const LANG = { 'text/html': 'html', 'text/markdown': 'markdown', 'image/svg+xml': 'svg', 'application/vnd.ant.mermaid': 'mermaid', 'application/vnd.ant.react': 'jsx' };

/** The blocks of a message. Older exports only have the plain copy (text). */
function blocksOf(m) {
	const c = Array.isArray(m.content) ? m.content : m.content == null ? [] : [m.content]; const b = c.map((x) => (typeof x === 'string' ? { type: 'text', text: x } : x));
	const said = b.some((x) => ['text', 'voice_note'].includes(x?.type) && text(x.text).trim()), flat = text(m.text).replace(STAND_IN, '');
	return said || !flat.trim() ? b : [...b, { type: 'text', text: flat }];
}
/** Long runs of encoded data (a picture inside a tool's answer) are not readable: a line says how much was there. */
const tidy = (v) => (typeof v === 'string' ? (/^(data:[\w/+.;=-]+,)?[A-Za-z0-9+/_-]{4000,}={0,2}$/.test(v) ? `(${v.length} characters of encoded data left out)` : v) : Array.isArray(v) ? v.map(tidy) : obj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)])) : v);
/** Cut between lines where possible, never inside a character. pieces(s).join('') === s */
export function pieces(s, max = PIECE) { const o = []; let i = 0; while (s.length - i > max) { let e = s.lastIndexOf('\n', i + max) + 1; if (e <= i + max / 2) { e = i + max; if (/[\ud800-\udbff]/.test(s[e - 1])) e--; } o.push(s.slice(i, e)); i = e; } o.push(s.slice(i)); return o; }
function fence(s, lang = '') { s = s.replace(/\r\n/g, '\n').replace(/\n$/, ''); const f = '`'.repeat(Math.max(3, ...[...s.matchAll(/`{3,}/g)].map((m) => m[0].length + 1))); return `${f}${/^[\w+#-]{1,30}$/.test(lang) ? lang : ''}\n${unmark(s)}\n${f}`; }
/** Any data as readable parts: [label, text, language]. Text with several lines stays text, the rest is shown as JSON. */
function show(v) {
	v = tidy(v); if (v == null || v === '') return []; if (typeof v === 'string') return [['', v, '']];
	if (Array.isArray(v)) return v.some(obj) ? v.flatMap(show) : v.length ? [['', JSON.stringify(v, null, 2), 'json']] : [];
	if (!obj(v)) return [['', JSON.stringify(v), 'json']];
	if (v.type === 'text' && typeof v.text === 'string') { const { type, text: t, uuid, ...more } = v; return [...show(t), ...show(more)]; }
	const rest = {}, long = []; for (const [k, x] of Object.entries(v)) { if (x == null || x === '') continue; if (typeof x === 'string' && (/[\n\t]/.test(x) || x.length > 400)) long.push([k, x, '']); else rest[k] = x; }
	return [...(Object.keys(rest).length ? [['', JSON.stringify(rest, null, 2), 'json']] : []), ...long];
}
/** Small facts under an artifact's name. */
const facts = (l) => (l.length ? `*(${l.map((v) => line(String(v)).replaceAll('*', '\\*')).join(', ')})*` : '');
const attrs = (s) => Object.fromEntries([...s.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const ARTIFACT = /<antArtifact\b([^>]*)>([\s\S]*?)<\/antArtifact>/g;

/** One message -> [{ kind: '' | 'thinking' | 'tools' | 'attached text' | 'other', md: [paragraphs], files, refs }]. note(type): counts
 *  a block type this importer doesn't know. */
function parts(m, note = () => {}) {
	const out = []; let len = 0;
	// Neighbouring folded parts share one message until it gets long. What was said always has its own.
	const add = (kind, md, x = {}) => {
		const l = out.at(-1), fold = (k) => k && k !== 'attached text';
		if (l && len + md.length < PIECE * 1.1 && (kind ? fold(kind) && fold(l.kind) : !l.kind)) { l.md.push(md); l.kinds.add(kind); l.refs.push(...(x.refs || [])); len += md.length; } else { out.push({ kind, kinds: new Set([kind]), md: [md], files: [], refs: x.refs || [] }); len = md.length; }
	};
	const code = (kind, head, s, lang) => pieces(s).forEach((p, i) => add(kind, `${i ? '…' : head}\n\n${fence(p, i ? '' : lang)}`));
	const data = (kind, head, v) => { const l = show(v); if (!l.length) add(kind, head); l.forEach(([k, s, lang], i) => code(kind, [i ? '' : head, k && `${line(k)}:`].filter(Boolean).join('\n\n') || '…', s, lang)); };
	const said = (s, refs) => { if (s.trim()) { if (s.length > LONG) code('attached text', '**Long message**', s); else add('', safeBody(s), { refs }); } };
	const files = [], named = new Set();
	for (const a of arr(m.attachments)) {
		if (!obj(a)) { if (a != null) { note('attachment'); data('other', '**attachment**', a); } continue; }
		const name = text(a.file_name) || text(a.name); if (!text(a.extracted_content)) { files.push([text(a.id) || text(a.file_uuid), name]); continue; }
		named.add(name); code('attached text', `**${line(name) || 'Pasted text'}**`, a.extracted_content);
	}
	for (const b of blocksOf(m)) {
		if (!obj(b)) { note(''); data('other', '**Unnamed block**', b); continue; }
		const type = text(b.type);
		if (type === 'text' && typeof b.text === 'string') {
			let at = 0; for (const x of b.text.matchAll(ARTIFACT)) { said(b.text.slice(at, x.index)); const a = attrs(x[1]); code('', `**Artifact: ${line(a.title) || 'untitled'}**\n\n${facts(Object.entries(a).filter(([k]) => k !== 'title').map(([, v]) => v))}`, x[2], a.language || LANG[a.type]); at = x.index + x[0].length; }
			said(b.text.slice(at), arr(b.citations));
		} else if (type === 'voice_note' && typeof b.text === 'string') add('', '*(spoken)* ' + [text(b.title) && `**${line(b.title)}**`, safeBody(b.text)].filter(Boolean).join('\n\n'));
		else if (type === 'thinking') { const s = arr(b.summaries).map((x) => text(x?.summary)).filter(Boolean).map((x) => `**${safeBody(x)}**`); for (const p of [...s, ...pieces(text(b.thinking)).map(safeBody)]) if (p) add('thinking', p); if (!s.length && !text(b.thinking)) add('thinking', '*(empty in the export)*'); }
		else if (type === 'redacted_thinking') add('thinking', '*(hidden by Claude: it can’t be read in the export)*');
		else if (isArtifact(b)) {
			const { title, content, old_str: was, new_str: now, ...rest } = b.input; const small = Object.entries(rest).filter(([, v]) => v !== '' && ['string', 'number', 'boolean'].includes(typeof v) && String(v).length < 200);
			const head = `**${typeof content === 'string' ? 'Artifact' : 'Artifact changed'}: ${line(title) || line(rest.id) || 'untitled'}**\n\n${facts(small.map(([, v]) => v))}`.trim(); let h = head;
			for (const [label, v] of [['', content], ['Before:', was], ['After:', now]]) if (typeof v === 'string') { code('', [h, label].filter(Boolean).join('\n\n') || '…', v, label ? '' : text(rest.language) || LANG[rest.type]); h = ''; }
			const more = Object.fromEntries(Object.entries(rest).filter(([k]) => !small.some(([x]) => x === k))); if (show(more).length) data('tools', '**Artifact details**', more);
		} else if (isOk(b)) continue; // "OK" after every artifact
		else if (type === 'tool_use' || type === 'server_tool_use') data('tools', `**Used: ${line(b.name) || 'a tool'}**`, b.input);
		else if (type === 'tool_result' || /^\w+_tool_result$/.test(type)) data('tools', `**${b.is_error === true ? 'Error from' : 'Result from'}: ${line(b.name) || 'a tool'}**`, b.content ?? b.structured_content ?? b.display_content);
		else { note(type); data('other', `**${line(type) || 'Unnamed block'}**`, { ...b, type: undefined }); }
	}
	const seen = new Set(); for (const f of [...arr(m.files), ...arr(m.files_v2)]) { const id = text(f?.file_uuid) || text(f?.uuid) || text(f?.id), name = text(f?.file_name) || text(f?.name); if (!obj(f) || named.has(name) || seen.has(id || name)) continue; seen.add(id || name); files.push([id, name || (id ? '' : 'unnamed')]); }
	if (files.length) { let l = out.findLast((x) => !x.kind); if (!l) out.push((l = { kind: '', kinds: new Set(['']), md: [], files: [], refs: [] })); l.files = files; }
	if (!out.length) out.push({ kind: '', kinds: new Set(['']), md: [], files: [], refs: [] });
	return out;
}
/** Every piece of text in a message, found without the code above: what the check looks for in the finished note. */
function rawTexts(m) {
	const o = []; const leaves = (v) => { if (Array.isArray(v)) v.forEach(leaves); else if (obj(v)) for (const [k, x] of Object.entries(v)) { if (k !== 'uuid' && k !== 'type') leaves(x); } else if (typeof v === 'string') { if (v) o.push([v, () => JSON.stringify(v)]); } else if (v != null) o.push(String(v)); };
	for (const a of arr(m.attachments)) if (obj(a)) o.push(text(a.extracted_content)); else leaves(tidy(a));
	for (const b of blocksOf(m)) {
		if (!obj(b)) { leaves(tidy(b)); continue; } if (isOk(b)) continue;
		if (b.type === 'text' && typeof b.text === 'string') { let at = 0; for (const x of b.text.matchAll(ARTIFACT)) { o.push(b.text.slice(at, x.index), ...Object.values(attrs(x[1])).map((v) => v.slice(0, 200)), x[2]); at = x.index + x[0].length; } o.push(b.text.slice(at)); }
		else if (b.type === 'thinking') { o.push(...arr(b.summaries).map((s) => text(s?.summary)), text(b.thinking)); } else if (b.type === 'voice_note' && typeof b.text === 'string') o.push(b.text);
		else if (/^(server_)?tool_use$/.test(b.type)) leaves(tidy(b.input)); else if (/tool_result$/.test(b.type)) leaves(tidy(b.content ?? b.structured_content ?? b.display_content)); else if (b.type !== 'redacted_thinking') leaves(tidy({ ...b, type: '' }));
	}
	return o.filter((x) => x.length);
}

/** A Claude conversation in the shape the shared converter reads: a tree of messages. null if it has no id or messages. */
export function shape(raw, other = new Map()) {
	const id = text(raw?.uuid); if (!N.CHAT_ID.test(id) || !Array.isArray(raw.chat_messages)) return null;
	const list = raw.chat_messages.map((m) => (obj(m) ? m : { content: [m] })); const ids = [], at = new Map();
	list.forEach((m, i) => { let k = text(m.uuid); if (!N.CHAT_ID.test(k) || at.has(k)) k = `m${i + 1}`; ids.push(k); at.set(k, i); });
	// Parents. A message whose parent is not in the export follows the one before it in the file; loops are cut.
	const up = list.map((m, i) => { const p = text(m.parent_message_uuid); return p === ROOT ? -1 : at.has(p) && at.get(p) !== i ? at.get(p) : i - 1; });
	const state = new Uint8Array(list.length); for (let i = 0; i < list.length; i++) { const way = []; let j = i; while (j >= 0 && !state[j]) { state[j] = 1; way.push(j); j = up[j]; } if (j >= 0 && state[j] === 1) up[way.at(-1)] = -1; for (const w of way) state[w] = 2; }
	const mapping = {}, last = [], check = []; const count = (t) => { const k = t.replace(/[^\w -]/g, '').slice(0, 40) || 'unnamed'; other.set(k, (other.get(k) || 0) + 1); };
	const nodes = list.map((m, i) => { const ps = parts(m, count); const own = ps.map((_, n) => ids[i] + (n ? '.' + (n + 1) : '')); last.push(own.at(-1)); check.push({ ids: own, get raw() { return rawTexts(m); } }); return ps.map((p) => p.kinds); });
	nodes.forEach((ps, i) => ps.forEach((kinds, n) => { const k = check[i].ids[n]; mapping[k] = { id: k, parent: n ? check[i].ids[n - 1] : up[i] < 0 ? null : last[up[i]], message: { id: k, sender: list[i].sender ?? list[i].role, create_time: secs(list[i].created_at), kinds, n, raw: list[i] } }; }));
	// The version last looked at if the export says so, or else the newest message.
	let end = at.get(text(raw.current_leaf_message_uuid)) ?? -1; if (end < 0) list.forEach((m, i) => { if (end < 0 || secs(m.created_at) >= secs(list[end].created_at)) end = i; });
	const first = list.find((m) => m.sender === 'human'); const title = text(raw.name).trim() || (first ? blocksOf(first).map((b) => text(b?.text)).join(' ').replace(/\s+/g, ' ').trim().slice(0, 60) : '');
	return { id, title, create_time: secs(raw.created_at), update_time: secs(raw.updated_at), default_model_slug: text(raw.model) || text(list.findLast((m) => text(m.model))?.model), current_node: last[end], mapping, count: list.length, check };
}
const who = (m) => { const kinds = [...m.kinds].filter(Boolean).join(', '); return ({ human: 'You', user: 'You', assistant: 'Claude' }[m.sender] || text(m.sender).replace(/[^\w -]/g, '').slice(0, 40).trim() || 'Unknown') + (kinds ? ` (${kinds})` : ''); };
// Made when a note is written, not kept: a chat can be tens of megabytes.
let recent = {};
function body(m, media) { if (recent.raw !== m.raw) recent = { raw: m.raw, parts: parts(m.raw) }; const { md, files, refs } = recent.parts[m.n]; const s = N.sourceList(refs); return [...md, ...files.map(([i, n]) => 'Attached: ' + media(i, n.replace(/\s+/g, ' ').trim())), ...(s ? [s] : [])]; }
export const convert = (chats, o) => N.convert(chats, { who, body, source }, o);
export const verify = (chats, notes) => N.verify(chats, notes, (c) => c.check);

export const chatFiles = (src) => src.names.filter((n) => /(^|\/)conversations(-\d+)?\.json$/.test(n)).sort();
/** One chat at a time: { chats, at (0 to 1), other: Map(unknown block type -> how many), skipped: [{ title, why }] }. */
export async function* batches(src, { maxChat = MAX_CHAT } = {}) {
	const seen = new Set(), files = chatFiles(src), other = new Map(), skipped = []; const all = files.reduce((a, f) => a + src.size(f), 0) || 1; let read = 0;
	const metered = async function* (f) { for await (const b of src.stream(f)) { read += b.length; yield b; } };
	for (const f of files) for await (const x of jsonItems(metered(f), maxChat, 'chat_messages')) {
		if (x.big) { let t = ''; try { t = JSON.parse(/"name"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(x.head)?.[1] || '""'); } catch { /* no name */ } skipped.push({ title: t, why: 'big', size: x.big }); continue; }
		const c = shape(x.value, other); if (!c) { skipped.push({ title: text(x.value?.name), why: 'unreadable' }); continue; }
		if (seen.has(c.id)) continue; seen.add(c.id); yield { chats: [c], at: read / all, other, skipped };
	}
	yield { chats: [], at: 1, other, skipped };
}
/** What else is in the zip and is not imported (projects, memories, account details), by name. */
export function left(src) {
	const top = path.posix.dirname(chatFiles(src)[0] || 'x'); const names = src.names.map((n) => (top !== '.' && n.startsWith(top + '/') ? n.slice(top.length + 1) : n)).filter((n) => !/^conversations(-\d+)?\.json$/.test(n));
	return [...new Set(names.map((n) => n.split('/')[0].replace(/\.\w+$/, '').replace(/[^\w -]/g, '').slice(0, 40)).filter(Boolean))].slice(0, 20);
}
/** Files that came with the export (voice recordings, perhaps others), by the id a chat gives them. */
export function finder(src, save) {
	const by = new Map(); for (const n of src.names) if (!/\.(json|jsonl|html|md|txt|csv)$/i.test(n)) { const m = /[0-9a-f]{8}-[0-9a-f-]{27}/i.exec(path.posix.basename(n)); if (m) by.set(m[0].toLowerCase(), n); }
	const done = new Map(); return (id) => { const n = by.get(String(id).toLowerCase()); if (!n) return null; if (!done.has(n)) done.set(n, save(n)); return done.get(n); };
}
