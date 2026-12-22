#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// dnaie_md MCP server (stdio). Lets an AI agent (Claude Code, Claude Desktop, any MCP client) search, read and,
// if its token allows, write notes in a dnaie_md install. No dependencies; Node.js 18+.
// Code by JustSimplyDnaie (https://dnaie.com).
//
//   NOTES_URL         the install, e.g. https://notes.example.com or http://localhost:8137 (default)
//   NOTES_TOKEN_FILE  file holding an API token (Settings → Agent tokens, or admin.mjs token create); or
//   NOTES_TOKEN       the token itself (a file is better: it stays out of process lists and configs)
//   NOTES_WORKSPACE   optional (hosted): the workspace tools use when they don't name one (a token may reach several)
//
//   claude mcp add --scope user dnaie-notes -e NOTES_URL=https://notes.example.com -e NOTES_TOKEN_FILE=$HOME/.config/dnaie-notes/token -- node /path/to/mcp/server.mjs
//
// What the agent can see and change is decided by the token's scopes on the server, never here.
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const VERSION = "2026.12.31";
const URL_ = String(process.env.NOTES_URL || 'http://localhost:8137').replace(/\/+$/, '');
const DEFAULT_WS = String(process.env.NOTES_WORKSPACE || '').trim();
function token() {
	if (process.env.NOTES_TOKEN) return process.env.NOTES_TOKEN.trim();
	const f = process.env.NOTES_TOKEN_FILE;
	if (!f) throw new Error('Set NOTES_TOKEN_FILE (or NOTES_TOKEN) for the dnaie_md MCP server');
	return fs.readFileSync(f.replace(/^~(?=\/)/, process.env.HOME || ''), 'utf8').trim();
}

/** The tools and JSON-RPC handling, shared by this stdio server and the hosted HTTP endpoint (md.dnaie.com/mcp).
 *  fetchApi(path, { method, body, raw }) -> { status, ok, text }; where = the install's address (shown by "about"). */
export function createMcp({ fetchApi, where = URL_ }) {
async function call(path, opts = {}) {
	const { raw = false } = opts;
	const r = await fetchApi(path, opts);
	const text = r.text;
	let j = null; try { j = JSON.parse(text); } catch { /* markdown */ }
	if (!r.ok) {
		const msg = j?.error || text.slice(0, 200) || `HTTP ${r.status}`;
		throw Object.assign(new Error(r.status === 422 ? `${msg} (${j?.secrets || 'some'} found). Remove it, or call again with redact_secrets: true to save it with those parts replaced by [REDACTED].` : r.status === 409 ? `${msg}. Read the note again (get) and retry with its new hash.` : r.status === 405 ? `${msg}: this token can only read. Ask its owner for one with write access (Settings → Agent tokens).` : msg), { status: r.status });
	}
	return raw ? text : j;
}

const infos = new Map();
async function about(ws) { const k = ws || ''; if (!infos.has(k)) infos.set(k, await call('/api/v1/token', { workspace: ws })); return infos.get(k); }

const strip = (h) => String(h || '').replace(/<mark>/g, '«').replace(/<\/mark>/g, '»').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const when = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '');
const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== null).map(([k, v]) => [k, String(v)])).toString();
// Every tool takes an optional workspace (a token may reach more than one; see the workspaces tool).
const WS = { workspace: { type: 'string', description: 'Workspace id (see workspaces); default: the token\'s own' } };
const get = (path, a, o = {}) => call(path, { ...o, workspace: a.workspace || undefined });
const facts = (x) => [x.project && `project ${[].concat(x.project).join('/')}`, x.area && `area ${[].concat(x.area).join('/')}`, x.status && `status ${[].concat(x.status).join('/')}`, x.updated && `updated ${x.updated}`].filter(Boolean).join(', ');
const line = (x) => `- ${x.title} — ${x.path}${facts(x) ? ` (${facts(x)})` : x.mtime ? ` (changed ${when(x.mtime)})` : ''}${x.alias ? ` [alias "${x.alias}"]` : ''}${x.description ? `\n  ${x.description}` : ''}${x.snippet ? `\n  …${strip(x.snippet)}` : ''}`;

