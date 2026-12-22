// SPDX-License-Identifier: Apache-2.0
// Tasks across the vault (the /tasks page, /api/v1/tasks, MCP `tasks`): one "- [ ] text 📅 2026-12-20" line in, a plain
// object out. Emoji dates follow the Obsidian Tasks plugin (📅 due, ⏳ scheduled, 🛫 start, ✅ completed, ➕ created).
// Code by JustSimplyDnaie (https://dnaie.com).

const DATE = '(\\d{4}-\\d{2}-\\d{2})';
const MARKS = { due: '📅', scheduled: '⏳', start: '🛫', completed: '✅', created: '➕' };
const PRIORITY = { '🔺': 'highest', '⏫': 'high', '🔼': 'medium', '🔽': 'low', '⏬': 'lowest' };

/** Parse one task line (the raw markdown line). index = its checkbox number in the note, line = body line. */
export function parseTask(raw, index, line) {
	const m = /^(\s*(?:>\s?)*\s*(?:[-*+]|\d+[.)])\s+\[)([^\]\n])\]\s?(.*)$/u.exec(String(raw || ''));
	if (!m) return null;
	let text = m[3];
	const t = { index, line, status: m[2], done: m[2] === 'x' || m[2] === 'X', cancelled: m[2] === '-' };
	for (const [k, e] of Object.entries(MARKS)) {
		const d = new RegExp(`${e}\\uFE0F?\\s*${DATE}`, 'u').exec(text);
		if (d) { t[k] = d[1]; text = text.replace(d[0], ''); }
	}
	for (const [e, p] of Object.entries(PRIORITY)) if (text.includes(e)) { t.priority = p; text = text.split(e).join(''); }
	t.text = text.replace(/\s+\^[A-Za-z0-9-]+\s*$/, '').replace(/\s{2,}/g, ' ').trim();
	return t;
}

/** Order for the page: overdue first (oldest due first), then due soon, then no date; done tasks by done date, newest first. */
export function sortTasks(list, today) {
	const key = (t) => (t.done || t.cancelled ? [3, -(Date.parse(t.completed || '1970-01-01') || 0)] : t.due && t.due < today ? [0, Date.parse(t.due)] : t.due ? [1, Date.parse(t.due)] : [2, 0]);
	return list.slice().sort((a, b) => { const x = key(a), y = key(b); return x[0] - y[0] || x[1] - y[1]; });
}

/** Filter: status open|done|all, due before (YYYY-MM-DD), words. */
export function matchTask(t, { status = 'open', before = '', q = '' } = {}) {
	if (status === 'open' && (t.done || t.cancelled)) return false;
	if (status === 'done' && !t.done) return false;
	if (before && !(t.due && t.due < before)) return false;
	if (q && !t.text.toLowerCase().includes(q.toLowerCase())) return false;
	return true;
}
