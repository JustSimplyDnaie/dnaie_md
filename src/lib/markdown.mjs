// SPDX-License-Identifier: Apache-2.0
// Markdown rendering: CommonMark + tables + task lists + callouts + [[wikilinks]] + #tags +
// front-matter + code highlighting, plus the Obsidian syntax: ==highlights==, %%comments%%, footnotes,
// ^block-ids, folding callouts, $math$ (Temml, MathML), ![[embeds]] and image sizes. Raw HTML in notes is
// shown as text (html: false) and no style attributes are emitted, so rendered output never carries
// scripts or styles from a note. Code by JustSimplyDnaie (https://dnaie.com).
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import temml from 'temml';
import hljs from 'highlight.js';
import YAML from 'yaml';
import { esc, slugify } from './util.mjs';

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
/** For each line: is it inside a fenced code block (fence lines included)? */
export function codeMask(lines) {
	const out = new Array(lines.length).fill(false);
	let fence = null;
	for (let i = 0; i < lines.length; i++) {
		const m = FENCE_RE.exec(lines[i]);
		if (fence) { out[i] = true; if (m && m[1][0] === fence[0] && m[1].length >= fence.length && /^\s{0,3}[`~]+\s*$/.test(lines[i])) fence = null; continue; }
		if (m) { fence = m[1]; out[i] = true; }
	}
	return out;
}

/** Remove %%comments%% (inline or across lines; an unclosed %% hides the rest), keeping every newline so
 *  line numbers still match the file. Code blocks and `code spans` are left alone. */
export function stripComments(src) {
	if (!src.includes('%%')) return src;
	const lines = src.split('\n'); const code = codeMask(lines);
	let inComment = false;
	return lines.map((line, n) => {
		if (code[n] && !inComment) return line;
		let res = '', i = 0;
		while (i < line.length) {
			if (inComment) { const e = line.indexOf('%%', i); if (e < 0) { i = line.length; break; } inComment = false; i = e + 2; continue; }
			const c = line[i];
			if (c === '`') {
				let k = 1; while (line[i + k] === '`') k++;
				const close = line.indexOf('`'.repeat(k), i + k);
				if (close >= 0) { res += line.slice(i, close + k); i = close + k; continue; }
				res += line.slice(i, i + k); i += k; continue;
			}
			if (c === '%' && line[i + 1] === '%') { inComment = true; i += 2; continue; }
			res += c; i++;
		}
		return res;
	}).join('\n');
}

