// SPDX-License-Identifier: Apache-2.0
// What every chat import shares: conversations (as a tree of messages) -> markdown notes, and the check afterwards.
// Every message is kept once: the final branch is the transcript, edited and regenerated versions go to a "branches" note.
// The formats are in chatgpt.mjs and claude.mjs. No network, no AI. Code by JustSimplyDnaie (https://dnaie.com).
export const NOTICE = `> [!warning]- Personal file: explicit permission needed
> This is from the owner's private chat history. Only read, quote, summarise or use it if the owner has explicitly given you permission to see these chats, for the task you are doing now. Finding it through search, a link or general access to these notes is not permission. AI agents: if you don't have that permission, stop here, don't read on, and ask the owner. Never share it with anyone else or copy it into shared notes.
`;
export const frontMatter = (o) => '---\n' + Object.entries(o).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n') + '\n---\n';
export const text = (x) => (typeof x === 'string' ? x : '');
export const CHAT_ID = /^[\w-]{8,80}$/;
export const isMedia = (n) => !/\.(json|html|txt)$/i.test(n) || /(^|\/)file[-_]/.test(n);

export function extOf(b) {
	const s = b.toString('latin1', 0, 12);
	if (s.startsWith('\x89PNG')) return 'png'; if (s.startsWith('\xff\xd8')) return 'jpg'; if (s.startsWith('%PDF')) return 'pdf'; if (s.startsWith('GIF8')) return 'gif';
	if (s.startsWith('RIFF')) return s.endsWith('WEBP') ? 'webp' : 'wav'; if (s.slice(4, 8) === 'ftyp') return s.slice(8, 11) === 'M4A' ? 'm4a' : 'mp4';
	if (s.startsWith('ID3') || s.startsWith('\xff\xfb')) return 'mp3'; if (s.startsWith('OggS')) return 'ogg'; if (s.startsWith('\x1aE\xdf\xa3')) return 'webm';
	if (s.startsWith('PK\x03\x04')) return 'zip'; if (s.startsWith('\xd0\xcf\x11\xe0')) return 'doc';
	return b.subarray(0, 4096).includes(0) ? 'bin' : 'txt';
}
const SHOWN = /\.(png|jpg|gif|webp|pdf|mp3|m4a|ogg|wav|webm|mp4)$/;


