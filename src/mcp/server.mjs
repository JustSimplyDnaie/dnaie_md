#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// dnaie_md MCP server (stdio). Lets an AI agent (Claude Code, Claude Desktop, any MCP client) search, read and,
// if its token allows, write notes in a dnaie_md install. No dependencies; Node.js 18+.
// Code by JustSimplyDnaie (https://dnaie.com).
//
//   NOTES_URL         the install, e.g. https://notes.example.com or http://localhost:8137 (default)
//   NOTES_TOKEN_FILE  file holding an API token (Settings → Agent tokens, or admin.mjs token create); or
//   NOTES_TOKEN       the token itself (a file is better: it stays out of process lists and configs)
//
//   claude mcp add --scope user dnaie-notes -e NOTES_URL=https://notes.example.com -e NOTES_TOKEN_FILE=$HOME/.config/dnaie-notes/token -- node /path/to/mcp/server.mjs
//
// What the agent can see and change is decided by the token's scopes on the server, never here.
import fs from 'node:fs';
import readline from 'node:readline';

const VERSION = "2026.12.12";
const URL_ = String(process.env.NOTES_URL || 'http://localhost:8137').replace(/\/+$/, '');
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
		throw Object.assign(new Error(r.status === 422 ? `${msg} (${j?.secrets || 'some'} found). Remove it, or call again with redact_secrets: true to save it with those parts replaced by [REDACTED].` : r.status === 409 ? `${msg}. Read the note again (get) and retry with its new hash.` : msg), { status: r.status });
	}
	return raw ? text : j;
}

let info = null;
async function about() { if (!info) info = await call('/api/v1/token'); return info; }

const strip = (h) => String(h || '').replace(/<mark>/g, '«').replace(/<\/mark>/g, '»').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const when = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '');
const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && v !== null).map(([k, v]) => [k, String(v)])).toString();

