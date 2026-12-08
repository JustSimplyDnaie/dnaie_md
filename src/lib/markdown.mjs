// SPDX-License-Identifier: Apache-2.0
// Markdown rendering: CommonMark + tables + task lists + callouts + [[wikilinks]] + #tags +
// front-matter + code highlighting. Raw HTML in notes is shown as text (html: false), so rendered
// output never carries scripts or styles from a note. Code by JustSimplyDnaie (https://dnaie.com).
import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js';
import YAML from 'yaml';
import { esc, slugify } from './util.mjs';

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

const CALLOUTS = {
	note: 'Note', info: 'Info', tip: 'Tip', hint: 'Tip', important: 'Important', success: 'Success', check: 'Success', done: 'Done',
	question: 'Question', help: 'Question', faq: 'Question', warning: 'Warning', caution: 'Caution', attention: 'Warning',
	failure: 'Failure', fail: 'Failure', missing: 'Missing', danger: 'Danger', error: 'Error', bug: 'Bug', example: 'Example',
	quote: 'Quote', cite: 'Quote', abstract: 'Summary', summary: 'Summary', tldr: 'Summary', todo: 'To do',
};

function noteHref(p, heading) {
	return '/n/' + p.split('/').map(encodeURIComponent).join('/') + (heading ? '#' + slugify(heading) : '');
}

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
			// Obsidian-style image embed: ![[picture.png]] or ![[picture.png|300]].
			const im = env.image(target, env.fromPath, true);
			if (im) return im.src ? `<img class="vault-img" src="${esc(im.src)}" alt="${esc(/^\d+$/.test(alias) ? target : alias || target)}" loading="lazy"${/^\d{1,4}$/.test(alias) ? ` width="${alias}"` : ''}>` : '<span class="img-ph">Image: private</span>';
		}
		if (!target && heading) return `<a class="wl" href="#${esc(slugify(heading))}">${esc(alias || heading)}</a>`;
		const r = env.resolve ? env.resolve(target, env.fromPath) : null;
		const label = alias || (heading ? `${target} › ${heading}` : target);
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
			const title = m[3].trim() || CALLOUTS[type] || type;
			tk[i].attrJoin('class', `callout callout-${esc(kind)}`);
			if (m[2]) tk[i].attrSet('data-fold', m[2]);
			const head = new state.Token('html_block', '', 0);
			head.content = `<div class="callout-title">${esc(title)}</div>\n`;
			inl.content = inl.content.slice(m[0].length);
			tk.splice(i + 1, 0, head);
			if (!inl.content.trim()) { tk.splice(i + 2, 3); }
		}
	});
}

function taskPlugin(md) {
	md.core.ruler.after('inline', 'tasks', (state) => {
		const tk = state.tokens;
		let n = 0;
		for (let i = 2; i < tk.length; i++) {
			if (tk[i].type !== 'inline' || tk[i - 1].type !== 'paragraph_open' || tk[i - 2].type !== 'list_item_open') continue;
			const first = tk[i].children?.[0];
			const m = first && first.type === 'text' && /^\[([ xX])\][ \t]/.exec(first.content);
			if (!m) continue;
			first.content = first.content.slice(m[0].length);
			const box = new state.Token('html_inline', '', 0);
			box.content = `<input type="checkbox" class="task" disabled${m[1] !== ' ' ? ' checked' : ''} data-task="${n++}"> `;
			tk[i].children.unshift(box);
			tk[i - 2].attrJoin('class', 'task-item');
		}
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

export function createMarkdown() {
	const md = new MarkdownIt({
		html: false, linkify: true, typographer: false, breaks: false,
		highlight(code, lang) {
			const l = (lang || '').toLowerCase().split(/\s/)[0];
			if (l && hljs.getLanguage(l) && code.length < 200000) {
				try { return `<pre class="hljs"><code class="language-${esc(l)}">${hljs.highlight(code, { language: l, ignoreIllegals: true }).value}</code></pre>`; } catch { /* plain */ }
			}
			return `<pre class="hljs"><code>${esc(code)}</code></pre>`;
		},
	});
	md.validateLink = (url) => !/^(javascript|vbscript|file|data):/i.test(url.trim());
	wikilinkPlugin(md); tagPlugin(md); calloutPlugin(md); taskPlugin(md); headingIds(md); alignClasses(md);

	const defLink = md.renderer.rules.link_open || ((t, i, o, e, s) => s.renderToken(t, i, o));
	md.renderer.rules.link_open = (tokens, idx, opts, env, self) => {
		const t = tokens[idx];
		const href = t.attrGet('href') || '';
		if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
			t.attrSet('rel', 'noopener noreferrer nofollow');
			t.attrJoin('class', 'ext');
		} else if (href && !href.startsWith('#') && !href.startsWith('/') && env.resolveRel) {
			const r = env.resolveRel(href, env.fromPath);
			if (r && r.hidden) { t.attrSet('href', '#'); t.attrJoin('class', 'wl wl-private'); }
			else if (r && r.path) { t.attrSet('href', noteHref(r.path, r.hash)); t.attrJoin('class', 'wl'); t.attrSet('data-path', r.path); }
			else { t.attrJoin('class', 'wl-missing'); }
		}
		return defLink(tokens, idx, opts, env, self);
	};
	// Images in the vault are shown (if the viewer may read them); others sites are blocked by the CSP,
	// so they get a labelled placeholder with a link.
	md.renderer.rules.image = (tokens, idx, opts, env) => {
		const t = tokens[idx];
		const src = t.attrGet('src') || '';
		const alt = t.children?.map((c) => c.content).join('') || src.split('/').pop();
		const im = env?.image ? env.image(src, env.fromPath, false) : null;
		if (im?.src) return `<img class="vault-img" src="${esc(im.src)}" alt="${esc(alt)}" loading="lazy">`;
		const link = /^https?:/i.test(src) ? ` <a class="ext" rel="noopener noreferrer nofollow" href="${esc(src)}">open</a>` : '';
		return `<span class="img-ph" title="${esc(src)}">Image: ${esc(alt)}${link}</span>`;
	};
	return md;
}

const shared = createMarkdown();

/** Render a markdown document. env: { fromPath, resolve(target, from), resolveRel(href, from) }. */
export function renderMarkdown(text, env = {}) {
	const { fm, body } = splitFrontMatter(text);
	const e = { ...env, outline: [] };
	const html = shared.render(body, e);
	return { html, outline: e.outline, fm };
}

export function renderPlain(text) {
	return `<pre class="plain">${esc(text)}</pre>`;
}

export function firstHeading(body) {
	const m = /^#\s+(.+?)\s*#*\s*$/m.exec(body.replace(/```[\s\S]*?```/g, ''));
	return m ? m[1].replace(/[*_`]/g, '').trim() : '';
}
