// SPDX-License-Identifier: Apache-2.0
// Properties (front-matter) for the typed editor. Changes are spliced into the YAML text at the exact source range
// of the value, so key order, comments, quoting, indentation and line endings elsewhere stay byte-identical
// (as Obsidian does; see docs/OBSIDIAN-GAP.md section 3). Every result is parsed again and checked before use.
// Code by JustSimplyDnaie (https://dnaie.com).
import YAML from 'yaml';

export const PROP_TYPES = ['text', 'multitext', 'number', 'checkbox', 'date', 'datetime', 'tags', 'aliases'];
const BUILTIN = { tags: 'tags', tag: 'tags', aliases: 'aliases', alias: 'aliases', cssclasses: 'multitext', cssclass: 'multitext' };
const DATE = /^\d{4}-\d{2}-\d{2}$/, DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/** Where the front-matter sits in the note: { start, end, raw, nl } (start/end = offsets of the YAML text), or null. */
export function fmSpan(text) {
	const m = /^(﻿?---(\r?\n))([\s\S]*?)(\r?\n)(?:---|\.\.\.)(?:\r?\n|$)/.exec(text);
	if (!m) {
		const e = /^(﻿?---(\r?\n))(---|\.\.\.)(?:\r?\n|$)/.exec(text); // empty block
		return e ? { start: e[1].length, end: e[1].length, raw: '', nl: e[2], empty: true } : null;
	}
	return { start: m[1].length, end: m[1].length + m[3].length, raw: m[3], nl: m[2] };
}

/** Type for a property: .obsidian/types.json first, then the reserved names, then the value. */
export function typeOf(key, value, types = {}) {
	const t = types[key] || BUILTIN[key.toLowerCase()];
	if (PROP_TYPES.includes(t)) return t;
	if (Array.isArray(value)) return 'multitext';
	if (typeof value === 'boolean') return 'checkbox';
	if (typeof value === 'number') return 'number';
	if (value instanceof Date) return 'datetime';
	if (typeof value === 'string' && DATE.test(value)) return 'date';
	if (typeof value === 'string' && DATETIME.test(value)) return 'datetime';
	return 'text';
}

/** Rows for the editor: [{ key, type, value, readOnly }]. readOnly = nested objects or anything we can't edit safely. */
export function readProps(text, types = {}) {
	const sp = fmSpan(text);
	if (!sp) return { rows: [], ok: true };
	const doc = YAML.parseDocument(sp.raw, { keepSourceTokens: true });
	if (doc.errors.length) return { rows: [], ok: false, error: 'The front-matter has a YAML error; edit it in the text.' };
	if (doc.contents && !YAML.isMap(doc.contents)) return { rows: [], ok: false, error: 'The front-matter is not a list of properties.' };
	const rows = []; const seen = new Set();
	for (const p of doc.contents?.items || []) {
		const key = YAML.isScalar(p.key) ? String(p.key.value) : null;
		if (key === null) { rows.push({ key: String(p.key), type: 'text', value: '', readOnly: true }); continue; }
		const v = p.value == null ? null : p.value.toJSON();
		const nested = YAML.isMap(p.value) || (YAML.isSeq(p.value) && p.value.items.some((x) => !YAML.isScalar(x)));
		const type = typeOf(key, v, types);
		rows.push({ key, type, value: nested ? JSON.stringify(v) : v instanceof Date ? v.toISOString() : v, readOnly: nested || seen.has(key) || undefined });
		seen.add(key);
	}
	return { rows, ok: true };
}