const READ_TOOLS = [
	{ name: 'search', description: 'Full-text search of the notes this token can read. Returns paths, titles and snippets (matches in «»). Use get to read a note.',
		inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Words to find; "quotes" for a phrase' }, folder: { type: 'string', description: 'Only under this folder, e.g. Team' }, limit: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['query'] },
		run: async (a) => {
			const r = await call('/api/v1/search?' + q({ q: a.query, prefix: a.folder, limit: a.limit || 20 }));
			if (!r.results.length) return `No results for "${a.query}".`;
			return `${r.total} result(s) for "${a.query}":\n\n` + r.results.map((x) => `- ${x.title} — ${x.path}${x.mtime ? ` (updated ${when(x.mtime)})` : ''}${x.snippet ? `\n  ${strip(x.snippet)}` : ''}`).join('\n');
		} },
	{ name: 'get', description: 'Read one note: its markdown, tags, backlinks and a hash (pass the hash to write to avoid overwriting someone else\'s change).',
		inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'Vault path, e.g. Team/Plans.md' } }, required: ['path'] },
		run: async (a) => {
			const n = await call('/api/v1/note?' + q({ path: a.path, render: 0 }));
			if (n.markdown === undefined) return `${n.title} (${n.path}): only the title is visible to this token.`;
			const bl = n.backlinks?.items?.length ? `\nLinked from: ${n.backlinks.items.map((x) => x.path).join(', ')}` : '';
			return `Path: ${n.path}\nTitle: ${n.title}\nUpdated: ${when(n.mtime)}\nHash: ${n.hash}\nEditable with this token: ${n.editable ? 'yes' : 'no'}${n.tags?.length ? `\nTags: ${n.tags.join(', ')}` : ''}${bl}\n\n---\n${n.markdown}`;
		} },
	{ name: 'list', description: 'List notes (path, title, updated) under a folder, A to Z. Page with cursor.',
		inputSchema: { type: 'object', properties: { folder: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 500 }, cursor: { type: 'string', description: 'The "next" value from the previous page' } } },
		run: async (a) => {
			const r = await call('/api/v1/notes?' + q({ prefix: a.folder, limit: a.limit || 100, cursor: a.cursor }));
			if (!r.items.length) return 'Nothing here this token can see.';
			return `${r.total} item(s)${a.folder ? ' under ' + a.folder : ''}:\n` + r.items.map((x) => `- ${x.path}${x.title && !x.path.endsWith(x.title + '.md') ? ` — ${x.title}` : ''}${x.locked ? ' [locked]' : ''} (${when(x.mtime)})`).join('\n') + (r.next ? `\n\nMore: call list with cursor "${r.next}"` : '');
		} },
	{ name: 'recent', description: 'Most recently changed notes this token can read.',
		inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } },
		run: async (a) => { const r = await call('/api/v1/recent?' + q({ limit: a.limit || 20 })); return r.items.map((x) => `- ${when(x.mtime)}  ${x.path}`).join('\n') || 'Nothing yet.'; } },
	{ name: 'backlinks', description: 'Notes that link to a note.',
		inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
		run: async (a) => { const r = await call('/api/v1/backlinks?' + q({ path: a.path })); return r.items.map((x) => `- ${x.title} — ${x.path}`).join('\n') || 'No backlinks this token can see.'; } },
	{ name: 'about', description: 'What this connection can read and write (the token\'s scopes).',
		inputSchema: { type: 'object', properties: {} },
		run: async () => { const t = await about(); const s = t.scopes; return `Connected to ${t.site} ${t.version} at ${where} as token "${t.name}".\nReads: ${(s.read || []).map((x) => x || 'everything outside Personal').join(', ') || 'nothing outside Personal'}${s.personal?.length ? '; Personal: ' + s.personal.join(', ') : ''}.\nWrites: ${(s.write || []).length ? s.write.map((x) => x || 'everywhere it can read').join(', ') : 'nothing (read-only)'}.${t.expires ? `\nExpires ${when(t.expires)}.` : ''}`; } },
];
const WRITE_TOOLS = [
	{ name: 'write', description: 'Create a note or replace its whole content (markdown). Only in folders this token may write. Every save is kept in the history. Pass base_hash from get when editing.',
		inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'e.g. Team/Meeting 2026-12-08.md (must end in .md)' }, content: { type: 'string' }, base_hash: { type: 'string' }, message: { type: 'string', description: 'Short history message' }, redact_secrets: { type: 'boolean' } }, required: ['path', 'content'] },
		run: async (a) => { const r = await call('/api/v1/note', { method: 'PUT', body: { path: a.path, content: a.content, baseHash: a.base_hash, message: a.message, allowRedact: !!a.redact_secrets } }); return `Saved ${r.path} (hash ${r.hash})${r.redacted ? `, ${r.redacted} secret-looking part(s) redacted` : ''}.`; } },
	{ name: 'append', description: 'Add text to the end of a note (creates it if missing). Good for logs and running notes.',
		inputSchema: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' }, title: { type: 'string', description: 'Heading if the note is new' }, message: { type: 'string' }, redact_secrets: { type: 'boolean' } }, required: ['path', 'text'] },
		run: async (a) => { const r = await call('/api/v1/note/append', { method: 'POST', body: { path: a.path, text: a.text, title: a.title, message: a.message, allowRedact: !!a.redact_secrets } }); return `Appended to ${r.path} (hash ${r.hash})${r.redacted ? `, ${r.redacted} secret-looking part(s) redacted` : ''}.`; } },
];

async function tools() {
	let canWrite = false;
	try { canWrite = !!(await about()).canWrite; } catch { /* listed read tools still explain the error when called */ }
	return canWrite ? [...READ_TOOLS, ...WRITE_TOOLS] : READ_TOOLS;
}

/** One JSON-RPC message in, the response object out (null for notifications). */
async function handle(m) {
	if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } };
	const { id, method, params } = m;
	const reply = (result) => (id !== undefined ? { jsonrpc: '2.0', id, result } : null);
	const fail = (code, message) => (id !== undefined ? { jsonrpc: '2.0', id, error: { code, message } } : null);
	try {
		if (method === 'initialize') {
			return reply({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'dnaie-notes', version: VERSION },
				instructions: 'dnaie_md: a markdown knowledge base. Use search to find notes, get to read one, list/recent to browse. If write/append are available, keep notes in markdown, pass base_hash from get when editing, and never put secrets in notes.' });
		}
		if (method === 'ping') return reply({});
		if (method === 'tools/list') return reply({ tools: (await tools()).map(({ run, ...t }) => t) });
		if (method === 'tools/call') {
			const t = (await tools()).find((x) => x.name === params?.name);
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
async function apiFetch(path, { method = 'GET', body, raw = false } = {}) {
	const r = await fetch(URL_ + path, {
		method, headers: { Authorization: 'Bearer ' + token(), Accept: raw ? 'text/markdown' : 'application/json', 'User-Agent': `dnaie-notes-mcp/${VERSION}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
		body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
	});
	return { status: r.status, ok: r.ok, text: await r.text() };
}
const isMain = (() => { try { return fs.realpathSync(process.argv[1] || '') === fs.realpathSync(new URL(import.meta.url).pathname); } catch { return false; } })();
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
