// SPDX-License-Identifier: Apache-2.0
// Obsidian Bases (.base files), read-only: our own parser and evaluator for the expression language (never eval).
// Supports comparisons, && || ! (and/or/not), arithmetic, file.* / note.* / formula.* / this, list literals, and the
// common functions and methods. Anything else raises Unsupported, which a cell shows as "not supported here"
// (never guessed). Rows come only from notes the caller passes in (the server passes notes the viewer can read).
// Code by JustSimplyDnaie (https://dnaie.com).
import YAML from 'yaml';
import * as D from './dates.mjs';

export class Unsupported extends Error { constructor(what) { super(`${what} is not supported here`); this.what = what; } }
class BaseError extends Error {}

// ---------- tokenizer + parser ----------
const OPS = ['&&', '||', '==', '!=', '>=', '<=', '!', '>', '<', '+', '-', '*', '/', '%', '(', ')', '[', ']', ',', '.'];
function tokenize(src) {
	const s = String(src); const out = []; let i = 0;
	if (s.length > 2000) throw new BaseError('Expression too long');
	while (i < s.length) {
		const c = s[i];
		if (/\s/.test(c)) { i++; continue; }
		if (c === '"' || c === "'") {
			let j = i + 1, v = '';
			while (j < s.length && s[j] !== c) { if (s[j] === '\\' && j + 1 < s.length) { j++; v += { n: '\n', t: '\t' }[s[j]] ?? s[j]; } else v += s[j]; j++; }
			if (j >= s.length) throw new BaseError('Unclosed string');
			out.push({ t: 'str', v }); i = j + 1; continue;
		}
		const num = /^\d+(\.\d+)?/.exec(s.slice(i));
		if (num) { out.push({ t: 'num', v: Number(num[0]) }); i += num[0].length; continue; }
		const id = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(s.slice(i));
		if (id) { out.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
		const op = OPS.find((o) => s.startsWith(o, i)) || (s.startsWith('===', i) ? '===' : s.startsWith('!==', i) ? '!==' : null);
		const op3 = s.startsWith('===', i) ? '==' : s.startsWith('!==', i) ? '!=' : null;
		if (op3) { out.push({ t: 'op', v: op3 }); i += 3; continue; }
		if (op) { out.push({ t: 'op', v: op }); i += op.length; continue; }
		throw new BaseError(`Unexpected "${c}"`);
	}
	return out;
}
export function parse(src) {
	const tk = tokenize(src); let p = 0;
	const peek = () => tk[p], next = () => tk[p++];
	const isOp = (v) => tk[p] && tk[p].t === 'op' && tk[p].v === v;
	const isWord = (v) => tk[p] && tk[p].t === 'id' && tk[p].v === v;
	const expect = (v) => { if (!isOp(v)) throw new BaseError(`Expected "${v}"`); p++; };
	const bin = (sub, ops, words = {}) => () => {
		let l = sub();
		for (;;) {
			const t = peek(); if (!t) return l;
			const op = t.t === 'op' && ops.includes(t.v) ? t.v : t.t === 'id' && words[t.v] ? words[t.v] : null;
			if (!op) return l;
			p++; l = { k: 'bin', op, l, r: sub() };
		}
	};
	const primary = () => {
		const t = next(); if (!t) throw new BaseError('Unexpected end');
		if (t.t === 'num') return { k: 'lit', v: t.v };
		if (t.t === 'str') return { k: 'lit', v: t.v };
		if (t.t === 'id') { if (t.v === 'true' || t.v === 'false') return { k: 'lit', v: t.v === 'true' }; if (t.v === 'null') return { k: 'lit', v: null }; return { k: 'id', v: t.v }; }
		if (t.v === '(') { const e = expr(); expect(')'); return e; }
		if (t.v === '[') { const items = []; if (!isOp(']')) { do items.push(expr()); while (isOp(',') && ++p); } expect(']'); return { k: 'list', items }; }
		throw new BaseError(`Unexpected "${t.v}"`);
	};
	const postfix = () => {
		let e = primary();
		for (;;) {
			if (isOp('.')) { p++; const t = next(); if (!t || t.t !== 'id') throw new BaseError('Expected a name after "."'); e = { k: 'mem', o: e, name: t.v }; }
			else if (isOp('[')) { p++; const i = expr(); expect(']'); e = { k: 'idx', o: e, i }; }
			else if (isOp('(')) { p++; const args = []; if (!isOp(')')) { do args.push(expr()); while (isOp(',') && ++p); } expect(')'); e = { k: 'call', f: e, args }; }
			else return e;
		}
	};
	const unary = () => { if (isOp('!') || isWord('not')) { p++; return { k: 'not', e: unary() }; } if (isOp('-')) { p++; return { k: 'neg', e: unary() }; } return postfix(); };
	const mul = bin(unary, ['*', '/', '%']);
	const add = bin(mul, ['+', '-']);
	const cmp = bin(add, ['>', '<', '>=', '<=']);
	const eq = bin(cmp, ['==', '!=']);
	const and = bin(eq, ['&&'], { and: '&&' });
	const or = bin(and, ['||'], { or: '||' });
	const expr = or;
	const e = expr();
	if (p < tk.length) throw new BaseError(`Unexpected "${tk[p].v}"`);
	return e;
}

// ---------- values ----------
const DUR_UNITS = { ms: 1, millisecond: 1, milliseconds: 1, s: 1000, sec: 1000, second: 1000, seconds: 1000, m: 60000, min: 60000, minute: 60000, minutes: 60000,
	h: 3600000, hr: 3600000, hour: 3600000, hours: 3600000, d: 86400000, day: 86400000, days: 86400000, w: 604800000, week: 604800000, weeks: 604800000,
	M: 2629800000, month: 2629800000, months: 2629800000, y: 31557600000, year: 31557600000, years: 31557600000 };
function durationOf(s) {
	const m = /^\s*(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*$/.exec(String(s));
	if (!m) return null;
	const u = DUR_UNITS[m[2]] ?? DUR_UNITS[m[2].toLowerCase()];
	return u ? { dur: Number(m[1]) * u } : null;
}
/** Dates are wall-clock times kept as UTC instants ({ y, m, d } of the note = that UTC day). */
function dateOf(x) {
	if (x instanceof Date) return x;
	if (typeof x !== 'string') return null;
	const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(x.trim());
	if (!m) return null;
	const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
	if (m[4]) d.hasTime = true;
	return Number.isNaN(+d) ? null : d;
}
const isDate = (x) => x instanceof Date;
const isLink = (x) => x && typeof x === 'object' && 'link' in x;
const isDur = (x) => x && typeof x === 'object' && 'dur' in x;
const truthy = (x) => !(x === null || x === undefined || x === false || x === 0 || x === '' || (Array.isArray(x) && !x.length));
const empty = (x) => x === null || x === undefined || x === '' || (Array.isArray(x) && !x.length) || (typeof x === 'object' && !isDate(x) && !isLink(x) && !isDur(x) && !Array.isArray(x) && !Object.keys(x).length);
export function toText(x) {
	if (x === null || x === undefined) return '';
	if (isDate(x)) return x.hasTime ? x.toISOString().slice(0, 16).replace('T', ' ') : x.toISOString().slice(0, 10);
	if (isLink(x)) return x.text || x.link;
	if (typeof x === 'object' && x.$file) return x.$file.basename || '';
	if (typeof x === 'object' && Object.keys(x).some((k) => k.startsWith('$'))) return '';
	if (isDur(x)) return `${Math.round(x.dur / 86400000 * 10) / 10} days`;
	if (Array.isArray(x)) return x.map(toText).join(', ');
	if (typeof x === 'object') return JSON.stringify(x);
	return String(x);
}
const wall = (d) => ({ y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds() });
function cmpVals(a, b) {
	if (isDate(a) || isDate(b)) { const x = dateOf(a), y = dateOf(b); if (x && y) return +x - +y; }
	if (isDur(a) && isDur(b)) return a.dur - b.dur;
	if (typeof a === 'number' && typeof b === 'number') return a - b;
	if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && !Number.isNaN(Number(b))) return a - Number(b);
	if (typeof b === 'number' && typeof a === 'string' && a.trim() !== '' && !Number.isNaN(Number(a))) return Number(a) - b;
	return toText(a).localeCompare(toText(b), 'en', { numeric: true, sensitivity: 'base' });
}
function equal(a, b) {
	if (a == null || b == null) return (a ?? null) === (b ?? null) || (empty(a) && empty(b));
	if (isLink(a) || isLink(b)) return toText(a).toLowerCase() === toText(b).toLowerCase() || (isLink(a) && isLink(b) && a.link === b.link);
	if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
	if (isDate(a) || isDate(b)) { const x = dateOf(a), y = dateOf(b); return !!x && !!y && +x === +y; }
	if (typeof a === 'boolean' || typeof b === 'boolean') return a === b;
	return cmpVals(a, b) === 0 && typeof a === typeof b ? true : typeof a !== typeof b ? String(a) === String(b) : false;
}

// ---------- evaluation ----------
/** ctx: { note: front-matter object, file: { name, basename, path, folder, ext, size, mtime, ctime, tags, links, backlinks },
 *  formulas: { name: source }, thisCtx, resolveLink(text) -> path|null, now } */
export function evaluate(node, ctx, budget = { n: 0 }) {
	if (++budget.n > 20000) throw new BaseError('Expression too complex');
	const ev = (x) => evaluate(x, ctx, budget);
	switch (node.k) {
	case 'lit': return node.v;
	case 'list': return node.items.map(ev);
	case 'id': {
		const n = node.v;
		if (n === 'file') return { $file: ctx.file };
		if (n === 'note') return { $note: ctx.note };
		if (n === 'formula') return { $formula: ctx };
		if (n === 'this') return { $this: ctx.thisCtx };
		if (FUNCS[n]) return { $func: n };
		return prop(ctx.note, n);
	}
	case 'not': return !truthy(ev(node.e));
	case 'neg': { const v = ev(node.e); if (typeof v === 'number') return -v; throw new Unsupported('"-" on that value'); }
	case 'bin': {
		if (node.op === '&&') return truthy(ev(node.l)) && truthy(ev(node.r));
		if (node.op === '||') { const l = ev(node.l); return truthy(l) ? l : ev(node.r); }
		const l = ev(node.l), r = ev(node.r);
		switch (node.op) {
		case '==': return equal(l, r);
		case '!=': return !equal(l, r);
		case '>': return l != null && r != null && cmpVals(l, r) > 0;
		case '<': return l != null && r != null && cmpVals(l, r) < 0;
		case '>=': return l != null && r != null && cmpVals(l, r) >= 0;
		case '<=': return l != null && r != null && cmpVals(l, r) <= 0;
		case '+': case '-': {
			if (isDate(l) || (typeof l === 'string' && dateOf(l) && (isDur(r) || durationOf(r)))) {
				const d = dateOf(l); const du = isDur(r) ? r : durationOf(r);
				if (du) { const o = new Date(+d + (node.op === '+' ? du.dur : -du.dur)); o.hasTime = d.hasTime || du.dur % 86400000 !== 0; return o; }
				if (node.op === '-' && dateOf(r)) return +d - +dateOf(r);
			}
			if (node.op === '+' && (typeof l === 'string' || typeof r === 'string')) return toText(l) + toText(r);
			if (typeof l === 'number' && typeof r === 'number') return node.op === '+' ? l + r : l - r;
			if (l == null || r == null) return null;
			throw new Unsupported(`"${node.op}" on these values`);
		}
		case '*': case '/': case '%': {
			if (l == null || r == null) return null;
			const a = Number(l), b = Number(r);
			if (typeof l === 'boolean' || typeof r === 'boolean' || Number.isNaN(a) || Number.isNaN(b)) throw new Unsupported(`"${node.op}" on these values`);
			return node.op === '*' ? a * b : node.op === '/' ? (b === 0 ? null : a / b) : (b === 0 ? null : a % b);
		}
		}
		throw new Unsupported(node.op);
	}
	case 'idx': {
		const o = ev(node.o), i = ev(node.i);
		if (o && o.$note) return prop(o.$note, String(i));
		if (o && o.$formula) return formula(String(i), ctx, budget);
		if (Array.isArray(o) && typeof i === 'number') return o[i < 0 ? o.length + i : i] ?? null;
		if (o && typeof o === 'object' && !isDate(o) && typeof i === 'string' && Object.prototype.hasOwnProperty.call(o, i) && !i.startsWith('$')) return normal(o[i]);
		return null;
	}
	case 'mem': {
		const o = ev(node.o);
		if (o && o.$note) return prop(o.$note, node.name);
		if (o && o.$formula) return formula(node.name, ctx, budget);
		if (o && o.$file) return fileProp(o.$file, node.name, ctx);
		if (o && o.$this) {
			const t = o.$this || {};
			if (node.name === 'file') return { $file: t.file || {} };
			if (node.name === 'note') return { $note: t.note || {} };
			return prop(t.note || {}, node.name);
		}
		// Value properties (no parentheses): list/text length, date parts.
		if (node.name === 'length' && (typeof o === 'string' || Array.isArray(o))) return o.length;
		if (isDate(o) && ['year', 'month', 'day', 'hour', 'minute', 'second'].includes(node.name)) return method(o, node.name, [], ctx);
		if (o && typeof o === 'object' && !Array.isArray(o) && !isDate(o) && !isLink(o) && !isDur(o) && Object.prototype.hasOwnProperty.call(o, node.name) && !String(node.name).startsWith('$')) return normal(o[node.name]);
		return { $method: node.name, $on: o };
	}
	case 'call': {
		const f = ev(node.f);
		const args = node.args.map(ev);
		if (f && f.$func) return FUNCS[f.$func](args, ctx);
		if (f && f.$method) return method(f.$on, f.$method, args, ctx);
		if (f && f.$fileMethod) return fileMethod(f.$fileMethod, f.file, args, ctx);
		throw new Unsupported('That call');
	}
	}
	throw new Unsupported(node.k);
}
function prop(obj, name) {
	if (!obj) return null;
	if (Object.prototype.hasOwnProperty.call(obj, name)) return normal(obj[name]);
	const k = Object.keys(obj).find((x) => x.toLowerCase() === name.toLowerCase());
	return k === undefined ? null : normal(obj[k]);
}
function normal(v) {
	if (typeof v === 'string') { const m = /^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]$/.exec(v.trim()); if (m) return { link: m[1].trim(), text: (m[2] || m[1]).trim(), unresolved: true }; }
	if (Array.isArray(v)) return v.map(normal);
	return v ?? null;
}
const formulaCache = new WeakMap();
function formula(name, ctx, budget) {
	const src = ctx.formulas?.[name];
	if (src === undefined) return null;
	ctx.$stack = ctx.$stack || [];
	if (ctx.$stack.includes(name) || ctx.$stack.length > 20) throw new BaseError(`Formula ${name} refers to itself`);
	ctx.$stack.push(name);
	try {
		let cache = formulaCache.get(ctx); if (!cache) { cache = new Map(); formulaCache.set(ctx, cache); }
		if (cache.has(name)) return cache.get(name);
		const v = evaluate(compiled(String(src)), ctx, budget);
		cache.set(name, v);
		return v;
	} finally { ctx.$stack.pop(); }
}
const compiledCache = new Map();
export function compiled(src) {
	let c = compiledCache.get(src);
	if (!c) { c = parse(src); if (compiledCache.size > 500) compiledCache.clear(); compiledCache.set(src, c); }
	return c;
}
function fileProp(f, name, ctx) {
	switch (name) {
	case 'name': return f.name ?? null;
	case 'basename': return f.basename ?? null;
	case 'path': return f.path ?? null;
	case 'folder': return f.folder ?? null;
	case 'ext': return f.ext ?? null;
	case 'size': return f.size ?? null;
	case 'mtime': return f.mtime ? Object.assign(new Date(f.mtime), { hasTime: true }) : null;
	case 'ctime': return f.ctime ? Object.assign(new Date(f.ctime), { hasTime: true }) : null;
	case 'tags': return f.tags || [];
	case 'links': return (f.links || []).map((l) => ({ ...l }));
	case 'backlinks': return (f.backlinks || []).map((l) => ({ ...l }));
	case 'properties': return ctx.note || {};
	case 'hasTag': case 'hasLink': case 'inFolder': case 'hasProperty': case 'asLink': return { $fileMethod: name, file: f };
	}
	throw new Unsupported(`file.${name}`);
}
function fileMethod(name, f, args, ctx) {
	switch (name) {
	case 'hasTag': { const tags = (f.tags || []).map((t) => t.toLowerCase()); return args.some((a) => { const t = String(a).replace(/^#/, '').toLowerCase(); return tags.some((x) => x === t || x.startsWith(t + '/')); }); }
	case 'inFolder': { const want = String(args[0] ?? '').replace(/^\/+|\/+$/g, ''); return !want || f.folder === want || String(f.folder || '').startsWith(want + '/'); }
	case 'hasProperty': return ctx.note && Object.prototype.hasOwnProperty.call(ctx.note, String(args[0]));
	case 'hasLink': {
		const want = args[0]; const target = isLink(want) ? (want.path || ctx.resolveLink?.(want.link)) : ctx.resolveLink?.(String(want));
		return !!target && (f.links || []).some((l) => l.path === target);
	}
	case 'asLink': return { link: f.basename, path: f.path, text: args[0] != null ? String(args[0]) : f.basename };
	}
	throw new Unsupported(`file.${name}()`);
}
const FUNCS = {
	if: ([c, a, b]) => (truthy(c) ? a ?? null : b ?? null),
	now: () => { const n = new Date(); const d = new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate(), n.getHours(), n.getMinutes(), n.getSeconds())); d.hasTime = true; return d; },
	today: () => { const n = new Date(); return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())); },
	date: ([s]) => dateOf(s),
	duration: ([s]) => durationOf(s),
	number: ([x]) => { if (typeof x === 'boolean') return x ? 1 : 0; if (isDate(x)) return +x; const n = Number(x); return x === null || x === '' || Number.isNaN(n) ? null : n; },
	link: ([p, t], ctx) => { const s = isLink(p) ? p.link : String(p ?? ''); const path = ctx.resolveLink?.(s) || null; return { link: s, path, text: t != null ? toText(t) : s }; },
	list: ([x]) => (Array.isArray(x) ? x : x == null ? [] : [x]),
	max: (a) => { const l = a.flat().filter((x) => x != null); return l.length ? l.reduce((m, x) => (cmpVals(x, m) > 0 ? x : m)) : null; },
	min: (a) => { const l = a.flat().filter((x) => x != null); return l.length ? l.reduce((m, x) => (cmpVals(x, m) < 0 ? x : m)) : null; },
};
function method(o, name, a, ctx) {
	// Any value
	if (name === 'isEmpty') return empty(o);
	if (name === 'isTruthy') return truthy(o);
	if (name === 'toString') return toText(o);
	if (name === 'isType') { const t = String(a[0] || '').toLowerCase(); return t === 'null' ? o == null : t === 'string' ? typeof o === 'string' : t === 'number' ? typeof o === 'number' : t === 'boolean' ? typeof o === 'boolean' : t === 'date' ? isDate(o) : t === 'list' ? Array.isArray(o) : t === 'link' ? isLink(o) : false; }
	if (name === 'length') { if (typeof o === 'string' || Array.isArray(o)) return o.length; return null; }
	if (o == null) return null;
	if (Array.isArray(o)) {
		switch (name) {
		case 'contains': return o.some((x) => equal(x, a[0]));
		case 'containsAll': return a.every((y) => o.some((x) => equal(x, y)));
		case 'containsAny': return a.some((y) => o.some((x) => equal(x, y)));
		case 'join': return o.map(toText).join(a[0] != null ? String(a[0]) : ', ');
		case 'reverse': return [...o].reverse();
		case 'sort': return [...o].sort(cmpVals);
		case 'unique': { const out = []; for (const x of o) if (!out.some((y) => equal(x, y))) out.push(x); return out; }
		case 'flat': return o.flat(Infinity);
		case 'slice': return o.slice(a[0] ?? 0, a[1] ?? undefined);
		}
		throw new Unsupported(`list.${name}()`);
	}
	if (isDate(o)) {
		switch (name) {
		case 'year': return o.getUTCFullYear(); case 'month': return o.getUTCMonth() + 1; case 'day': return o.getUTCDate();
		case 'hour': return o.getUTCHours(); case 'minute': return o.getUTCMinutes(); case 'second': return o.getUTCSeconds();
		case 'format': return D.format(wall(o), String(a[0] || 'YYYY-MM-DD'));
		case 'date': return new Date(Date.UTC(o.getUTCFullYear(), o.getUTCMonth(), o.getUTCDate()));
		case 'time': return D.format(wall(o), 'HH:mm:ss');
		}
		throw new Unsupported(`date.${name}()`);
	}
	if (typeof o === 'number') {
		switch (name) {
		case 'toFixed': return o.toFixed(Math.max(0, Math.min(10, Number(a[0]) || 0)));
		case 'round': { const p = 10 ** Math.max(0, Math.min(10, Number(a[0]) || 0)); return Math.round(o * p) / p; }
		case 'floor': return Math.floor(o); case 'ceil': return Math.ceil(o); case 'abs': return Math.abs(o);
		}
		throw new Unsupported(`number.${name}()`);
	}
	if (isLink(o)) {
		if (name === 'asFile') throw new Unsupported('link.asFile()');
		return method(toText(o), name, a, ctx);
	}
	if (typeof o === 'string') {
		switch (name) {
		case 'contains': return o.toLowerCase().includes(String(a[0] ?? '').toLowerCase());
		case 'containsAll': return a.every((x) => o.toLowerCase().includes(String(x).toLowerCase()));
		case 'containsAny': return a.some((x) => o.toLowerCase().includes(String(x).toLowerCase()));
		case 'startsWith': return o.startsWith(String(a[0] ?? ''));
		case 'endsWith': return o.endsWith(String(a[0] ?? ''));
		case 'lower': return o.toLowerCase(); case 'upper': return o.toUpperCase();
		case 'title': return o.replace(/\p{L}[\p{L}'’]*/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
		case 'trim': return o.trim();
		case 'replace': return o.split(String(a[0] ?? '')).join(String(a[1] ?? ''));
		case 'split': return o.split(String(a[0] ?? ','));
		case 'slice': return o.slice(a[0] ?? 0, a[1] ?? undefined);
		}
		throw new Unsupported(`text.${name}()`);
	}
	if (typeof o === 'boolean') throw new Unsupported(`boolean.${name}()`);
	throw new Unsupported(`.${name}()`);
}

// ---------- the .base file ----------
/** Filters: a string expression, or { and: [...] } / { or: [...] } / { not: [...] } trees. */
function passes(f, ctx) {
	if (f == null) return true;
	if (typeof f === 'string') return truthy(evaluate(compiled(f), ctx));
	if (typeof f === 'boolean') return f;
	if (Array.isArray(f)) return f.every((x) => passes(x, ctx));
	if (typeof f === 'object') {
		if (Array.isArray(f.and)) return f.and.every((x) => passes(x, ctx));
		if (Array.isArray(f.or)) return f.or.some((x) => passes(x, ctx));
		if (Array.isArray(f.not)) return !f.not.some((x) => passes(x, ctx));
		throw new Unsupported('That filter');
	}
	throw new Unsupported('That filter');
}
export const VIEW_TYPES = ['table', 'cards', 'list'];
export function readBase(text) {
	let y;
	try { y = YAML.parse(String(text || ''), { maxAliasCount: 10 }) || {}; } catch (e) { return { error: 'This base file has a YAML error: ' + String(e.message).split('\n')[0].slice(0, 160) }; }
	if (typeof y !== 'object' || Array.isArray(y)) return { error: 'This base file is not a map of settings' };
	const views = Array.isArray(y.views) && y.views.length ? y.views.filter((v) => v && typeof v === 'object') : [{ type: 'table', name: 'Table' }];
	return { base: y, views: views.map((v, i) => ({ ...v, name: String(v.name || `View ${i + 1}`), type: String(v.type || 'table') })) };
}
const label = (base, id) => {
	const p = base.properties?.[id] || base.properties?.[id.replace(/^note\./, '')];
	if (p && typeof p === 'object' && p.displayName) return String(p.displayName);
	const bare = id.replace(/^(note|formula)\./, '');
	return id === 'file.name' ? 'Name' : id.startsWith('file.') ? bare.slice(5) : bare;
};
function valueOf(id, ctx) {
	const src = id.startsWith('file.') || id.startsWith('note.') || id.startsWith('formula.') || id.startsWith('this.') ? id : 'note.' + id;
	if (/^note\./.test(src) && !/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(src.slice(5))) return prop(ctx.note, src.slice(5));
	if (/^formula\./.test(src) && !/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(src.slice(8))) return formula(src.slice(8), ctx, { n: 0 });
	return evaluate(compiled(src), ctx);
}
function cell(id, ctx) {
	try {
		let v = valueOf(id, ctx);
		// Internal objects (file, note, formula, a method without its call) are never handed out.
		if (v && typeof v === 'object' && v.$file) v = { link: v.$file.basename, path: v.$file.path, text: v.$file.basename };
		else if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).some((k) => k.startsWith('$'))) return { unsupported: 'That value is not supported here' };
		return { v };
	} catch (e) { return e instanceof Unsupported ? { unsupported: e.message } : { error: String(e.message || 'Error').slice(0, 120) }; }
}
const SUMMARY = {
	Average: (l) => { const n = l.filter((x) => typeof x === 'number'); return n.length ? Math.round((n.reduce((a, b) => a + b, 0) / n.length) * 100) / 100 : null; },
	Sum: (l) => { const n = l.filter((x) => typeof x === 'number'); return n.length ? n.reduce((a, b) => a + b, 0) : null; },
	Min: (l) => { const n = l.filter((x) => typeof x === 'number'); return n.length ? Math.min(...n) : null; },
	Max: (l) => { const n = l.filter((x) => typeof x === 'number'); return n.length ? Math.max(...n) : null; },
	Range: (l) => { const n = l.filter((x) => typeof x === 'number'); return n.length ? Math.max(...n) - Math.min(...n) : null; },
	Median: (l) => { const n = l.filter((x) => typeof x === 'number').sort((a, b) => a - b); if (!n.length) return null; const m = n.length >> 1; return n.length % 2 ? n[m] : (n[m - 1] + n[m]) / 2; },
	Stddev: (l) => { const n = l.filter((x) => typeof x === 'number'); if (!n.length) return null; const avg = n.reduce((a, b) => a + b, 0) / n.length; return Math.round(Math.sqrt(n.reduce((a, b) => a + (b - avg) ** 2, 0) / n.length) * 100) / 100; },
	Earliest: (l) => { const d = l.map(dateOf).filter(Boolean); return d.length ? d.reduce((a, b) => (+a <= +b ? a : b)) : null; },
	Latest: (l) => { const d = l.map(dateOf).filter(Boolean); return d.length ? d.reduce((a, b) => (+a >= +b ? a : b)) : null; },
	Checked: (l) => l.filter((x) => x === true).length,
	Unchecked: (l) => l.filter((x) => x === false || x == null).length,
	Empty: (l) => l.filter(empty).length,
	Filled: (l) => l.filter((x) => !empty(x)).length,
	Unique: (l) => { const out = []; for (const x of l) if (!empty(x) && !out.some((y) => equal(x, y))) out.push(x); return out.length; },
};