// ---- writing ----
const plain = (s) => {
	s = String(s);
	if (/[\r\n]/.test(s)) return JSON.stringify(s);
	const out = YAML.stringify(s, { lineWidth: 0 }).replace(/\n$/, '');
	return out.includes('\n') ? JSON.stringify(s) : out;
};
function scalarText(value, type, old) {
	if (type === 'checkbox') return value ? 'true' : 'false';
	if (type === 'number') { const n = Number(value); if (!Number.isFinite(n)) throw new Error('Not a number'); return String(n); }
	if (value === null || value === '') return '';
	const s = String(value);
	if ((type === 'date' && !DATE.test(s)) || (type === 'datetime' && !DATETIME.test(s))) throw new Error('Not a valid date');
	// Keep the quoting style the value already had.
	if (old && YAML.isScalar(old) && old.type === 'QUOTE_DOUBLE') return JSON.stringify(s);
	if (old && YAML.isScalar(old) && old.type === 'QUOTE_SINGLE' && !/[\r\n]/.test(s)) return "'" + s.replace(/'/g, "''") + "'";
	// Text that YAML would read as another type stays text.
	if (type === 'text' && s !== '' && typeof YAML.parse(s) !== 'string') return JSON.stringify(s);
	return plain(s);
}
const itemText = (x, type) => {
	let s = String(x).trim();
	if (type === 'tags') s = s.replace(/^#/, '');
	return typeof YAML.parse(s || '""') !== 'string' || s === '' ? JSON.stringify(s) : plain(s);
};
const lineStart = (s, i) => s.lastIndexOf('\n', i - 1) + 1;

/** Set (or add) one property. type decides how the value is written. Returns the new note text. */
export function setProp(text, key, value, type) {
	key = String(key || '').trim();
	if (!key || key.length > 120 || /[\r\n]/.test(key)) throw new Error('Property names are one line');
	if (!PROP_TYPES.includes(type)) throw new Error('Unknown property type');
	const isList = ['multitext', 'tags', 'aliases'].includes(type);
	let list = null;
	if (isList) list = (Array.isArray(value) ? value : value == null || value === '' ? [] : [value]).map((x) => String(x).trim()).filter(Boolean).slice(0, 500);
	const sp = fmSpan(text);
	const NL = sp ? sp.nl : (text.includes('\r\n') ? '\r\n' : '\n');
	const keyText = /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]*$/u.test(key) && !/[ .-]$/.test(key) ? key : JSON.stringify(key);
	let out;
	if (!sp) {
		const body = isList ? (list.length ? NL + list.map((x) => '  - ' + itemText(x, type)).join(NL) : ' []') : (scalarText(value, type) ? ' ' + scalarText(value, type) : '');
		out = '---' + NL + keyText + ':' + body + NL + '---' + NL + text;
	} else {
		const raw = sp.raw;
		const doc = YAML.parseDocument(raw, { keepSourceTokens: true });
		if (doc.errors.length || (doc.contents && !YAML.isMap(doc.contents))) throw new Error('The front-matter has a YAML error; edit it in the text');
		const pairs = (doc.contents?.items || []).filter((p) => YAML.isScalar(p.key) && String(p.key.value) === key);
		if (pairs.length > 1) throw new Error('That property is in the front-matter twice; edit it in the text');
		const p = pairs[0];
		let next;
		if (!p) {
			// New property: a line at the end of the block.
			const body = isList ? (list.length ? NL + list.map((x) => '  - ' + itemText(x, type)).join(NL) : ' []') : (scalarText(value, type) ? ' ' + scalarText(value, type) : '');
			next = (sp.empty ? '' : raw + NL) + keyText + ':' + body;
		} else {
			const v = p.value;
			const vr = v && v.range ? v.range : [p.key.range[1], p.key.range[1], p.key.range[2]];
			if (isList) {
				if (v && YAML.isSeq(v) && v.flow) {
					next = raw.slice(0, vr[0]) + '[' + list.map((x) => itemText(x, type)).join(', ') + ']' + raw.slice(vr[1]);
				} else if (v && YAML.isSeq(v) && v.items.length) {
					const ind = raw.slice(lineStart(raw, vr[0]), vr[0]);
					const endsNl = /\r?\n$/.test(raw.slice(vr[0], vr[1]));
					const items = list.map((x) => '- ' + itemText(x, type)).join(NL + ind);
					next = list.length ? raw.slice(0, vr[0]) + items + (endsNl ? NL : '') + raw.slice(vr[1])
						: raw.slice(0, p.key.range[1]) + ': []' + (endsNl ? NL : '') + raw.slice(vr[1]);
				} else {
					// Scalar or empty -> block list (Obsidian's style), from the colon to the end of the old value.
					const ks = lineStart(raw, p.key.range[0]); const ind = raw.slice(ks, p.key.range[0]);
					const colon = raw.indexOf(':', p.key.range[1]);
					next = raw.slice(0, colon) + (list.length ? ':' + NL + list.map((x) => ind + '  - ' + itemText(x, type)).join(NL) : ': []') + raw.slice(vr[1]);
				}
			} else {
				const s = scalarText(value, type, v);
				if (v && (YAML.isSeq(v) || YAML.isMap(v)) && !v.flow) {
					const colon = raw.indexOf(':', p.key.range[1]);
					const endsNl = /\r?\n$/.test(raw.slice(vr[0], vr[1]));
					next = raw.slice(0, colon) + ':' + (s ? ' ' + s : '') + (endsNl ? NL : '') + raw.slice(vr[1]);
				} else if (v && v.range && vr[1] > vr[0]) {
					next = raw.slice(0, vr[0]) + s + raw.slice(vr[1]);
				} else {
					// Empty value ("key:"): write after the colon.
					const colon = raw.indexOf(':', p.key.range[1]);
					next = raw.slice(0, colon + 1) + (s ? ' ' + s : '') + raw.slice(colon + 1).replace(/^[ \t]+(?=\r?\n|$)/, '');
				}
			}
		}
		out = text.slice(0, sp.start) + next + (sp.empty && next ? NL : '') + text.slice(sp.end);
	}
	// Check: the result must parse, keep every other property, and hold the new value.
	const check = YAML.parseDocument(fmSpan(out)?.raw ?? '');
	if (check.errors.length) throw new Error('Could not change that property safely; edit it in the text');
	const got = check.toJSON()?.[key];
	const want = isList ? list.map((x) => (type === 'tags' ? x.replace(/^#/, '') : x)) : type === 'checkbox' ? !!value : type === 'number' ? Number(value) : value === '' || value == null ? null : String(value);
	const same = isList ? Array.isArray(got) && got.map(String).join('\u0000') === want.join('\u0000') : type === 'checkbox' || type === 'number' ? got === want : (got == null ? null : String(got instanceof Date ? got.toISOString() : got)) === want;
	if (!same) throw new Error('Could not change that property safely; edit it in the text');
	return out;
}

/** Remove one property (its lines, comments on them included). */
export function removeProp(text, key) {
	const sp = fmSpan(text); if (!sp) return text;
	const raw = sp.raw;
	const doc = YAML.parseDocument(raw, { keepSourceTokens: true });
	if (doc.errors.length) throw new Error('The front-matter has a YAML error; edit it in the text');
	const p = (doc.contents?.items || []).find((x) => YAML.isScalar(x.key) && String(x.key.value) === key);
	if (!p) return text;
	const s = lineStart(raw, p.key.range[0]);
	let e = p.value && p.value.range ? p.value.range[2] : p.key.range[2];
	const nl = raw.indexOf('\n', Math.max(s, e - 1));
	e = nl < 0 ? raw.length : (raw.slice(s, e).endsWith('\n') ? e : nl + 1);
	let next = raw.slice(0, s) + raw.slice(e);
	next = next.replace(/\r?\n$/, '');
	return text.slice(0, sp.start) + next + text.slice(sp.end);
}
