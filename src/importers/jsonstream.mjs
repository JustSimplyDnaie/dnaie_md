// SPDX-License-Identifier: Apache-2.0
// Reads a JSON list one item at a time, so a very large file never sits in memory. Code by JustSimplyDnaie (https://dnaie.com).
const BAD = 'A conversations file in the export cannot be read', FORM = 'A conversations file in the export is not in the expected form';
/** One large object whose size is mostly the list called key: that list is parsed item by item, never as one huge string. */
function parseBig(b, key) {
	let depth = 0, str = false, esc = false, from = 0, last = '', name = '', open = -1, close = -1, start = 0; const items = []; const add = (to) => { const t = b.toString('utf8', start, to); if (t.trim() || items.length) items.push(JSON.parse(t)); start = to + 1; };
	for (let i = 0; i < b.length && close < 0; i++) {
		const c = b[i]; if (str) { if (esc) esc = false; else if (c === 92) esc = true; else if (c === 34) { str = false; if (depth === 1 && i - from < 200) last = b.toString('utf8', from + 1, i); } continue; }
		if (c === 34) { str = true; from = i; } else if (c === 58 && depth === 1) name = last;
		else if (c === 123 || c === 91) { if (c === 91 && depth === 1 && name === key) { open = i; start = i + 1; } depth++; } else if (c === 125 || c === 93) { depth--; if (open >= 0 && depth === 1) { close = i; add(i); } } else if (c === 44) { if (depth === 1) name = ''; else if (depth === 2 && open >= 0) add(i); }
	}
	if (close < 0) return JSON.parse(b.toString('utf8'));
	return { ...JSON.parse(Buffer.concat([b.subarray(0, open + 1), b.subarray(close)]).toString('utf8')), [key]: items };
}
/** chunks: iterable of Buffers. key: the long list in each item, if any. Yields { value }, or { big: bytes, head: its first 64 KB } for an item over max bytes. */
export async function* jsonItems(chunks, max = Infinity, key = '') {
	let depth = 0, str = false, esc = false, ended = false, parts = [], len = 0, first = true;
	const take = (b) => { if (b.length) { if (len <= max || len < 65536) parts.push(b); len += b.length; if (len > max && parts.length > 1) parts = [Buffer.concat(parts).subarray(0, 65536)]; } };
	const item = () => {
		const b = Buffer.concat(parts), n = len; parts = []; len = 0; if (n > max) return { big: n, head: b.toString('utf8', 0, 65536) };
		try { return { value: key && n > 4194304 ? parseBig(b, key) : JSON.parse(b.toString('utf8')) }; } catch (e) { throw e instanceof SyntaxError ? new Error(BAD) : e; }
	};
	for await (let b of chunks) {
		if (first) { if (b.length > 2 && b[0] === 0xef && b[1] === 0xbb) b = b.subarray(3); first = false; }
		let from = 0;
		for (let i = 0; i < b.length; i++) {
			const c = b[i];
			if (str) { if (esc) esc = false; else if (c === 92) esc = true; else if (c === 34) str = false; continue; }
			if (c === 32 || c === 10 || c === 13 || c === 9) { if (!len && from === i) from = i + 1; continue; }
			if (ended) throw new Error(BAD);
			if (!depth) { if (c !== 91) throw new Error(FORM); depth = 1; from = i + 1; continue; }
			if (c === 34) str = true; else if (c === 123 || c === 91) depth++;
			else if (c === 125 || c === 93) { if (!--depth) { ended = true; take(b.subarray(from, i)); from = i + 1; if (len) yield item(); } } else if (c === 44 && depth === 1) { take(b.subarray(from, i)); from = i + 1; if (!len) throw new Error(BAD); yield item(); }
		}
		if (!ended) take(b.subarray(from));
	}
	if (!ended) throw new Error(BAD);
}
