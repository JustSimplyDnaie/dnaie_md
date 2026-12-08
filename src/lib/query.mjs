// SPDX-License-Identifier: Apache-2.0
// Obsidian-style search queries: words, "phrases", -not, OR, ( ), /regex/, file: path: content: tag: line: block:
// section: task: task-todo: task-done: match-case: ignore-case:, and [property], [property:value], [property:null],
// [n:<5]. parse() builds a tree; matcher() tests one note. Regexes run inside a vm with a time limit (see search in
// server.mjs), never in the main loop unguarded. Code by JustSimplyDnaie (https://dnaie.com).

const OPS = new Set(['file', 'path', 'content', 'tag', 'line', 'block', 'section', 'task', 'task-todo', 'task-done', 'match-case', 'ignore-case']);

/** Does this query use any operator (so the simple full-text search is not enough)? */
export function isAdvanced(q) {
	return /(^|\s)-\S|\bOR\b|[()]|(^|\s)\/.+\/|(^|\s|\()(file|path|content|tag|line|block|section|task|task-todo|task-done|match-case|ignore-case):|\[[^\]]+\]/.test(String(q));
}

function tokenize(q) {
	const out = []; let i = 0; const s = String(q).slice(0, 1000);
	const readValue = () => {
		if (s[i] === '"') { const e = s.indexOf('"', i + 1); const v = s.slice(i + 1, e < 0 ? s.length : e); i = e < 0 ? s.length : e + 1; return { kind: 'phrase', v }; }
		if (s[i] === '/') { const m = /^\/((?:\\.|[^/\\])+)\/([imsu]*)/.exec(s.slice(i)); if (m) { i += m[0].length; return { kind: 'regex', v: m[1], flags: m[2] }; } }
		if (s[i] === '(') { let d = 0, j = i; for (; j < s.length; j++) { if (s[j] === '(') d++; else if (s[j] === ')' && --d === 0) break; } const v = s.slice(i + 1, j); i = j + 1; return { kind: 'group', v }; }
		const m = /^[^\s()]+/.exec(s.slice(i)); i += m ? m[0].length : 1; return { kind: 'word', v: m ? m[0] : '' };
	};
	while (i < s.length) {
		const c = s[i];
		if (/\s/.test(c)) { i++; continue; }
		if (c === '(' || c === ')') { out.push({ t: c }); i++; continue; }
		if (c === '-' && i + 1 < s.length && !/\s/.test(s[i + 1])) { out.push({ t: 'not' }); i++; continue; }
		if (c === '[') {
			const e = s.indexOf(']', i);
			const inner = s.slice(i + 1, e < 0 ? s.length : e); i = e < 0 ? s.length : e + 1;
			const k = inner.indexOf(':');
			out.push({ t: 'prop', key: (k < 0 ? inner : inner.slice(0, k)).trim(), val: k < 0 ? null : inner.slice(k + 1).trim() });
			continue;
		}
		const om = /^([a-z-]+):/.exec(s.slice(i));
		if (om && OPS.has(om[1])) { i += om[0].length; out.push({ t: 'op', op: om[1], ...readValue() }); continue; }
		const v = readValue();
		if (v.kind === 'word' && v.v === 'OR') { out.push({ t: 'or' }); continue; }
		out.push({ t: 'term', ...v });
	}
	return out;
}

/** Parse into { type: 'and'|'or'|'not'|'term'|'op'|'prop', ... }. Throws when there is nothing to search for. */
export function parse(q, depth = 0) {
	if (depth > 6) throw new Error('Too many nested brackets');
	const tree = parseList(tokenize(q), depth);
	if (!tree) throw new Error('Nothing to search for');
	return tree;
}
function parseList(list, depth) {
	const parts = [[]]; let d = 0;
	for (const t of list) { if (t.t === '(') d++; else if (t.t === ')') d--; if (t.t === 'or' && d === 0) parts.push([]); else parts[parts.length - 1].push(t); }
	const ands = parts.map((x) => parseAnd(x, depth)).filter(Boolean);
	return !ands.length ? null : ands.length === 1 ? ands[0] : { type: 'or', xs: ands };
}
function parseAnd(list, depth) {
	let p = 0; const xs = [];
	const primary = () => {
		const t = list[p++];
		if (!t) return null;
		if (t.t === '(') {
			const start = p; let d = 1;
			while (p < list.length && d) { if (list[p].t === '(') d++; else if (list[p].t === ')') d--; p++; }
			if (depth > 5) throw new Error('Too many nested brackets');
			return parseList(list.slice(start, d ? p : p - 1), depth + 1);
		}
		if (t.t === 'not') { const x = primary(); return x && { type: 'not', x }; }
		if (t.t === 'op') return t.kind === 'group' ? { type: 'op', op: t.op, sub: parse(t.v, depth + 1) } : { type: 'op', op: t.op, kind: t.kind, v: t.v, flags: t.flags };
		if (t.t === 'prop') return t.key ? { type: 'prop', key: t.key, val: t.val } : null;
		if (t.t === 'term') return t.v ? { type: 'term', kind: t.kind, v: t.v, flags: t.flags } : null;
		return null;
	};
	while (p < list.length) { const x = primary(); if (x) xs.push(x); }
	return !xs.length ? null : xs.length === 1 ? xs[0] : { type: 'and', xs };
}