/** Run one view. notes: [{ ctx }] (each ctx as for evaluate). Returns plain data (values are raw; render escapes). */
export function runView(parsed, viewName, notes, { thisCtx = null, maxRows = 2000 } = {}) {
	const { base } = parsed;
	const view = parsed.views.find((v) => v.name === viewName) || parsed.views[0];
	const out = { views: parsed.views.map((v) => ({ name: v.name, type: v.type, supported: VIEW_TYPES.includes(v.type) })), view: { name: view.name, type: view.type }, rows: [], groups: null, columns: [], errors: [] };
	if (!VIEW_TYPES.includes(view.type)) { out.unsupportedView = `The "${view.type}" view is not supported here`; return out; }
	const formulas = base.formulas && typeof base.formulas === 'object' ? base.formulas : {};
	let order = Array.isArray(view.order) && view.order.length ? view.order.map(String) : ['file.name'];
	order = order.slice(0, 40);
	out.columns = order.map((id) => ({ id, label: label(base, id) }));
	let rows = [];
	for (const n of notes) {
		const ctx = { ...n.ctx, formulas, thisCtx };
		try {
			if (!passes(base.filters, ctx) || !passes(view.filters, ctx)) continue;
		} catch (e) {
			const msg = e instanceof Unsupported ? `Filter: ${e.message}` : `Filter error: ${String(e.message).slice(0, 120)}`;
			if (!out.errors.includes(msg)) out.errors.push(msg);
			if (out.errors.length) { out.rows = []; out.total = 0; return out; }
		}
		rows.push({ ctx, path: n.ctx.file.path, title: n.title || n.ctx.file.basename });
		if (rows.length > 20000) break;
	}
	// Sort: [{ property, direction }] (Obsidian 1.9+), else by name.
	const sorts = (Array.isArray(view.sort) ? view.sort : view.sort ? [view.sort] : []).filter((s) => s && s.property).map((s) => ({ id: String(s.property), dir: String(s.direction || 'ASC').toUpperCase() === 'DESC' ? -1 : 1 }));
	const sv = (r, id) => { const c = cell(id, r.ctx); return c.v ?? null; };
	const keyed = rows.map((r) => ({ r, keys: sorts.map((s) => sv(r, s.id)) }));
	keyed.sort((a, b) => {
		for (let i = 0; i < sorts.length; i++) {
			const x = a.keys[i], y = b.keys[i];
			if (x == null && y == null) continue; if (x == null) return 1; if (y == null) return -1;
			const c = cmpVals(x, y); if (c) return c * sorts[i].dir;
		}
		return a.r.title.localeCompare(b.r.title, 'en', { numeric: true });
	});
	rows = keyed.map((k) => k.r);
	out.total = rows.length;
	const limit = Math.max(0, Math.min(maxRows, Number(view.limit) || maxRows));
	if (rows.length > limit) { rows = rows.slice(0, limit); out.limited = true; }
	const shaped = rows.map((r) => ({ path: r.path, title: r.title, cells: order.map((id) => cell(id, r.ctx)), image: view.type === 'cards' && view.image ? cell(String(view.image), r.ctx) : undefined, $ctx: r.ctx }));
	// Summaries: { property: "Average" | ... } per view.
	if (view.summaries && typeof view.summaries === 'object') {
		out.summaries = order.map((id) => {
			const name = view.summaries[id] ?? view.summaries[id.replace(/^note\./, '')];
			if (!name) return null;
			const fn = SUMMARY[String(name)];
			if (!fn) return { label: String(name), unsupported: `${name} is not supported here` };
			const col = order.indexOf(id);
			return { label: String(name), v: fn(shaped.map((r) => r.cells[col].v ?? null)) };
		});
	}
	if (view.groupBy && (view.groupBy.property || typeof view.groupBy === 'string')) {
		const gid = String(view.groupBy.property || view.groupBy), dir = String(view.groupBy.direction || 'ASC').toUpperCase() === 'DESC' ? -1 : 1;
		const groups = new Map();
		for (const r of shaped) { const v = cell(gid, r.$ctx).v ?? null; const k = toText(v); if (!groups.has(k)) groups.set(k, { key: v, label: k, rows: [] }); groups.get(k).rows.push(r); }
		out.groups = [...groups.values()].sort((a, b) => (a.label === '' ? 1 : b.label === '' ? -1 : cmpVals(a.key, b.key) * dir));
		out.groupBy = label(base, gid);
	}
	for (const r of shaped) delete r.$ctx;
	out.rows = shaped;
	if (view.type === 'cards') out.image = view.image ? String(view.image) : '';
	return out;
}