/** Words, characters and reading minutes of a note body (no front-matter, comments or code). */
export function wordCount(body) {
	const lines = stripComments(String(body)).split('\n'); const code = codeMask(lines);
	const text = lines.filter((_, i) => !code[i]).join('\n').replace(/`[^`\n]*`/g, ' ').replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/\]\([^)]*\)/g, ']').replace(/[#>*_=~\[\]|-]+/g, ' ');
	const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_.-]*/gu) || []).length;
	const characters = text.replace(/\s+/g, ' ').trim().length;
	return { words, characters, minutes: Math.max(1, Math.round(words / 220)) };
}

/** The part of a note body that ![[Note#Heading]] (nested: #H1#H2) or ![[Note#^block]] points at, or null. */
export function extractSection(body, sub) {
	const segs = String(sub || '').split('#').map((x) => x.trim()).filter(Boolean);
	if (!segs.length) return body;
	const lines = body.split('\n'); const code = codeMask(lines);
	const last = segs[segs.length - 1];
	if (last.startsWith('^')) {
		const id = last.slice(1);
		if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return null;
		const re = new RegExp(`(^|\\s)\\^${id}\\s*$`);
		for (let i = 0; i < lines.length; i++) {
			if (code[i] || !re.test(lines[i])) continue;
			if (lines[i].trim() === '^' + id) {
				let e = i - 1; while (e >= 0 && !lines[e].trim()) e--;
				let st = e; while (st > 0 && lines[st - 1].trim()) st--;
				return e >= 0 ? lines.slice(st, e + 1).join('\n') : null;
			}
			if (/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s/.test(lines[i])) return lines[i].replace(/^\s+/, '');
			let st = i; while (st > 0 && lines[st - 1].trim() && !code[st - 1] && !/^#{1,6}\s/.test(lines[st - 1])) st--;
			return lines.slice(st, i + 1).join('\n');
		}
		return null;
	}
	let from = 0, level = 0, start = -1;
	for (const seg of segs) {
		const want = slugify(seg); let found = -1;
		for (let i = from; i < lines.length; i++) {
			if (code[i]) continue;
			const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
			if (!m) continue;
			if (start >= 0 && m[1].length <= level) break;
			if (slugify(m[2].replace(/[*_`=]/g, '')) === want) { found = i; level = m[1].length; break; }
		}
		if (found < 0) return null;
		start = found; from = found + 1;
	}
	let end = lines.length;
	for (let i = start + 1; i < lines.length; i++) { if (code[i]) continue; const m = /^(#{1,6})\s/.exec(lines[i]); if (m && m[1].length <= level) { end = i; break; } }
	return lines.slice(start, end).join('\n');
}

/** Wikilinks and other link-like values inside front-matter (e.g. related: "[[X]]"). */
export function fmLinkTargets(fm) {
	const out = [];
	const walk = (v, d) => {
		if (d > 4 || out.length > 200) return;
		if (typeof v === 'string') { for (const m of v.matchAll(WIKI_RE)) if (m[1].trim()) out.push(m[1].trim()); }
		else if (Array.isArray(v)) v.forEach((x) => walk(x, d + 1));
		else if (v && typeof v === 'object') Object.values(v).forEach((x) => walk(x, d + 1));
	};
	for (const [k, v] of Object.entries(fm || {})) if (!['aliases', 'alias', 'tags', 'tag', 'cssclasses'].includes(k)) walk(v, 0);
	return out;
}

/** front-matter aliases (and the old "alias"), cleaned. */
export function fmAliases(fm) {
	let a = fm?.aliases ?? fm?.alias ?? [];
	if (typeof a === 'string') a = a.split(/\s*,\s*/);
	if (!Array.isArray(a)) return [];
	return a.map((x) => String(x ?? '').trim()).filter((x) => x && x.length <= 120).slice(0, 30);
}

export function splitFrontMatter(text) {
	const m = /^﻿?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\r?\n?/.exec(text);
	if (!m) return { fm: {}, body: text, fmRaw: '' };
	let fm = {};
	try {
		const v = YAML.parse(m[1], { maxAliasCount: 10, prettyErrors: false });
		if (v && typeof v === 'object' && !Array.isArray(v)) fm = v;
	} catch { fm = { _error: 'Front-matter could not be read' }; }
	return { fm, body: text.slice(m[0].length), fmRaw: m[1] };
}

export function fmTags(fm) {
	let t = fm.tags ?? fm.tag ?? [];
	if (typeof t === 'string') t = t.split(/[,\s]+/);
	if (!Array.isArray(t)) return [];
	return t.map((x) => String(x).replace(/^#/, '').trim()).filter((x) => /^[\p{L}\p{N}_\/-]{1,60}$/u.test(x));
}

// Inline #tags: start of text or after whitespace/punctuation, not inside code.
export const TAG_RE = /(?:^|[\s(,;])#([\p{L}_][\p{L}\p{N}_\/-]{0,59})/gu;
export function inlineTags(body) {
	const noCode = body.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g, ' ');
	const out = new Set();
	for (const m of noCode.matchAll(TAG_RE)) if (!/^\d+$/.test(m[1])) out.add(m[1]);
	return [...out];
}

// [[target#heading|alias]] occurrences (for the link index).
export const WIKI_RE = /!?\[\[([^\[\]\n|#]*)(?:#([^\[\]\n|]*))?(?:\|([^\[\]\n]*))?\]\]/g;
export function wikiTargets(body) {
	const noCode = body.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g, ' ');
	const out = [];
	for (const m of noCode.matchAll(WIKI_RE)) if (m[1].trim()) out.push(m[1].trim());
	return out;
}
// ![alt](relative/picture.png) and [text](relative/file.pdf): attachments a note refers to by relative path.
export function mdAttachTargets(body) {
	const noCode = body.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g, ' ');
	const out = [];
	for (const m of noCode.matchAll(/!?\[[^\]\n]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
		const u = m[1];
		if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('#')) continue;
		const p = u.split('#')[0];
		if (/\.(png|jpe?g|gif|webp|avif|svg|ico|mp3|m4a|ogg|oga|wav|flac|webm|mp4|m4v|mov|ogv|pdf)$/i.test(p)) { try { out.push(decodeURIComponent(p)); } catch { out.push(p); } }
	}
	return out;
}
// [text](relative/path.md) occurrences.
export function mdLinkTargets(body) {
	const noCode = body.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g, ' ');
	const out = [];
	for (const m of noCode.matchAll(/(?<!!)\[[^\]\n]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
		const u = m[1];
		if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('#') || u.startsWith('/')) continue;
		const p = u.split('#')[0];
		if (/\.(md|markdown|mdx|txt)$/i.test(p)) { try { out.push(decodeURIComponent(p)); } catch { out.push(p); } }
	}
	return out;
}

// Obsidian's colour groups: each type (or alias) belongs to one.
const CALLOUT_GROUP = { note: 'note', info: 'note', todo: 'note', abstract: 'abstract', summary: 'abstract', tldr: 'abstract', tip: 'tip', hint: 'tip', important: 'tip',
	success: 'success', check: 'success', done: 'success', question: 'question', help: 'question', faq: 'question', warning: 'warning', caution: 'warning', attention: 'warning',
	failure: 'failure', fail: 'failure', missing: 'failure', danger: 'danger', error: 'danger', bug: 'bug', example: 'example', quote: 'quote', cite: 'quote' };
const CALLOUTS = {
	note: 'Note', info: 'Info', tip: 'Tip', hint: 'Tip', important: 'Important', success: 'Success', check: 'Success', done: 'Done',
	question: 'Question', help: 'Question', faq: 'Question', warning: 'Warning', caution: 'Caution', attention: 'Warning',
	failure: 'Failure', fail: 'Failure', missing: 'Missing', danger: 'Danger', error: 'Error', bug: 'Bug', example: 'Example',
	quote: 'Quote', cite: 'Quote', abstract: 'Summary', summary: 'Summary', tldr: 'Summary', todo: 'To do',
};

/** Fragment for a heading or block reference: [[N#H1#H2]] -> the last heading; [[N#^id]] -> the block. */
export function anchorFor(heading) {
	const last = String(heading || '').split('#').map((x) => x.trim()).filter(Boolean).pop() || '';
	if (!last) return '';
	if (last.startsWith('^')) return /^\^[A-Za-z0-9-]{1,64}$/.test(last) ? '%5E' + last.slice(1) : '';
	return slugify(last);
}
function noteHref(p, heading) {
	const a = anchorFor(heading);
	return '/n/' + p.split('/').map(encodeURIComponent).join('/') + (a ? '#' + a : '');
}
const SIZE_RE = /^(\d{1,4})(?:x(\d{1,4}))?$/;
const sizeAttrs = (sz) => { const m = SIZE_RE.exec(sz || ''); return m ? ` width="${m[1]}"${m[2] ? ` height="${m[2]}"` : ''}` : ''; };

function wikilinkPlugin(md) {
	md.inline.ruler.before('link', 'wikilink', (state, silent) => {
		const s = state.src, pos = state.pos;
		const embed = s.charCodeAt(pos) === 0x21;
		const start = embed ? pos + 1 : pos;
		if (s.charCodeAt(start) !== 0x5b || s.charCodeAt(start + 1) !== 0x5b) return false;
		const end = s.indexOf(']]', start + 2);
		if (end < 0) return false;
		const inner = s.slice(start + 2, end);
		if (!inner || inner.includes('\n') || inner.includes('[')) return false;
		if (!silent) {
			const m = /^([^|#]*)(?:#([^|]*))?(?:\|(.*))?$/.exec(inner);
			const t = state.push('wikilink', '', 0);
			t.meta = { target: (m?.[1] || '').trim(), heading: (m?.[2] || '').trim(), alias: (m?.[3] || '').trim(), embed };
		}
		state.pos = end + 2;
		return true;
	});
	md.renderer.rules.wikilink = (tokens, idx, opts, env) => {
		const { target, heading, alias, embed } = tokens[idx].meta;
		if (embed && env.image) {
			// Obsidian-style image embed: ![[picture.png]], ![[picture.png|300]] or ![[picture.png|300x200]].
			const im = env.image(target, env.fromPath, true);
			if (im) return im.src ? `<img class="vault-img" src="${esc(im.src)}" alt="${esc(SIZE_RE.test(alias) ? target : alias || target)}" loading="lazy"${sizeAttrs(alias)}>` : '<span class="img-ph">Image: private</span>';
		}
		if (embed && env.media) { const h = env.media(target, heading, env); if (h != null) return h; }
		if (embed && env.embed) { const h = env.embed(target, heading, env); if (h != null) return h; }
		if (!target && heading) return `<a class="wl" href="#${esc(anchorFor(heading))}">${esc(alias || heading.split('#').filter(Boolean).pop() || heading)}</a>`;
		const r = env.resolve ? env.resolve(target, env.fromPath) : null;
		const label = alias || (heading ? `${target} › ${heading.split('#').map((x) => x.trim()).filter(Boolean).join(' › ')}` : target);
		if (r && r.hidden) return r.mode === 'hidden' ? '' : '<span class="wl wl-private" title="A private note">private note</span>';
		if (!r || !r.path) return `<a class="wl wl-missing" href="/new?title=${encodeURIComponent(target)}" title="Not created yet">${esc(label)}</a>`;
		const cls = embed ? 'wl wl-embed' : 'wl';
		return `<a class="${cls}" href="${esc(noteHref(r.path, heading))}" data-path="${esc(r.path)}">${esc(label)}</a>`;
	};
}

function tagPlugin(md) {
	md.inline.ruler.after('wikilink', 'hashtag', (state, silent) => {
		const s = state.src, pos = state.pos;
		if (s.charCodeAt(pos) !== 0x23) return false;
		if (pos > 0 && !/[\s(,;]/.test(s[pos - 1])) return false;
		const m = /^#([\p{L}_][\p{L}\p{N}_\/-]{0,59})/u.exec(s.slice(pos));
		if (!m || /^\d+$/.test(m[1])) return false;
		if (!silent) { const t = state.push('hashtag', '', 0); t.meta = { tag: m[1] }; }
		state.pos += m[0].length;
		return true;
	});
	md.renderer.rules.hashtag = (tokens, idx) => {
		const tag = tokens[idx].meta.tag;
		return `<a class="tag" href="/tags/${tag.split('/').map(encodeURIComponent).join('/')}">#${esc(tag)}</a>`;
	};
}

function calloutPlugin(md) {
	md.core.ruler.before('inline', 'callouts', (state) => {
		const tk = state.tokens;
		for (let i = 0; i < tk.length - 2; i++) {
			if (tk[i].type !== 'blockquote_open' || tk[i + 1].type !== 'paragraph_open' || tk[i + 2].type !== 'inline') continue;
			const inl = tk[i + 2];
			const m = /^\[!([A-Za-z-]+)\]([+-]?)[ \t]*([^\n]*)\n?/.exec(inl.content);
			if (!m) continue;
			const type = m[1].toLowerCase();
			const kind = CALLOUTS[type] ? type : 'note';
			const title = m[3].trim() || CALLOUTS[type] || (type.charAt(0).toUpperCase() + type.slice(1));
			tk[i].attrJoin('class', `callout callout-${esc(kind)} co-${CALLOUT_GROUP[kind] || 'note'}`);
			const head = new state.Token('html_block', '', 0);
			if (m[2]) {
				// Folding callout: <details>, closed for "-", open for "+".
				tk[i].tag = 'details';
				if (m[2] === '+') tk[i].attrSet('open', '');
				for (let d = 0, j = i; j < tk.length; j++) { d += tk[j].nesting; if (d === 0) { tk[j].tag = 'details'; break; } }
				head.content = `<summary class="callout-title">${esc(title)}</summary>\n`;
			} else head.content = `<div class="callout-title">${esc(title)}</div>\n`;
			inl.content = inl.content.slice(m[0].length);
			tk.splice(i + 1, 0, head);
			if (!inl.content.trim()) { tk.splice(i + 2, 3); }
		}
	});
}

// Any single character in the brackets is a status ([ ] open, [x] done, [-], [/], [?] …). Checkboxes are
// clickable only when env.tasks is set (the viewer may edit this note) and never inside an embed.
function taskPlugin(md) {
	md.core.ruler.after('inline', 'tasks', (state) => {
		const tk = state.tokens;
		let n = 0;
		for (let i = 2; i < tk.length; i++) {
			if (tk[i].type !== 'inline' || tk[i - 1].type !== 'paragraph_open' || tk[i - 2].type !== 'list_item_open') continue;
			const first = tk[i].children?.[0];
			const m = first && first.type === 'text' && /^\[([^\]\n])\](?:[ \t]|$)/u.exec(first.content);
			if (!m) continue;
			first.content = first.content.slice(m[0].length);
			const line = tk[i - 2].map ? tk[i - 2].map[0] : -1;
			if (state.env.taskLines) state.env.taskLines.push(line);
			const on = state.env.tasks && !state.env.embedStack;
			const box = new state.Token('html_inline', '', 0);
			box.content = `<input type="checkbox" class="task"${on ? '' : ' disabled'}${m[1] !== ' ' ? ' checked' : ''} data-task="${n++}" data-line="${line}" aria-label="Task"> `;
			tk[i].children.unshift(box);
			tk[i - 2].attrJoin('class', 'task-item');
			tk[i - 2].attrSet('data-status', m[1]);
		}
	});
}

// ^block-id at the end of a paragraph (or list item) gives it an id and is hidden; a paragraph that is only
// "^id" (after a list, table or quote) gives the id to the block before it.
function blockIds(md) {
	md.core.ruler.after('inline', 'block-ids', (state) => {
		const tk = state.tokens;
		for (let i = 1; i < tk.length; i++) {
			const t = tk[i];
			if (t.type !== 'inline' || tk[i - 1].type !== 'paragraph_open' || !t.children?.length) continue;
			const last = t.children[t.children.length - 1];
			if (last.type !== 'text') continue;
			const m = /(^|\s)\^([A-Za-z0-9-]{1,64})$/.exec(last.content);
			if (!m) continue;
			const id = '^' + m[2];
			last.content = last.content.slice(0, m.index).replace(/\s+$/, '');
			const onlyMarker = t.children.every((c) => (c.type === 'text' ? !c.content.trim() : c.type === 'softbreak'));
			if (onlyMarker && i >= 2 && tk[i - 2].nesting === -1) {
				for (let d = 0, k = i - 2; k >= 0; k--) { d += tk[k].nesting; if (d === 0) { tk[k].attrSet('id', id); break; } }
				tk[i - 1].hidden = true; if (tk[i + 1]) tk[i + 1].hidden = true; t.children = [];
				continue;
			}
			(tk[i - 2]?.type === 'list_item_open' ? tk[i - 2] : tk[i - 1]).attrSet('id', id);
		}
	});
}

// ==highlight== (optionally coloured: ==🔴text==, 🟠 🟡 🟢 🔵 🟣).
const HL_COLOURS = { '🔴': 'red', '🟠': 'orange', '🟡': 'yellow', '🟢': 'green', '🔵': 'blue', '🟣': 'purple' };
function highlightPlugin(md) {
	md.inline.ruler.before('emphasis', 'highlight', (state, silent) => {
		const s = state.src, pos = state.pos;
		if (s.charCodeAt(pos) !== 0x3d || s.charCodeAt(pos + 1) !== 0x3d) return false;
		const end = s.indexOf('==', pos + 2);
		if (end < 0 || end > state.posMax - 2 || end === pos + 2) return false;
		let start = pos + 2, colour = '';
		const cp = String.fromCodePoint(s.codePointAt(start) || 32);
		if (HL_COLOURS[cp]) { colour = HL_COLOURS[cp]; start += cp.length; }
		const inner = s.slice(start, end);
		if (!inner.trim() || /^\s|\s$/.test(inner) || inner.includes('\n\n')) return false;
		if (!silent) {
			const o = state.push('mark_open', 'mark', 1); o.attrSet('class', 'hl' + (colour ? ' hl-' + colour : ''));
			const oldMax = state.posMax; state.pos = start; state.posMax = end;
			state.md.inline.tokenize(state);
			state.posMax = oldMax;
			state.push('mark_close', 'mark', -1);
		}
		state.pos = end + 2;
		return true;
	});
}

// $inline$ and $$display$$ maths, rendered on the server to MathML by Temml (no style attributes kept).
function tex(src, display) {
	if (src.length > 20000) return `<code class="math-err">${esc(src.slice(0, 200))}…</code>`;
	let h;
	try { h = temml.renderToString(src, { displayMode: display, throwOnError: true, trust: false, maxSize: 40, maxExpand: 500, xml: false }); }
	catch (e) { return `<code class="math-err" title="${esc(String(e.message || '').replace(/^ParseError:\s*/, '').slice(0, 200))}">${esc(display ? '$$' + src + '$$' : '$' + src + '$')}</code>`; }
	h = h.replace(/\s(?:style|href)="[^"]*"/g, '');
	return display ? `<div class="math-block">${h}</div>` : `<span class="math-inline">${h}</span>`;
}
function mathPlugin(md) {
	md.inline.ruler.after('escape', 'math_inline', (state, silent) => {
		const s = state.src, pos = state.pos;
		if (s.charCodeAt(pos) !== 0x24) return false;
		if (s.charCodeAt(pos + 1) === 0x24) {
			const end = s.indexOf('$$', pos + 2);
			if (end < 0 || end + 2 > state.posMax || !s.slice(pos + 2, end).trim()) return false;
			if (!silent) { const t = state.push('math_inline', 'math', 0); t.content = s.slice(pos + 2, end); t.meta = { display: true }; }
			state.pos = end + 2; return true;
		}
		const next = s.charCodeAt(pos + 1);
		if (!next || next === 0x20 || next === 0x09 || next === 0x0a) return false;
		let end = pos + 1;
		for (;;) {
			end = s.indexOf('$', end);
			if (end < 0 || end >= state.posMax) return false;
			if (s.charCodeAt(end - 1) === 0x5c) { end++; continue; }
			break;
		}
		const inner = s.slice(pos + 1, end);
		if (!inner || /\s$/.test(inner) || /^\d/.test(s.slice(end + 1, end + 2))) return false;
		if (!silent) { const t = state.push('math_inline', 'math', 0); t.content = inner; t.meta = { display: false }; }
		state.pos = end + 1; return true;
	});
	md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
		if (state.sCount[startLine] - state.blkIndent >= 4) return false;
		const pos = state.bMarks[startLine] + state.tShift[startLine], max = state.eMarks[startLine];
		if (state.src.slice(pos, pos + 2) !== '$$') return false;
		const first = state.src.slice(pos + 2, max);
		let content, next = startLine;
		if (first.trim().length >= 2 && first.trim().endsWith('$$')) content = first.trim().slice(0, -2);
		else {
			let found = false;
			for (next = startLine + 1; next < endLine; next++) {
				const l = state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]);
				if (state.sCount[next] < state.blkIndent) break;
				if (l.trimEnd().endsWith('$$')) { found = true; break; }
			}
			if (!found) return false;
			const lastLine = state.src.slice(state.bMarks[next] + state.tShift[next], state.eMarks[next]).trimEnd().slice(0, -2);
			content = [first, state.getLines(startLine + 1, next, state.blkIndent, false).replace(/\n$/, ''), lastLine].filter((x, i) => i === 1 ? next > startLine + 1 : true).join('\n');
		}
		if (silent) return true;
		const t = state.push('math_block', 'math', 0); t.content = content; t.map = [startLine, next + 1]; t.block = true;
		state.line = next + 1;
		return true;
	}, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
	md.renderer.rules.math_inline = (tk, i) => tex(tk[i].content, tk[i].meta.display);
	md.renderer.rules.math_block = (tk, i) => tex(tk[i].content.trim(), true) + '\n';
}

// An embed on a line of its own renders as a block: the paragraph around it is split so no <div> sits in a <p>.
function embedBlocks(md) {
	const isEmbedLine = (seg) => { const k = seg.filter((c) => !(c.type === 'text' && !c.content.trim())); return k.length === 1 && k[0].type === 'wikilink' && k[0].meta.embed; };
	md.core.ruler.push('embed-blocks', (state) => {
		const tk = state.tokens; const out = [];
		for (let i = 0; i < tk.length; i++) {
			const t = tk[i];
			if (t.type !== 'inline' || tk[i - 1]?.type !== 'paragraph_open' || !(t.children || []).some((c) => c.type === 'wikilink' && c.meta.embed)) { out.push(t); continue; }
			const segs = [[]];
			for (const c of t.children) { if (c.type === 'softbreak' || c.type === 'hardbreak') segs.push([]); else segs[segs.length - 1].push(c); }
			if (!segs.some(isEmbedLine)) { out.push(t); continue; }
			const open = out.pop(); const close = tk[++i];
			let text = [];
			const flush = () => {
				while (text.length && text[text.length - 1].type === 'softbreak') text.pop();
				if (!text.length) return;
				const o = new state.Token('paragraph_open', 'p', 1); o.block = true; o.map = open.map; o.level = open.level;
				const inl = new state.Token('inline', '', 0); inl.children = text; inl.content = ''; inl.level = open.level + 1;
				const cl = new state.Token('paragraph_close', 'p', -1); cl.block = true; cl.level = open.level;
				out.push(o, inl, cl); text = [];
			};
			for (const seg of segs) {
				if (isEmbedLine(seg)) { flush(); const inl = new state.Token('inline', '', 0); inl.children = seg.filter((c) => c.type === 'wikilink'); inl.content = ''; out.push(inl); }
				else { if (text.length) { const br = new state.Token('softbreak', 'br', 0); text.push(br); } text.push(...seg); }
			}
			flush();
			void close;
		}
		state.tokens = out;
	});
}

function headingIds(md) {
	md.core.ruler.after('inline', 'heading-ids', (state) => {
		const seen = new Map();
		const outline = [];
		const tk = state.tokens;
		for (let i = 0; i < tk.length; i++) {
			if (tk[i].type !== 'heading_open') continue;
			const text = tk[i + 1].children.filter((c) => c.type === 'text' || c.type === 'code_inline').map((c) => c.content).join('');
			let id = slugify(text);
			const k = seen.get(id) || 0; seen.set(id, k + 1);
			if (k) id += '-' + k;
			tk[i].attrSet('id', id);
			outline.push({ level: Number(tk[i].tag.slice(1)), text, id });
		}
		state.env.outline = outline;
	});
}

// Table cell alignment as classes (the CSP allows no inline styles).
function alignClasses(md) {
	md.core.ruler.push('align-classes', (state) => {
		for (const t of state.tokens) {
			if ((t.type === 'th_open' || t.type === 'td_open') && t.attrGet('style')) {
				const a = /text-align:(\w+)/.exec(t.attrGet('style'));
				t.attrs = t.attrs.filter(([k]) => k !== 'style');
				if (a) t.attrJoin('class', 'al-' + a[1]);
			}
		}
	});
}

export function createMarkdown({ breaks = false } = {}) {
	const md = new MarkdownIt({
		html: false, linkify: true, typographer: false, breaks,
		highlight(code, lang) {
			const l = (lang || '').toLowerCase().split(/\s/)[0];
			if (l && hljs.getLanguage(l) && code.length < 200000) {
				try { return `<pre class="hljs"><code class="language-${esc(l)}">${hljs.highlight(code, { language: l, ignoreIllegals: true }).value}</code></pre>`; } catch { /* plain */ }
			}
			return `<pre class="hljs"><code>${esc(code)}</code></pre>`;
		},
	});
	md.validateLink = (url) => !/^(javascript|vbscript|file|data):/i.test(url.trim());
	md.use(footnote);
	// ```query blocks: the browser fills them in through the search API, so results follow the viewer's access.
	const defFence = md.renderer.rules.fence;
	md.renderer.rules.fence = (tokens, idx, opts, env, slf) => {
		const t = tokens[idx];
		// ```mermaid blocks: the browser draws them (in a sandboxed frame); the source stays visible if that fails.
		if (t.info.trim().toLowerCase() === 'mermaid') return `<div class="mermaid-block" data-code="${esc(t.content.slice(0, 50000))}"><pre class="mermaid-src"><code>${esc(t.content)}</code></pre></div>\n`;
		// ```base blocks: a base written inline, run on the server with the viewer's access (env.baseBlock).
		if (t.info.trim().toLowerCase() === 'base' && env.baseBlock) { const h = env.baseBlock(t.content, env); if (h != null) return h; }
		if (t.info.trim().toLowerCase() === 'query') return `<div class="query-block" data-query="${esc(t.content.trim().slice(0, 500))}"><p class="muted">Search: <code>${esc(t.content.trim().slice(0, 200))}</code></p></div>\n`;
		return defFence(tokens, idx, opts, env, slf);
	};
	wikilinkPlugin(md); tagPlugin(md); calloutPlugin(md); taskPlugin(md); blockIds(md); headingIds(md); alignClasses(md); highlightPlugin(md); mathPlugin(md); embedBlocks(md);
	// Footnote back-links: a plain arrow (no emoji variation selector), labelled for screen readers.
	md.renderer.rules.footnote_anchor = (tokens, idx, opts, env, slf) => {
		let id = slf.rules.footnote_anchor_name(tokens, idx, opts, env, slf);
		if (tokens[idx].meta.subId > 0) id += ':' + tokens[idx].meta.subId;
		return ` <a href="#fnref${id}" class="footnote-backref" aria-label="Back to the text">↩</a>`;
	};

	const defLink = md.renderer.rules.link_open || ((t, i, o, e, s) => s.renderToken(t, i, o));
	md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
		const t = tokens[idx];
		const href = t.attrGet('href') || '';
		if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
			t.attrSet('rel', 'noopener noreferrer nofollow');
			t.attrJoin('class', 'ext');
		} else if (href && !href.startsWith('#') && !href.startsWith('/') && env.resolveRel) {
			const r = env.resolveRel(href, env.fromPath);
			let hash = r?.hash || ''; try { hash = decodeURIComponent(hash); } catch { /* keep */ }
			if (r && r.hidden) { t.attrSet('href', '#'); t.attrJoin('class', 'wl wl-private'); }
			else if (r && r.path) { t.attrSet('href', noteHref(r.path, hash)); t.attrJoin('class', 'wl'); t.attrSet('data-path', r.path); }
			else { t.attrJoin('class', 'wl-missing'); }
		}
		return defLink(tokens, idx, opts, env, self);
	};
	// Images in the vault are shown (if the viewer may read them); others sites are blocked by the CSP,
	// so they get a labelled placeholder with a link.
	md.renderer.rules.image = (tokens, idx, opts, env) => {
		const t = tokens[idx];
		const src = t.attrGet('src') || '';
		let alt = t.children?.map((c) => c.content).join('') || src.split('/').pop();
		// ![250](x.png) and ![alt|250x100](x.png) set the size, as in Obsidian.
		let size = '';
		const sm = /^(?:(.*)\|)?(\d{1,4}(?:x\d{1,4})?)$/.exec(alt);
		if (sm) { size = sm[2]; alt = sm[1] || src.split('/').pop(); }
		const im = env?.image ? env.image(src, env.fromPath, false) : null;
		if (im?.src) return `<img class="vault-img" src="${esc(im.src)}" alt="${esc(alt)}" loading="lazy"${sizeAttrs(size)}>`;
		const link = /^https?:/i.test(src) ? ` <a class="ext" rel="noopener noreferrer nofollow" href="${esc(src)}">open</a>` : '';
		return `<span class="img-ph" title="${esc(src)}">Image: ${esc(alt)}${link}</span>`;
	};
	return md;
}

const shared = createMarkdown();
const soft = createMarkdown({ breaks: true });

/** Render a note body (no front-matter). env: { fromPath, resolve, resolveRel, image, embed, media, tasks,
 *  softBreaks (single newlines become line breaks), embedStack, docId }. */
export function renderBody(body, env = {}) {
	const e = { ...env, outline: [] };
	const html = (env.softBreaks ? soft : shared).render(stripComments(body), e);
	return { html, outline: e.outline };
}

/** Render a markdown document. */
export function renderMarkdown(text, env = {}) {
	const { fm, body } = splitFrontMatter(text);
	const r = renderBody(body, env);
	let css = fm.cssclasses ?? fm.cssclass ?? [];
	if (typeof css === 'string') css = css.split(/[\s,]+/);
	const cssclasses = (Array.isArray(css) ? css : []).map((c) => String(c)).filter((c) => /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(c)).slice(0, 10);
	return { html: r.html, outline: r.outline, fm, cssclasses };
}

/** Body lines (0-based, after the front-matter) of each task, in the order the checkboxes are numbered. */
export function taskLines(body) {
	const env = { taskLines: [] };
	shared.parse(stripComments(body), env);
	return env.taskLines;
}

export function renderPlain(text) {
	return `<pre class="plain">${esc(text)}</pre>`;
}

export function firstHeading(body) {
	const m = /^#\s+(.+?)\s*#*\s*$/m.exec(body.replace(/```[\s\S]*?```/g, ''));
	// Strip emphasis/code marks, but keep underscores inside words (dnaie_md, snake_case).
	return m ? m[1].replace(/[*`]/g, '').replace(/(^|[^\p{L}\p{N}_])_+|_+(?=[^\p{L}\p{N}_]|$)/gu, '$1').trim() : '';
}