/** Plain words and phrases that every match must contain (for a full-text prefilter). */
export function requiredWords(tree) {
	if (!tree) return [];
	if (tree.type === 'term' && (tree.kind === 'word' || tree.kind === 'phrase')) return [tree.v];
	if (tree.type === 'and') return tree.xs.flatMap(requiredWords);
	return [];
}

/** Words to highlight in snippets. */
export function highlightWords(tree, out = []) {
	if (!tree) return out;
	if (tree.type === 'term' && tree.kind !== 'regex') out.push(tree.v);
	else if (tree.type === 'op' && tree.v && tree.kind !== 'regex' && !['file', 'path', 'tag'].includes(tree.op)) out.push(tree.v.replace(/^#/, ''));
	else if (tree.type === 'op' && tree.sub) highlightWords(tree.sub, out);
	else if (tree.xs) tree.xs.forEach((x) => highlightWords(x, out));
	return out;
}

/** All regex sources in the tree (compiled up front so bad patterns fail fast). */
export function regexes(tree, out = []) {
	if (!tree) return out;
	if ((tree.type === 'term' || tree.type === 'op') && tree.kind === 'regex') {
		if (tree.v.length > 200) throw new Error('That pattern is too long (200 characters at most)');
		tree.re = new RegExp(tree.v, [...new Set((tree.flags || '').replace(/[^imsu]/g, ''))].join(''));
		out.push(tree.re);
	}
	if (tree.sub) regexes(tree.sub, out);
	if (tree.x) regexes(tree.x, out);
	if (tree.xs) tree.xs.forEach((x) => regexes(x, out));
	return out;
}

const TASK_RE = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[([^\]\n])\]\s*(.*)$/u;

/** A note prepared for matching: { name, path, body, tags[], fm{} }. Lines, blocks and sections are made lazily. */
export function doc(d) {
	let lines, blocks, sections, tasks;
	return {
		...d,
		get lines() { return lines || (lines = d.body.split('\n')); },
		get blocks() { return blocks || (blocks = d.body.split(/\n\s*\n/)); },
		get sections() { return sections || (sections = d.body.split(/\n(?=#{1,6}\s)/)); },
		get tasks() { return tasks || (tasks = this.lines.map((l) => TASK_RE.exec(l)).filter(Boolean).map((m) => ({ status: m[1], text: m[2] }))); },
	};
}

/** Test a prepared doc against the tree. ctx.caseSensitive is set by match-case:. */
export function matches(tree, d, ctx = { cs: false }) {
	const has = (hay, v) => (ctx.cs ? hay.includes(v) : hay.toLowerCase().includes(String(v).toLowerCase()));
	const leaf = (node, hay) => {
		if (node.kind === 'regex') return node.re.test(hay);
		return has(hay, node.v);
	};
	// Run a sub-query against a piece of text (line:, block:, section:, task:).
	const inText = (node, text) => matches(node.sub || node, doc({ name: '', path: '', body: text, tags: [], fm: {}, contentOnly: true }), ctx);
	switch (tree.type) {
	case 'and': return tree.xs.every((x) => matches(x, d, ctx));
	case 'or': return tree.xs.some((x) => matches(x, d, ctx));
	case 'not': return !matches(tree.x, d, ctx);
	case 'term': return leaf(tree, d.body) || (!d.contentOnly && leaf(tree, d.name));
	case 'prop': {
		const key = Object.keys(d.fm || {}).find((k) => k.toLowerCase() === tree.key.toLowerCase());
		const val = key === undefined ? undefined : d.fm[key];
		if (tree.val === null) return key !== undefined;
		if (tree.val === 'null') return val === undefined || val === null || val === '' || (Array.isArray(val) && !val.length);
		if (val === undefined || val === null) return false;
		const cmp = /^([<>]=?)\s*(-?\d+(?:\.\d+)?)$/.exec(tree.val);
		if (cmp) { const n = Number(val); if (!Number.isFinite(n)) return false; const w = Number(cmp[2]); return { '<': n < w, '<=': n <= w, '>': n > w, '>=': n >= w }[cmp[1]]; }
		const want = tree.val.replace(/^"|"$/g, '');
		const vals = Array.isArray(val) ? val : [val];
		return vals.some((x) => has(typeof x === 'object' ? JSON.stringify(x) : String(x), want));
	}
	case 'op': {
		const sub = tree.sub;
		const one = (hay) => (sub ? inText({ sub }, hay) : leaf(tree, hay));
		switch (tree.op) {
		case 'file': return one(d.name);
		case 'path': return one(d.path);
		case 'content': return sub ? inText({ sub }, d.body) : leaf(tree, d.body);
		case 'tag': { const t = String(tree.v || '').replace(/^#/, '').toLowerCase(); return (d.tags || []).some((x) => { x = x.toLowerCase(); return x === t || x.startsWith(t + '/'); }); }
		case 'line': return d.lines.some(one);
		case 'block': return d.blocks.some(one);
		case 'section': return d.sections.some(one);
		case 'task': return d.tasks.some((t) => one(t.text));
		case 'task-todo': return d.tasks.some((t) => t.status === ' ' && one(t.text));
		case 'task-done': return d.tasks.some((t) => t.status !== ' ' && one(t.text));
		case 'match-case': return sub ? matches(sub, d, { cs: true }) : matches({ type: 'term', kind: tree.kind, v: tree.v, re: tree.re }, d, { cs: true });
		case 'ignore-case': return sub ? matches(sub, d, { cs: false }) : matches({ type: 'term', kind: tree.kind, v: tree.v, re: tree.re }, d, { cs: false });
		default: return false;
		}
	}
	default: return false;
	}
}