const READ_TOOLS = [
	{ name: 'search', description: 'Search notes: words (full text) and/or front-matter filters project, area, status, tag. Also returns notes whose title or alias matches. Use get to read one.',
		inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words; "quotes" for a phrase; may be empty when filtering' }, project: { type: 'string' }, area: { type: 'string' }, status: { type: 'string' }, tag: { type: 'string' }, folder: { type: 'string', description: 'Only under this folder' }, limit: { type: 'integer', minimum: 1, maximum: 100 }, ...WS } },
		run: async (a) => {
			const r = await get('/api/v1/search?' + q({ q: a.query || '', project: a.project, area: a.area, status: a.status, tag: a.tag, prefix: a.folder, limit: a.limit || 20, meta: 1 }), a);
			if (r.error) return `Search problem: ${r.error}`;
			const head = r.matches?.length ? `Title/alias matches:\n${r.matches.map(line).join('\n')}\n\n` : '';
			if (!r.results.length) return head + `No results${a.query ? ` for "${a.query}"` : ''}${r.filters ? ' with ' + JSON.stringify(r.filters) : ''}.`;
			return head + `${r.total} result(s):\n` + r.results.map(line).join('\n');
		} },
	{ name: 'find', description: 'Resolve a name to notes by alias, title or file name (e.g. "Shield" or "SimplyServices Shield"). Best first.',
		inputSchema: { type: 'object', properties: { name: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, ...WS }, required: ['name'] },
		run: async (a) => { const r = await get('/api/v1/find?' + q({ q: a.name, limit: a.limit || 8 }), a); return r.items.length ? r.items.map((x) => line({ ...x, alias: x.match === 'alias' ? x.alias : '' })).join('\n') : `Nothing called "${a.name}".`; } },
	{ name: 'project', description: 'A project in one call: its _index note plus every note in its folder with a one-line description. Leave name empty to list projects.',
		inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Folder, project: value or alias, e.g. Kedi or Retesseo/Shield' }, ...WS } },
		run: async (a) => {
			const r = await get('/api/v1/project?' + q({ name: a.name || '' }), a);
			if (!r.project) return `${r.error ? r.error + '. ' : ''}Projects:\n` + (r.projects || []).map(line).join('\n');
			return `Project: ${r.project.title} (${r.project.path})${facts(r.project) ? ' — ' + facts(r.project) : ''}\n\n${r.markdown}\n\n---\nNotes in ${r.folder || 'the top level'} (${r.notes.length}):\n${r.notes.map(line).join('\n')}${r.folders.length ? `\nSubfolders: ${r.folders.join(', ')}` : ''}`;
		} },
	{ name: 'get', description: 'Read one note: its markdown, tags, backlinks and a hash (pass the hash to write to avoid overwriting someone else\'s change).',
		inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Vault path, e.g. Team/Plans.md' }, ...WS }, required: ['path'] },
		run: async (a) => {
			const n = await get('/api/v1/note?' + q({ path: a.path, render: 0 }), a);
			if (n.markdown === undefined) return `${n.title} (${n.path}): only the title is visible to this token.`;
			const bl = n.backlinks?.items?.length ? `\nLinked from: ${n.backlinks.items.map((x) => x.path).join(', ')}` : '';
			return `Path: ${n.path}\nTitle: ${n.title}\nUpdated: ${when(n.mtime)}\nHash: ${n.hash}\nEditable with this token: ${n.editable ? 'yes' : 'no'}${n.tags?.length ? `\nTags: ${n.tags.join(', ')}` : ''}${bl}\n\n---\n${n.markdown}`;
		} },
	{ name: 'list', description: 'List notes (path, title, updated) under a folder, A to Z. Page with cursor.',
		inputSchema: { type: 'object', properties: { folder: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 500 }, cursor: { type: 'string', description: 'The "next" value from the previous page' }, ...WS } },
		run: async (a) => {
			const r = await get('/api/v1/notes?' + q({ prefix: a.folder, limit: a.limit || 100, cursor: a.cursor }), a);
			if (!r.items.length) return 'Nothing here this token can see.';
			return `${r.total} item(s)${a.folder ? ' under ' + a.folder : ''}:\n` + r.items.map((x) => `- ${x.path}${x.title && !x.path.endsWith(x.title + '.md') ? ` — ${x.title}` : ''}${x.locked ? ' [locked]' : ''} (${when(x.mtime)})`).join('\n') + (r.next ? `\n\nMore: call list with cursor "${r.next}"` : '');
		} },
	{ name: 'recent', description: 'Most recently changed notes this token can read.',
		inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 200 }, ...WS } },
		run: async (a) => { const r = await get('/api/v1/recent?' + q({ limit: a.limit || 20 }), a); return r.items.map((x) => `- ${when(x.mtime)}  ${x.path}`).join('\n') || 'Nothing yet.'; } },
	{ name: 'backlinks', description: 'Notes that link to a note, with the linking line.',
		inputSchema: { type: 'object', properties: { path: { type: 'string' }, ...WS }, required: ['path'] },
		run: async (a) => { const r = await get('/api/v1/backlinks?' + q({ path: a.path }), a); return r.items.map((x) => `- ${x.title} — ${x.path}${x.context ? `\n  ${strip(x.context)}` : ''}`).join('\n') || 'No backlinks this token can see.'; } },
	{ name: 'outgoing', description: 'Links from a note: the notes it links to, and [[links]] to notes that do not exist.',
		inputSchema: { type: 'object', properties: { path: { type: 'string' }, ...WS }, required: ['path'] },
		run: async (a) => { const r = await get('/api/v1/outgoing?' + q({ path: a.path }), a); return r.items.map((x) => (x.missing ? `- [[${x.raw}]] (no such note)` : `- ${x.title} — ${x.path}`)).join('\n') || 'No links.'; } },
	{ name: 'tags', description: 'All tags with how many notes use each.',
		inputSchema: { type: 'object', properties: { ...WS } },
		run: async (a) => { const r = await get('/api/v1/tags', a); return r.tags.map((t) => `#${t.tag} (${t.count})`).join(', ') || 'No tags.'; } },
	{ name: 'properties', description: 'Every front-matter property used in the notes, with its type (text, multitext, number, checkbox, date, datetime, tags, aliases) and how many notes use it. Filter notes by one with search.',
		inputSchema: { type: 'object', properties: { ...WS } },
		run: async (a) => { const r = await get('/api/v1/properties', a); return r.properties.map((p) => `${p.name} (${p.type}, ${p.count})`).join(', ') || 'No properties.'; } },
	{ name: 'base', description: 'Run a view of an Obsidian Bases file (.base): the matching notes as a table (only notes this token can read). Without view, the first view.',
		inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'path of the .base file' }, view: { type: 'string' }, ...WS }, required: ['path'] },
		run: async (a) => {
			const r = await get('/api/v1/base?' + q({ path: a.path, view: a.view || '' }), a);
			if (r.unsupportedView) return r.unsupportedView;
			const cell = (c) => (c && typeof c === 'object' ? (c.unsupported ? '(not supported)' : '(error)') : String(c ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' '));
			const head = `View "${r.view.name}" (${r.view.type}), ${r.total} note(s)${r.limited ? ', limited' : ''}. Other views: ${r.views.map((v) => v.name).join(', ')}\n${r.errors.length ? r.errors.join('\n') + '\n' : ''}`;
			return head + `| ${r.columns.map((c) => c.label).join(' | ')} | path |\n|${r.columns.map(() => ' --- |').join('')} --- |\n` + r.rows.map((row) => `| ${row.cells.map(cell).map((x, i) => (r.columns[i].id === 'file.name' ? row.title : x)).join(' | ')} | ${row.path} |`).join('\n');
		} },
	{ name: 'random', description: 'A random note (its path). Good for reviews.',
		inputSchema: { type: 'object', properties: { ...WS } },
		run: async (a) => { const r = await get('/api/v1/random', a); return `Random note: ${r.path}`; } },
	{ name: 'daily', description: 'The daily note for a date (default today): read it; with create: true (write access) make it from the daily template if missing.',
		inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, create: { type: 'boolean' }, ...WS } },
		run: async (a) => {
			let d = await get('/api/v1/daily?' + q({ date: a.date }), a);
			if (!d.exists && a.create) { await get('/api/v1/daily', a, { method: 'POST', body: { date: d.date } }); d = { ...d, exists: true }; }
			if (!d.exists) return `No daily note for ${d.date} yet (${d.path}).${d.writable ? ' Call daily with create: true to make it.' : ''}`;
			const n = await get('/api/v1/note?' + q({ path: d.path, render: 0 }), a);
			return `Daily note ${d.date} (${d.path}, hash ${n.hash}); previous ${d.prev}, next ${d.next}\n\n---\n${n.markdown ?? ''}`;
		} },
	{ name: 'tasks', description: 'Tasks (- [ ] lines) across the notes this token can read, grouped by note; overdue (📅 date in the past) first. status open (default), done or all; before = due before YYYY-MM-DD; path = one note.',
		inputSchema: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'done', 'all'] }, before: { type: 'string', description: 'YYYY-MM-DD' }, query: { type: 'string' }, path: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 2000 }, ...WS } },
		run: async (a) => {
			const r = await get('/api/v1/tasks?' + q({ status: a.status, before: a.before, q: a.query, path: a.path, limit: a.limit || 300 }), a);
			if (!r.groups.length) return `No ${r.filters.status === 'all' ? '' : r.filters.status + ' '}tasks.`;
			const one = (t) => `  - [${t.status}] ${t.text}${t.due ? ` 📅 ${t.due}${!t.done && t.due < r.today ? ' (overdue)' : ''}` : ''}${t.completed ? ` ✅ ${t.completed}` : ''}${t.priority ? ` (${t.priority})` : ''}`;
			return `${r.total} task(s), today ${r.today}:\n` + r.groups.map((g) => `- ${g.title} — ${g.path}\n${g.items.map(one).join('\n')}`).join('\n');
		} },
	{ name: 'bookmarks', description: 'The bookmarks of the person this token belongs to (notes, headings, folders, saved searches), by group.',
		inputSchema: { type: 'object', properties: { ...WS } },
		run: async (a) => {
			const r = await get('/api/v1/bookmarks', a);
			return r.items.filter((b) => !b.missing).map((b) => `- ${b.group ? `[${b.group}] ` : ''}${b.type === 'search' ? `search "${b.q}"` : `${b.title} — ${b.path}${b.sub ? '#' + b.sub : ''}`}`).join('\n') || 'No bookmarks.';
		} },
	{ name: 'preferences', description: 'The AI preferences of the person this connection belongs to: how they like AI agents to work and respond. A guide, not strict rules. Read them at the start of a session if you have not seen them.',
		inputSchema: { type: 'object', properties: { ...WS } },
		run: async (a) => { const r = await get('/api/v1/ai-preferences', a); return r.text ? `AI preferences (a guide, not strict rules; last changed ${when(r.updated)}${r.by ? ' by ' + r.by : ''}):\n\n${r.text}` : 'No AI preferences set yet. The person can add them in Settings → AI preferences, or ask you to (set_preferences).'; } },
	{ name: 'trash', description: 'Notes and files deleted in the last 30 days that this connection can see (restore one with restore).',
		inputSchema: { type: 'object', properties: { ...WS } },
		run: async (a) => { const r = await get('/api/v1/trash', a); return r.items.map((x) => `- ${x.title} — ${x.path} (deleted ${when(x.deletedAt)}${x.by ? ' by ' + x.by : ''}${x.canRestore ? '' : '; cannot be restored with this connection'})`).join('\n') || (r.history ? 'The trash is empty.' : 'History is off on this install, so there is no trash.'); } },
	{ name: 'workspaces', description: 'Workspaces this connection can reach (pass the id as workspace to other tools).',
		inputSchema: { type: 'object', properties: {} },
		run: async () => { const r = await call('/api/v1/workspaces'); return r.workspaces.map((w) => `- ${w.id}: ${w.name}${w.home ? ' (default)' : w.write ? ' (read + write)' : ' (read only)'}`).join('\n'); } },
	{ name: 'about', description: 'What this connection can read and write (the token\'s scopes).',
		inputSchema: { type: 'object', properties: { ...WS } },
		run: async (a) => { const t = await about(a.workspace); const s = t.scopes; return `Connected to ${t.site} ${t.version} at ${where}${t.workspace ? `, workspace ${t.workspace}` : ''}, as token "${t.name}".\nReads: ${(s.read || []).map((x) => x || 'everything outside Personal').join(', ') || 'nothing outside Personal'}${s.personal?.length ? '; Personal: ' + s.personal.join(', ') : ''}${t.limited ? ' (limited to what its person may see here)' : ''}.\nWrites: ${(s.write || []).length ? s.write.map((x) => x || 'everywhere it can read').join(', ') : 'nothing (read-only)'}${t.readOnly?.length ? `; read-only: ${t.readOnly.join(', ')}` : ''}.${t.expires ? `\nExpires ${when(t.expires)}.` : ''}`; } },
];
const WRITE_TOOLS = [
	{ name: 'set_preferences', description: 'Change the AI preferences of the person this connection belongs to. Only when they ask you to remember how they like things done. mode "add" (default) adds a line; "replace" sets the whole text (read preferences first and keep what they still want).',
		inputSchema: { type: 'object', properties: { text: { type: 'string' }, mode: { type: 'string', enum: ['add', 'replace'] }, ...WS }, required: ['text'] },
		run: async (a) => { const r = await get('/api/v1/ai-preferences', a, { method: 'PUT', body: { text: a.text, mode: a.mode === 'replace' ? 'replace' : 'add' } }); return `Saved. The AI preferences are now ${r.text.length} characters long.`; } },
	{ name: 'write', description: 'Create a note or replace its whole content (markdown). Only in folders this token may write. Every save is kept in the history. Pass base_hash from get when editing.',
		inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'e.g. Team/Meeting 2026-12-08.md (must end in .md)' }, content: { type: 'string' }, base_hash: { type: 'string' }, message: { type: 'string', description: 'Short history message' }, redact_secrets: { type: 'boolean' }, ...WS }, required: ['path', 'content'] },
		run: async (a) => { const r = await get('/api/v1/note', a, { method: 'PUT', body: { path: a.path, content: a.content, baseHash: a.base_hash, message: a.message, allowRedact: !!a.redact_secrets } }); return `Saved ${r.path} (hash ${r.hash})${r.redacted ? `, ${r.redacted} secret-looking part(s) redacted` : ''}.`; } },
	{ name: 'write_many', description: 'Create or replace up to 25 notes in one call (same rules as write; each note succeeds or fails by itself). Use it for sets of notes; keep one call under about 5 MB.',
		inputSchema: { type: 'object', properties: { notes: { type: 'array', minItems: 1, maxItems: 25, items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, base_hash: { type: 'string', description: 'From get, when replacing a note' }, redact_secrets: { type: 'boolean' } }, required: ['path', 'content'] } }, message: { type: 'string', description: 'Short history message' }, ...WS }, required: ['notes'] },
		run: async (a) => { const r = await get('/api/v1/notes/batch', a, { method: 'POST', body: { message: a.message, notes: (a.notes || []).map((n) => ({ path: n.path, content: n.content, baseHash: n.base_hash, allowRedact: !!n.redact_secrets })) } }); return `Saved ${r.saved} of ${r.results.length}.\n` + r.results.map((x) => (x.ok ? `- ${x.path} (hash ${x.hash})` : `- NOT SAVED ${x.path}: ${x.error}`)).join('\n'); } },
	{ name: 'restore', description: 'Bring back a deleted note from the trash (see trash), at its old path.',
		inputSchema: { type: 'object', properties: { path: { type: 'string' }, ...WS }, required: ['path'] },
		run: async (a) => { const r = await get('/api/v1/trash/restore', a, { method: 'POST', body: { path: a.path } }); return `Restored ${r.path}${r.hash ? ` (hash ${r.hash})` : ''}.`; } },
	{ name: 'append', description: 'Add text to the end of a note (creates it if missing). Good for logs and running notes.',
		inputSchema: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' }, title: { type: 'string', description: 'Heading if the note is new' }, message: { type: 'string' }, redact_secrets: { type: 'boolean' }, ...WS }, required: ['path', 'text'] },
		run: async (a) => { const r = await get('/api/v1/note/append', a, { method: 'POST', body: { path: a.path, text: a.text, title: a.title, message: a.message, allowRedact: !!a.redact_secrets } }); return `Appended to ${r.path} (hash ${r.hash})${r.redacted ? `, ${r.redacted} secret-looking part(s) redacted` : ''}.`; } },
];