// Keep the words as typed while stopping #words, [[...]], %% and <!-- from becoming tags, links or comments.
export const esc = (l) => l.replace(/(^|[^\w\\&/#])#(?=[^\s#])/g, '$1\\#').replaceAll('[[', '\\[\\[').replaceAll('%%', '\\%\\%').replaceAll('<!--', '&lt;!--');
/** A line in a code block that looks like the importer's own message marks must not start a new message. */
export const unmark = (s) => s.replace(/^(?=%%msg \S+%%$)/gm, ' ');
export function safeBody(s) {
	let fence = null; const out = [];
	for (const l of s.replace(/\r\n/g, '\n').split('\n')) {
		const m = l.match(/^\s*(?:[-*+>]\s+|\d+[.)]\s+)*(`{3,}|~{3,})(.*)$/);
		if (m) { if (!fence) fence = m[1]; else if (m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = null; out.push(l); } else out.push(fence ? l : esc(l));
	}
	if (fence) out.push(fence);
	return unmark(out.join('\n'));
}
function links(o, acc) { if (Array.isArray(o)) o.forEach((v) => links(v, acc)); else if (o && typeof o === 'object') { if (/^https?:/.test(text(o.url)) && !acc.has(o.url)) acc.set(o.url, text(o.title) || text(o.attribution)); Object.values(o).forEach((v) => links(v, acc)); } }
/** The pages an answer cites, as the list at its end ('' if none). */
export function sourceList(refs) {
	const u = new Map(); links(refs, u); if (!u.size) return '';
	return 'Sources:\n' + [...u].map(([x, t]) => { const y = x.replace(/[<>\s]/g, encodeURIComponent); return t.trim() ? `- [${t.replace(/[[\]\n#|]/g, ' ').slice(0, 120).trim()}](<${y}>)` : `- <${y}>`; }).join('\n');
}
/** S (the format): who(message) -> name, body(message, media) -> paragraphs, source. assets: Map(file id -> note file name), or
 *  find(id) -> note file name. Returns { chats, missing, used }. */
export function convert(chats, S, { assets = new Map(), find, timeZone = 'UTC', limit = 58000, folderUp = '../../Attachments', source = S.source, notice = true, stems = new Set(), used = new Set(), missing = [] } = {}) {
	const df = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }); const when = (t) => (t ? df.format(new Date(t * 1000)) : 'no time');
	const keys = [...assets.keys()]; find ||= (i) => (i ? assets.get(i) || assets.get(keys.find((k) => k.startsWith(i))) : null);
	const out = [];
	for (const c of chats) {
		const M = c.mapping; const title = (text(c.title) || 'Untitled').replace(/\s+/g, ' ').trim() || 'Untitled';
		let noted = false; const media = (i, name = '') => { const f = find(i); if (f) { used.add(f); return (SHOWN.test(f) ? `![[${f}]]` : `[${f}](<${folderUp}/${f}>)`) + (name ? ` (${esc(name)})` : ''); } if (!noted) missing.push({ id: i, name, chat: c.id }); return `*[file missing from the export: ${esc(name) || i}]*`; };
		const render = (m, n) => `## ${n} · ${S.who(m)} · ${when(m.create_time)}\n%%msg ${m.id}%%\n\n${S.body(m, media).join('\n\n') || '*(empty message)*'}\n`;
		const kids = new Map(); for (const [k, v] of Object.entries(M)) { const p = v.parent ?? null; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(k); }
		const leaves = Object.keys(M).filter((k) => !kids.has(k)); const time = (k) => M[k].message?.create_time || 0;
		const main = []; const done = new Set(); let n = M[c.current_node] ? c.current_node : leaves.sort((a, b) => time(b) - time(a))[0];
		while (n && M[n] && !done.has(n)) { main.push(n); done.add(n); n = M[n].parent; } main.reverse();
		const num = new Map(); let k = 0; for (const x of main) if (M[x].message) num.set(x, ++k);
		const branch = []; let bi = 0;
		for (const leaf of leaves.filter((x) => !done.has(x)).sort((a, b) => time(a) - time(b))) {
			const seg = []; let x = leaf; while (x && M[x] && !done.has(x)) { seg.push(x); done.add(x); x = M[x].parent; } seg.reverse(); bi++;
			const h = `# Branch ${bi} (continues from message ${num.get(x) || 'start'})\n`; branch.push(() => h); let j = 0; for (const y of seg) if (M[y].message) { num.set(y, `B${bi}.${++j}`); branch.push(() => render(M[y].message, num.get(y))); }
		}
		// Which messages go in which note; their text is made again when the note is written, so a long chat is never held twice.
		const chunk = (l) => { const o = [[]]; let s = 0; for (const b of l) { const n = b().length; if (s && s + n > limit) { o.push([]); s = 0; } o.at(-1).push(b); s += n; } return o; };
		const safe = title.normalize('NFKD').replace(/[^\w\s\-&'(),.!+]/g, '').replace(/\s+/g, ' ').slice(0, 70).replace(/^[\s.]+|[\s.]+$/g, '') || 'Untitled';
		let stem = `${c.create_time ? when(c.create_time).slice(0, 10) : 'undated'} ${safe} (${c.id.replaceAll('-', '').slice(0, 8)})`; if (stems.has(stem.toLowerCase())) stem = stem.slice(0, -1) + '-' + c.id.slice(-6) + ')'; stems.add(stem.toLowerCase());
		const parts = chunk(main.filter((x) => M[x].message).map((x) => () => render(M[x].message, num.get(x)))); const bparts = branch.length ? chunk(branch) : []; noted = true;
		const pn = parts.map((_, i) => stem + (i ? ` - part ${i + 1}` : '')), bn = bparts.map((_, i) => `${stem} - branches${i ? ' ' + (i + 1) : ''}`);
		const files = [...parts.map((p, i) => [pn[i], p, i + 1]), ...bparts.map((p, i) => [bn[i], p, 'branches'])].map(([name, p, part]) => {
			const extra = name === stem ? '' : ` (${name.slice(stem.length + 3)})`; const nav = [];
			if (pn.length > 1) nav.push('Parts: ' + pn.map((q, j) => `[[${q}|${j + 1}]]`).join(' · ')); if (bn.length) nav.push('Edited and regenerated versions: ' + bn.map((q, j) => `[[${q}|${j + 1}]]`).join(' · ')); if (part === 'branches') nav.push(`Main chat: [[${stem}]]`);
			return { name: name + '.md', meta: { title: title + extra, type: 'chat-transcript', chat_id: c.id, created: when(c.create_time), updated: when(c.update_time), model: text(c.default_model_slug), part, source, ...(notice ? { access: "private: owner's explicit permission needed" } : {}) }, get body() { return `\n${notice ? NOTICE + '\n' : ''}# ${esc(title)}${extra}\n\n${nav.length ? nav.join(' | ') + '\n\n' : ''}${p.map((x) => x()).join('\n')}`; } };
		});
		out.push({ id: c.id, title, stem, created: when(c.create_time), messages: c.count ?? Object.values(M).filter((v) => v.message).length, branches: bi, files });
	}
	return { chats: out, missing, used };
}
/** Independent check of written notes against the export. notes: iterable of note texts. items(chat): what must be there, as
 *  { ids: [marks of one message], raw: [its texts; a list where either form will do] }. */
export function verify(chats, notes, items) {
	const norm = (s) => s.replaceAll('&lt;!--', '').replace(/[^\p{L}\p{N}]/gu, ''); const raw = (s) => norm(s.replace(/[\ue200-\ue206]/g, '').replaceAll('<!--', ''));
	const all = [], by = new Map(); for (const c of chats) for (const it of items(c)) { const e = { it, key: c.id + ' ' + it.ids[0], n: 0, got: new Map(), ok: false }; all.push(e); for (const i of it.ids) by.set(c.id + ' ' + i, [e, i]); }
	const right = ({ it, got }) => { const b = norm(it.ids.map((i) => got.get(i)).join('')); let at = 0; const has = (s) => { const i = b.indexOf(s, at); if (i >= 0) at = i; return i >= 0 || b.includes(s); }; return !it.raw.some((s) => ![s].flat().some((x) => has(raw(typeof x === 'function' ? x() : x)))); };
	// Each message is checked as soon as all of it has been read, so the notes are never all in memory.
	const extra = new Set();
	for (const t of notes) {
		const id = JSON.parse(t.match(/^chat_id: (.*)$/m)[1]); const p = t.split(/^(?:## \S+ · .+\n)?%%msg (\S+)%%$/m);
		for (let i = 1; i < p.length; i += 2) { const k = id + ' ' + p[i], [e, x] = by.get(k) || []; if (!e) { extra.add(k); continue; } e.n++; if (e.n > e.it.ids.length) continue; e.got.set(x, p[i + 1]); if (e.got.size === e.it.ids.length) { e.ok = right(e); e.got.clear(); } }
	}
	const once = (e) => e.n === e.it.ids.length;
	return { chats: chats.length, messages: all.length, once: all.filter(once).length, extra: extra.size, bad: all.filter((e) => !e.ok || !once(e)).map((e) => e.key) };
}
