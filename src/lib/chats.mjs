// SPDX-License-Identifier: Apache-2.0
// Reads imported chat transcripts (importers/notes.mjs) back as conversations, for the Chats view.
// Code by JustSimplyDnaie (https://dnaie.com).
export const isTranscript = (e) => e.kind === 'note' && !!e.fm?.chat_id && /^chat(gpt)?-transcript$/.test(e.fm.type || '');
/** Where a chat is from. Notes that don't say so are ChatGPT's (the first importer). */
export const sourceOf = (e) => (/^claude\b/i.test(String(e.fm?.source || '')) ? 'Claude' : 'ChatGPT');
/** "Claude (thinking, tools)" -> "Thinking, tools": messages shown folded, beside what was said. '' for the others. */
export const folded = (who) => { const m = /^(?:You|ChatGPT|Claude) \(([a-z, ]+)\)$/.exec(who); return m ? m[1][0].toUpperCase() + m[1].slice(1) : ''; };
const NO_GROUP = /^(\d{4}|Undated|Unsorted|Transcripts)$/;
/** Transcript entries -> one row per chat, latest activity first. The folder a chat is filed in is its group. */
export function chatRows(entries) {
	const by = new Map();
	for (const e of entries) {
		const id = String(e.fm.chat_id); if (!by.has(id)) by.set(id, { id, files: [] }); const c = by.get(id); c.files.push(e);
		if (e.fm.part === 1 || c.files.length === 1) {
			const dir = e.path.split('/').at(-2) || '';
			Object.assign(c, { source: sourceOf(e), title: String(e.fm.title || e.title), created: String(e.fm.created || ''), updated: String(e.fm.updated || e.fm.created || ''), path: e.path, group: NO_GROUP.test(dir) ? '' : dir });
		}
	}
	return [...by.values()].sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0));
}
/** ChatGPT adds " (1)" when two chats share a name: left out where the plain name exists too. titles: Set of all names. */
export const showTitle = (title, titles) => { const m = /^(.+) \(\d{1,2}\)$/.exec(title); return m && titles.has(m[1]) ? m[1] : title; };
/** A chat's notes in reading order: the parts, then the edited and regenerated versions. */
export function ordered(files) {
	const n = (e) => (Number.isInteger(e.fm.part) ? e.fm.part : 1e6 + (Number(/branches (\d+)\.md$/.exec(e.path)?.[1]) || 1));
	return [...files].sort((a, b) => n(a) - n(b));
}
/** Note bodies -> { segs: [{ key, from, msgs: [n] }], msgs: Map(n -> { n, who, at, text }) } */
export function parseChat(bodies) {
	const segs = [{ key: 'main', from: '', msgs: [] }], msgs = new Map(); let cur = null, head = '';
	for (const body of bodies) {
		cur = null; const lines = body.split('\n');
		for (let i = 0; i < lines.length; i++) {
			const h = /^%%msg \S+%%$/.test(lines[i + 1] || '') && /^## (\S+) · (.+?) · (.+)$/.exec(lines[i]);
			if (h) { cur = { n: h[1], who: h[2], at: h[3], lines: [] }; msgs.set(cur.n, cur); segs.at(-1).msgs.push(cur.n); i++; continue; }
			const b = /^# Branch (\d+) \(continues from message (\S+)\)$/.exec(lines[i]);
			if (b && /^(## B\d+\.1 · |$)/.test(lines.slice(i + 1).find((x) => x) || '')) { segs.push({ key: b[1], from: b[2] === 'start' ? '' : b[2], msgs: [] }); cur = null; continue; }
			if (cur) cur.lines.push(lines[i]); else head += lines[i] + '\n';
		}
	}
	for (const m of msgs.values()) { m.text = m.lines.join('\n').trim(); delete m.lines; }
	return { segs, msgs, handover: /^Handover note: \[\[([^\]|]+)/m.exec(head)?.[1] || '' };
}
/** Notes that belong to an import: the chats, the notes made about them, and their lists. The map leaves them out. */
export const isImported = (e) => isTranscript(e) || e.fm?.type === 'chatgpt-handover' || (e.fm?.type === 'index' && (e.tags || []).some((t) => t === 'chatgpt' || t === 'claude-chats'));
export const groupOf = (e) => { const d = e.path.split('/').at(-2) || ''; return NO_GROUP.test(d) ? '' : d; };
/** Message text as it was typed: the importer's escapes undone (outside code), pictures named. */
export function plain(text, source) {
	let fence = null;
	return forReading(text, source).text.split('\n').map((l) => {
		const m = /^\s*(?:[-*+>]\s+|\d+[.)]\s+)*(`{3,}|~{3,})(.*)$/.exec(l);
		if (m) { if (!fence) fence = m[1]; else if (m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = null; return l; }
		return fence ? l : l.replace(/!\[\[[^\]\n]+\]\]/g, '[picture]').replaceAll('\\[\\[', '[[').replaceAll('\\%\\%', '%%').replaceAll('\\#', '#').replaceAll('&lt;!--', '<!--');
	}).join('\n').trim();
}
/** One chat for another AI: what was said (pasted text included), without thinking and tool use. ns: the messages to use (default: the final version). */
export function forExport(row, c, ns) {
	const want = ns?.length ? ns : c.segs[0].msgs; const messages = [];
	for (const n of want) {
		const m = c.msgs.get(n); if (!m || (folded(m.who) && !/\(attached text\)$/.test(m.who))) continue;
		const role = /^You\b/.test(m.who) ? 'user' : 'assistant', content = plain(m.text === '*(empty message)*' ? '' : m.text, folded(m.who) ? '' : row.source); if (!content) continue;
		const last = messages.at(-1); if (last?.role === role) last.content += '\n\n' + content; else messages.push({ role, content });
	}
	return { title: row.title, ...(row.source === 'Claude' ? { source: row.source } : {}), created: row.created, updated: Date.parse(String(row.updated).replace(' ', 'T')) || 0, messages };
}
export const asMarkdown = (x) => `# ${x.title}\n\n*${x.source || 'ChatGPT'} conversation${x.created ? ' from ' + x.created : ''}*\n\n` + x.messages.map((m) => `**${m.role === 'user' ? 'Me' : x.source || 'ChatGPT'}:**\n\n${m.content}`).join('\n\n---\n\n') + '\n';
function dropJson(s, kinds) {
	const re = new RegExp(` ?\\[(?:${kinds}): \\{`, 'g'); let out = '', at = 0, m;
	while ((m = re.exec(s))) {
		let i = re.lastIndex, d = 1, str = false; for (; i < s.length && d; i++) { const c = s[i]; if (str) { if (c === '\\') i++; else if (c === '"') str = false; } else if (c === '"') str = true; else if (c === '{') d++; else if (c === '}') d--; }
		if (d || s[i] !== ']') continue; out += s.slice(at, m.index); at = re.lastIndex = i + 1;
	}
	return out + s.slice(at);
}
/** A message as it read in the app it came from: the sources apart and, for ChatGPT, without its citation codes. The note keeps
 *  everything. source: 'ChatGPT', 'Claude', or '' for text that must stay exactly as it is. */
export function forReading(text, source = 'ChatGPT') {
	let sources = ''; if (!source) return { text, sources };
	if (source === 'Claude') { const m = /(?:^|\n\n)Sources:\n((?:- (?:\[[^\n]*\]\()?<https?:[^\n]*(?:\n|$))+)$/.exec(text); return m ? { text: text.slice(0, m.index), sources: m[1] } : { text, sources }; }
	const i = text.lastIndexOf('\n\nSources:\n- '); if (i >= 0) { sources = text.slice(i + 12); text = text.slice(0, i); }
	else if (text.startsWith('Sources:\n- ')) { sources = text.slice(9); text = ''; }
	// Layout tags of ChatGPT's own page (<Widget ref={["turn0search1"]}/>): not text the person ever saw.
	const tags = new Set(); text = text.replace(/<([A-Z]\w*)\b[^<>]*\bturn\d+[a-z]+\d+[^<>]*>/g, (_, w) => { tags.add(w); return ''; });
	for (const w of tags) text = text.replaceAll(`</${w}>`, '');
	text = dropJson(text, 'image_group|genui|products|explore_more')
		.replace(/ ?\[(?:cite|memcite|filecite|navlist|video|map): [^\]\n]*\]/g, '')
		.replace(/ ?\[(?:entity|product|product_entity|entity_metadata): \[([^\n]*?)\]\]/g, (_, a) => { const w = [...a.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]); const t = w[1] || w[0] || ''; return t ? ' ' + t : ''; })
		.replace(/ ?\[(?:url|link): ([^\]\n]*?) ?(https?:\/\/[^\s\]]+)\]/g, (_, t, u) => ` [${t || u}](<${u}>)`)
		.replace(/ ?\[(?:url|link|products): ([^\]\n{}]*)\]/g, ' $1')
		.replace(/[\ue200-\ue206]/g, '');
	return { text, sources };
}