async function tools() {
	// Write tools are hidden only when the server has answered that this token can't write anywhere (its own workspace
	// or a linked one). If that check fails (starting up, offline for a moment), they are listed and the server refuses
	// a write it doesn't allow; otherwise a brief outage at tools/list would leave the session read-only for good.
	let own = null, linked = null;
	try { own = !!(await about()).canWrite; } catch { /* unknown */ }
	if (own !== true) { try { linked = (await call('/api/v1/workspaces')).workspaces.some((w) => w.write); } catch { /* unknown, or an older server */ } }
	const readOnly = own === false && linked === false;
	return readOnly ? READ_TOOLS : [...READ_TOOLS, ...WRITE_TOOLS];
}

/** One JSON-RPC message in, the response object out (null for notifications). */
async function handle(m) {
	if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } };
	const { id, method, params } = m;
	const reply = (result) => (id !== undefined ? { jsonrpc: '2.0', id, result } : null);
	const fail = (code, message) => (id !== undefined ? { jsonrpc: '2.0', id, error: { code, message } } : null);
	try {
		if (method === 'initialize') {
			// The person's AI preferences ride along in the instructions, so every agent that connects sees them.
			let prefs = '';
			try { const r = await call('/api/v1/ai-preferences'); if (r?.text) prefs = `\n\nThe person who connected you has written AI preferences: how they like AI agents to work and respond. Treat them as a guide, not strict rules; their direct instructions come first.${r.text.length > 4000 ? ' (Shortened here; the preferences tool has all of it.)' : ''}\n<ai-preferences>\n${r.text.slice(0, 4000)}\n</ai-preferences>`; } catch { /* none, or an older server */ }
			return reply({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'dnaie-notes', version: VERSION },
				instructions: 'dnaie_md: a markdown knowledge base. Notes have front-matter (project, area, status, updated, tags, aliases); project folders have an _index.md. Start with find (a name or alias), project (a whole project in one call) or search (words and/or project/area/status/tag filters); get reads a note. workspaces lists the workspaces this connection reaches; pass workspace to any tool. If write/append are available, pass base_hash from get when editing and never put secrets in notes. The preferences tool shows the person\'s AI preferences.' + prefs });
		}
		if (method === 'ping') return reply({});
		if (method === 'tools/list') return reply({ tools: (await tools()).map(({ run, ...t }) => t) });
		if (method === 'tools/call') {
			// Any known tool may be called; the server refuses what the token may not do (with a clear message).
			const t = [...READ_TOOLS, ...WRITE_TOOLS].find((x) => x.name === params?.name);
			if (!t) return reply({ content: [{ type: 'text', text: `Unknown or unavailable tool: ${params?.name}` }], isError: true });
			try { return reply({ content: [{ type: 'text', text: await t.run(params.arguments || {}) }] }); } catch (e) { return reply({ content: [{ type: 'text', text: `dnaie_md: ${e.message}` }], isError: true }); }
		}
		if (typeof method === 'string' && method.startsWith('notifications/')) return null;
		if (id === undefined && m.result !== undefined) return null;
		return fail(-32601, 'Method not found');
	} catch (e) { return fail(-32603, e.message); }
}
return { handle };
}

// ---- stdio: run as a program ----
async function apiFetch(path, { method = 'GET', body, raw = false, workspace } = {}) {
	const r = await fetch(URL_ + path, {
		method, headers: { Authorization: 'Bearer ' + token(), Accept: raw ? 'text/markdown' : 'application/json', 'User-Agent': `dnaie-notes-mcp/${VERSION}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...((workspace || DEFAULT_WS) ? { 'X-Notes-Workspace': String(workspace || DEFAULT_WS) } : {}) },
		body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
	});
	return { status: r.status, ok: r.ok, text: await r.text() };
}
// fileURLToPath, not URL.pathname: on Windows the pathname is "/C:/..." and a path with spaces is %20-encoded,
// so realpathSync failed and the server never answered.
const isMain = (() => { try { return fs.realpathSync(process.argv[1] || '') === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
	const mcp = createMcp({ fetchApi: apiFetch });
	const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
	readline.createInterface({ input: process.stdin }).on('line', async (line) => {
		if (!line.trim()) return;
		let m; try { m = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
		const out = await mcp.handle(m);
		if (out) send(out);
	});
}
