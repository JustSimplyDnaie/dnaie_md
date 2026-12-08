// SPDX-License-Identifier: Apache-2.0
// A small subset of Moment.js date formats (our own code), as used by Obsidian's daily notes and templates:
// YYYY YY Q MMMM MMM MM M DDDD DD D Do dddd ddd dd d E HH H hh h mm m ss s A a ww w WW W gggg GGGG X x, and [literal].
// Dates are plain { y, m, d, hh, mm, ss } in the person's local time (sent by the browser), never the server's zone.
// Code by JustSimplyDnaie (https://dnaie.com).

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n, w = 2) => String(n).padStart(w, '0');
const TOKEN_RE = /\[([^\]]*)\]|YYYY|YY|Q|MMMM|MMM|MM|M|DDDD|DDD|Do|DD|D|dddd|ddd|dd|d|E|HH|H|hh|h|mm|m|ss|s|A|a|WW|W|ww|w|GGGG|gggg|X|x/g;

function utc(t) { return new Date(Date.UTC(t.y, t.m - 1, t.d, t.hh || 0, t.mm || 0, t.ss || 0)); }
function isoWeek(dt) {
	const d = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()));
	const day = d.getUTCDay() || 7; d.setUTCDate(d.getUTCDate() + 4 - day);
	const y0 = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
	return { week: Math.ceil(((d - y0) / 86400000 + 1) / 7), year: d.getUTCFullYear() };
}
const ord = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');

/** Format a local date { y, m, d, hh, mm, ss } with a Moment-style pattern. */
export function format(t, fmt = 'YYYY-MM-DD') {
	const dt = utc(t); const dow = dt.getUTCDay(); const w = isoWeek(dt);
	const doy = Math.round((dt - new Date(Date.UTC(t.y, 0, 1))) / 86400000) + 1;
	return String(fmt).slice(0, 100).replace(TOKEN_RE, (k, lit) => {
		if (lit !== undefined) return lit;
		switch (k) {
		case 'YYYY': return pad(t.y, 4); case 'YY': return pad(t.y % 100); case 'Q': return String(Math.ceil(t.m / 3));
		case 'MMMM': return MONTHS[t.m - 1]; case 'MMM': return MONTHS[t.m - 1].slice(0, 3); case 'MM': return pad(t.m); case 'M': return String(t.m);
		case 'DDDD': return pad(doy, 3); case 'DDD': return String(doy); case 'Do': return ord(t.d); case 'DD': return pad(t.d); case 'D': return String(t.d);
		case 'dddd': return DAYS[dow]; case 'ddd': return DAYS[dow].slice(0, 3); case 'dd': return DAYS[dow].slice(0, 2); case 'd': return String(dow); case 'E': return String(dow || 7);
		case 'HH': return pad(t.hh || 0); case 'H': return String(t.hh || 0); case 'hh': return pad(((t.hh || 0) % 12) || 12); case 'h': return String(((t.hh || 0) % 12) || 12);
		case 'mm': return pad(t.mm || 0); case 'm': return String(t.mm || 0); case 'ss': return pad(t.ss || 0); case 's': return String(t.ss || 0);
		case 'A': return (t.hh || 0) < 12 ? 'AM' : 'PM'; case 'a': return (t.hh || 0) < 12 ? 'am' : 'pm';
		case 'WW': case 'ww': return pad(w.week); case 'W': case 'w': return String(w.week); case 'GGGG': case 'gggg': return String(w.year);
		case 'X': return String(Math.floor(dt / 1000)); case 'x': return String(+dt);
		default: return k;
		}
	});
}

/** Read a date back from text written with fmt (numeric year, month and day tokens only), or null. */
export function parse(text, fmt = 'YYYY-MM-DD') {
	const parts = []; let re = '^';
	let last = 0;
	String(fmt).replace(TOKEN_RE, (k, lit, at) => {
		re += String(fmt).slice(last, at).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); last = at + k.length;
		if (lit !== undefined) { re += lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return k; }
		const g = { YYYY: '(\\d{4})', YY: '(\\d{2})', MM: '(\\d{2})', M: '(\\d{1,2})', DD: '(\\d{2})', D: '(\\d{1,2})', MMMM: '([A-Za-z]+)', MMM: '([A-Za-z]{3})', dddd: '[A-Za-z]+', ddd: '[A-Za-z]{3}', Do: '(\\d{1,2})(?:st|nd|rd|th)' }[k];
		if (!g) { re += '.+?'; return k; }
		re += g; if (g.startsWith('(')) parts.push(k);
		return k;
	});
	re += String(fmt).slice(last).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
	const m = new RegExp(re).exec(String(text));
	if (!m) return null;
	const t = { y: 0, m: 0, d: 0 };
	parts.forEach((k, i) => {
		const v = m[i + 1];
		if (k === 'YYYY') t.y = Number(v); else if (k === 'YY') t.y = 2000 + Number(v);
		else if (k === 'MM' || k === 'M') t.m = Number(v); else if (k === 'MMMM' || k === 'MMM') t.m = MONTHS.findIndex((x) => x.toLowerCase().startsWith(v.toLowerCase())) + 1;
		else t.d = Number(v);
	});
	if (!t.y || t.m < 1 || t.m > 12 || t.d < 1 || t.d > 31) return null;
	return valid(t) ? t : null;
}

export function valid(t) { const d = utc(t); return d.getUTCFullYear() === t.y && d.getUTCMonth() + 1 === t.m && d.getUTCDate() === t.d; }
/** YYYY-MM-DD (from the browser) -> { y, m, d }, or null. */
export function fromIso(s) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); if (!m) return null; const t = { y: +m[1], m: +m[2], d: +m[3] }; return valid(t) ? t : null; }
export function addDays(t, n) { const d = utc(t); d.setUTCDate(d.getUTCDate() + n); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; }
export const iso = (t) => `${pad(t.y, 4)}-${pad(t.m)}-${pad(t.d)}`;

/** Fill {{title}}, {{date}}, {{time}}, {{date:FORMAT}}, {{time:FORMAT}} (Obsidian's core Templates plugin). */
export function fillTemplate(text, { title = '', now, dateFormat = 'YYYY-MM-DD', timeFormat = 'HH:mm' }) {
	return String(text).replace(/\{\{\s*(title|date|time)(?::([^}]*))?\s*\}\}/gi, (all, k, f) => {
		k = k.toLowerCase();
		if (k === 'title') return title;
		return format(now, (f && f.trim()) || (k === 'date' ? dateFormat : timeFormat));
	});
}
