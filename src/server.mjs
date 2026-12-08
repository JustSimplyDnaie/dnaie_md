// SPDX-License-Identifier: Apache-2.0
// dnaie_md server. Listens on config listen (127.0.0.1 by default); put your own HTTPS proxy or tunnel in
// front of it for a public address. Code by JustSimplyDnaie (https://dnaie.com).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config, VERSION, VAULT, DATA, APP_DIR, INSTALL, ensureDirs, ownZones, setupNeeded, configFile, secret, writeConfig, authMode, WORKSPACE, SOCKET } from './lib/config.mjs';
import { open } from './lib/db.mjs';
import * as idx from './lib/indexer.mjs';
import * as gitv from './lib/git.mjs';
import * as A from './lib/access.mjs';
import * as auth from './lib/auth.mjs';
import { renderMarkdown, renderPlain, splitFrontMatter } from './lib/markdown.mjs';
import { redact, isMarkdown } from './lib/rules.mjs';
import { send, json, redirect, readJson, readBody, readRaw, cleanPath, vaultFile, esc, clientIp, rateLimit, httpError, sha256, cookies, slugify, cookie, isLoopback, rand } from './lib/util.mjs';
import * as quota from './lib/quota.mjs';
import * as pw from './lib/passwords.mjs';
import { zipWriter } from './lib/zip.mjs';
import { isTextDoc } from './lib/rules.mjs';
import * as setup from './lib/setup.mjs';
import * as upd from './lib/update.mjs';

ensureDirs();
open();

const PUBLIC_DIR = path.join(APP_DIR, 'public');
const SHELL = fs.readFileSync(path.join(PUBLIC_DIR, 'shell.html'), 'utf8');
// Asset URLs carry a hash of the files, so a redeploy of the same version never serves stale cached code;
// the "updated" pop-up compares the same string.
const BUILD = sha256(['shell.html', 'app.js', 'app.css', 'icons.svg'].map((f) => fs.readFileSync(path.join(PUBLIC_DIR, f), 'utf8')).join('\0')).slice(0, 10);
const UI_VERSION = `${VERSION}+${BUILD}`;

const csp = () => {
	const c = config();
	const hub = authMode() === 'oidc' && c.oidc.issuer ? ' ' + new URL(c.oidc.issuer).origin : '';
	return ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "connect-src 'self'",
		"manifest-src 'self'", `form-action 'self'${hub}`, "frame-ancestors 'none'", "base-uri 'none'"].join('; ');
};
function baseHeaders(res, { indexable = false } = {}) {
	res.setHeader('Content-Security-Policy', csp());
	if (config().baseUrl.startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Referrer-Policy', 'same-origin');
	res.setHeader('X-Frame-Options', 'DENY');
	res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
	res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
	res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
	if (!indexable) res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
}

// ---- Visibility helpers ----
let cache = new Map();
function viewerKey(v) { return `${v.kind}|${v.uid}|${v.tokenId || ''}|${v.editor}|${v.team}`; }
let accessGen = 0;
export function bumpAccess() { accessGen++; cache = new Map(); }
/** All entries the viewer can at least see the name of: [{ e, L }]. Cached per index generation. */
function visible(v) {
	const key = `${idx.gen()}|${accessGen}|${viewerKey(v)}`;
	let r = cache.get(key);
	if (r) return r;
	r = [];
	for (const e of idx.all().values()) { const L = A.level(e, v); if (L >= A.NAME) r.push({ e, L }); }
	if (cache.size > 30) cache = new Map();
	cache.set(key, r);
	return r;
}
function levelOf(p, v) { return A.level(idx.get(p), v); }

function entryOut(e, L) {
	const o = { path: e.path, title: e.title, kind: e.kind, size: e.size, mtime: e.mtime };
	if (e.is_dir) o.isDir = true;
	if (e.kind === 'locked') { o.locked = true; if (e.meta?.count) o.count = e.meta.count; }
	if (e.origin) o.origin = e.origin;
	if (L >= A.READ && e.tags?.length) o.tags = e.tags;
	if (L === A.TITLE) o.titleOnly = true;
	return o;
}

function linkEnv(v, fromPath) {
	const view = (p) => {
		const L = levelOf(p, v);
		if (L >= A.TITLE) return { path: p };
		if (A.zoneOf(p)) return { hidden: true, mode: A.personalLinkMode(p) };
		return { hidden: true, mode: 'hidden' };
	};
	return {
		fromPath,
		resolve: (t, from) => { const p = idx.resolveWiki(t, from); return p ? view(p) : null; },
		resolveRel: (h, from) => { const p = idx.resolveRel(h, from); if (!p) return null; const r = view(p); const hash = h.includes('#') ? h.split('#')[1] : ''; return { ...r, hash }; },
		image: (t, from, embed) => {
			const p = idx.resolveImage(t, from, embed);
			if (!p) return null;
			return A.level({ path: p, kind: 'file', is_dir: false, fm: {} }, v) >= A.READ ? { src: '/file/' + p.split('/').map(encodeURIComponent).join('/') } : { hidden: true };
		},
	};
}

function backlinksFor(p, v) {
	const out = []; let privateCount = 0;
	for (const src of idx.backlinkRows(p)) {
		const e = idx.get(src);
		const L = A.level(e, v);
		if (L >= A.TITLE) out.push({ path: src, title: e.title, titleOnly: L === A.TITLE || undefined });
		else if (A.zoneOf(src) && A.personalLinkMode(src) === 'stub') privateCount++;
	}
	out.sort((a, b) => a.title.localeCompare(b.title));
	return { items: out, privateCount };
}

function ftsQuery(q) {
	const terms = String(q).match(/"[^"]+"|[^\s"]+/g) || [];
	const parts = [];
	for (let t of terms.slice(0, 12)) {
		const phrase = t.startsWith('"');
		t = t.replace(/"/g, '').trim();
		if (!t) continue;
		const clean = t.replace(/[^\p{L}\p{N}_\s.\/-]/gu, ' ').trim();
		if (!clean) continue;
		parts.push(phrase ? `"${clean}"` : clean.split(/[\s.\/-]+/).filter(Boolean).map((w) => `"${w}"*`).join(' '));
	}
	return parts.join(' AND ');
}

function search(q, v, { limit = 20, offset = 0, prefix = '' } = {}) {
	const fq = ftsQuery(q);
	if (!fq) return { q, total: 0, results: [] };
	let rows;
	try {
		rows = open().prepare(`SELECT path, snippet(fts, 2, char(1), char(2), '…', 14) AS snip, bm25(fts, 0, 8, 1, 3) AS score FROM fts WHERE fts MATCH ? ORDER BY score LIMIT 600`).all(fq);
	} catch { return { q, total: 0, results: [], error: 'Could not read that search' }; }
	const res = [];
	for (const r of rows) {
		if (prefix && !r.path.startsWith(prefix)) continue;
		const e = idx.get(r.path); if (!e) continue;
		const L = A.level(e, v);
		if (L < A.TITLE) continue;
		const o = entryOut(e, L);
		if (L >= A.READ && r.snip && e.kind !== 'locked' && e.kind !== 'file') o.snippet = esc(r.snip).replace(/\x01/g, '<mark>').replace(/\x02/g, '</mark>');
		res.push(o);
	}
	return { q, total: res.length, results: res.slice(offset, offset + limit) };
}

function switcher(q, v, limit = 30) {
	const s = String(q || '').toLowerCase().trim();
	const items = visible(v).filter(({ L }) => L >= A.TITLE);
	if (!s) {
		return items.filter(({ e }) => e.kind === 'note').sort((a, b) => b.e.mtime - a.e.mtime).slice(0, limit).map(({ e, L }) => entryOut(e, L));
	}
	const words = s.split(/\s+/);
	const scored = [];
	for (const { e, L } of items) {
		const t = e.title.toLowerCase(), p = e.path.toLowerCase();
		let score = 0, ok = true;
		for (const w of words) {
			if (t.startsWith(w)) score += 10; else if (t.includes(w)) score += 6; else if (p.includes(w)) score += 2; else { ok = false; break; }
		}
		if (!ok) continue;
		if (e.kind === 'note') score += 2;
		if (e.kind === 'locked' || e.kind === 'file') score -= 3;
		score -= p.length / 200;
		scored.push({ score, e, L });
	}
	return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(({ e, L }) => entryOut(e, L));
}

function tree(dir, v) {
	const pre = dir ? dir + '/' : '';
	const kids = new Map();
	const zoneRootOf = (p) => { const z = A.zoneOf(p); return z ? z.root : null; };
	for (const { e, L } of visible(v)) {
		if (pre && !e.path.startsWith(pre)) continue;
		const rest = e.path.slice(pre.length);
		const slash = rest.indexOf('/');
		const name = slash < 0 ? rest : rest.slice(0, slash);
		const childPath = pre + name;
		if (L === A.NAME) {
			// Only section names: reveal the zone root and its section folders, nothing inside.
			const z = A.zoneOf(e.path);
			if (!z || !z.section) continue;
			if (childPath !== z.root && childPath !== z.root + '/' + z.section) continue;
			if (slash < 0) continue;
			// The zone root opens (to list section names); a name-only section does not.
			const k = kids.get(name) || (childPath === z.root ? { name, path: childPath, type: 'dir', count: 0, namesOnly: true } : { name, path: childPath, type: 'section', count: 0, hiddenInside: true });
			kids.set(name, k);
			continue;
		}
		if (slash < 0) {
			kids.set(name, { ...entryOut(e, L), name, type: e.kind });
		} else {
			const k = kids.get(name) || { name, path: childPath, type: 'dir', count: 0 };
			if (k.type === 'dir' || k.type === 'section') { k.count++; k.mtime = Math.max(k.mtime || 0, e.mtime); }
			if (zoneRootOf(childPath) && A.zoneOf(childPath, true)?.section) k.type = 'section';
			delete k.hiddenInside; delete k.namesOnly;
			kids.set(name, k);
		}
	}
	const order = { dir: 0, section: 0, note: 1, text: 1, file: 2, locked: 2 };
	return [...kids.values()].sort((a, b) => (order[a.type] - order[b.type]) || a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }));
}

function graph(v, center, depth = 1) {
	const nodes = new Map(); const links = [];
	const ok = (p) => { const e = idx.get(p); return e && A.level(e, v) >= A.TITLE ? e : null; };
	const all = idx.allLinks();
	if (center) {
		const seen = new Set([center]); let frontier = [center];
		for (let d = 0; d < Math.min(2, depth); d++) {
			const next = [];
			for (const l of all) {
				if (frontier.includes(l.src) && !seen.has(l.dst)) { seen.add(l.dst); next.push(l.dst); }
				if (frontier.includes(l.dst) && !seen.has(l.src)) { seen.add(l.src); next.push(l.src); }
			}
			frontier = next;
		}
		for (const p of seen) { const e = ok(p); if (e) nodes.set(p, e); }
	} else {
		for (const l of all) { for (const p of [l.src, l.dst]) { if (!nodes.has(p)) { const e = ok(p); if (e) nodes.set(p, e); } } }
	}
	for (const l of all) if (nodes.has(l.src) && nodes.has(l.dst)) links.push({ s: l.src, t: l.dst });
	const group = (p) => { const s = p.split('/'); return A.isReadOnlyArea(p) ? s.slice(0, 2).join('/') : s[0]; };
	return { nodes: [...nodes.values()].slice(0, 2000).map((e) => ({ id: e.path, title: e.title, group: group(e.path) })), links };
}

function unlinked(p, v) {
	const e = idx.get(p); if (!e) return [];
	const names = [...new Set([e.title, e.path.split('/').pop().replace(/\.(md|markdown|mdx)$/i, '')])].filter((n) => n.length >= 4 && !/^(claude|readme|index|notes?)$/i.test(n));
	const linked = new Set(idx.backlinkRows(p));
	const out = new Map();
	for (const n of names) {
		const q = `"${n.replace(/[^\p{L}\p{N}_\s-]/gu, ' ').trim()}"`;
		if (q.length < 6) continue;
		let rows = [];
		try { rows = open().prepare(`SELECT path, snippet(fts, 2, char(1), char(2), '…', 12) AS snip FROM fts WHERE fts MATCH ? LIMIT 60`).all('body:' + q); } catch { continue; }
		for (const r of rows) {
			if (r.path === p || linked.has(r.path) || out.has(r.path)) continue;
			const s = idx.get(r.path); if (!s || A.level(s, v) < A.READ) continue;
			out.set(r.path, { path: r.path, title: s.title, snippet: esc(r.snip).replace(/\x01/g, '<mark>').replace(/\x02/g, '</mark>') });
		}
	}
	return [...out.values()].slice(0, 30);
}

/** Remove folders left empty after a delete or move (never the top-level folders). */
function pruneEmpty(rel) {
	const parts = String(rel).split('/'); parts.pop();
	while (parts.length > 1) {
		const d = vaultFile(parts.join('/'));
		try { if (!d || fs.readdirSync(d).length) return; fs.rmdirSync(d); } catch { return; }
		parts.pop();
	}
}

function readVault(p) { const f = vaultFile(p); if (!f) throw httpError(400, 'bad path'); return fs.readFileSync(f, 'utf8'); }

function sourcesStatus() {
	let st = {};
	try { st = JSON.parse(fs.readFileSync(path.join(DATA, 'sync-status.json'), 'utf8')); } catch { /* not run yet */ }
	return Object.entries(st).map(([id, m]) => ({ id, host: m.host, scannedAt: m.scannedAt, ok: m.ok, error: m.error || '', copied: m.copied || 0, listed: m.listed || 0, locked: m.locked || 0, redactions: m.redactions || 0, lastOk: m.lastOk || '' }));
}

function noteJson(p, v, { render = true } = {}) {
	const e = idx.get(p);
	const L = A.level(e, v);
	if (L < A.TITLE) return null;
	const base = { ...entryOut(e, L), level: L, editable: L === A.WRITE };
	if (L === A.TITLE || e.kind === 'locked' || e.kind === 'file') return base;
	const text = readVault(p);
	const out = { ...base, hash: e.hash, markdown: text, visibility: A.zoneOf(p) ? 'personal' : A.visibilityOf(e), readOnly: A.isReadOnlyArea(p) };
	if (render) {
		if (e.kind === 'note') { const r = renderMarkdown(text, linkEnv(v, p)); out.html = r.html; out.outline = r.outline; out.fm = r.fm; }
		else out.html = renderPlain(text);
		out.backlinks = backlinksFor(p, v);
		const z = A.zoneOf(p); if (z) out.personal = { root: z.root, section: z.section, mode: A.sectionMode(z.owner, z.section) };
	}
	return out;
}

function llmsTxt(v) {
	const c = config();
	const items = visible(v).filter(({ L, e }) => L >= A.READ && (e.kind === 'note' || e.kind === 'text')).map(({ e }) => e).sort((a, b) => a.path.localeCompare(b.path));
	const groups = new Map();
	for (const e of items) { const s = e.path.split('/'); const g = A.isReadOnlyArea(e.path) ? s.slice(0, 2).join('/') : (s.length > 1 ? s[0] : '(top level)'); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(e); }
	const u = c.baseUrl;
	let t = `# ${c.siteName}\n\n> ${String(c.description).replace(/\n/g, ' ')}\n\n`;
	t += `Authenticate with \`Authorization: Bearer <token>\`. Everything is read-only JSON or raw markdown.\n\n## API\n\n`;
	t += `- [List](${u}/api/v1/notes?limit=200): notes and documents (path, title, tags, size, mtime); page with \`cursor\` from \`next\`; filter with \`prefix=\` and \`kind=note|text|file|locked\`\n`;
	t += `- [Search](${u}/api/v1/search?q=term): full-text search with snippets; \`limit\`, \`offset\`, \`prefix\`\n`;
	t += `- [Note](${u}/api/v1/note?path=PATH): JSON with markdown, front-matter, backlinks and outline (\`render=0\` skips HTML)\n`;
	t += `- [Raw](${u}/api/v1/raw?path=PATH): the markdown file itself\n`;
	t += `- [Tags](${u}/api/v1/tags), [Recent](${u}/api/v1/recent), [Graph](${u}/api/v1/graph), [Backlinks](${u}/api/v1/backlinks?path=PATH)\n\n`;
	for (const [g, list] of groups) {
		t += `## ${g} (${list.length})\n\n`;
		for (const e of list.slice(0, 400)) t += `- [${e.title.replace(/[\[\]]/g, '')}](${u}/api/v1/raw?path=${encodeURIComponent(e.path)}): ${e.path}\n`;
		if (list.length > 400) t += `- … ${list.length - 400} more: ${u}/api/v1/notes?prefix=${encodeURIComponent(g)}\n`;
		t += '\n';
	}
	return t;
}

// ---- Writing ----
function checkWritablePath(p, v) {
	if (!p || !isMarkdown(p) || !/\.md$/i.test(p)) throw httpError(400, 'Notes are .md files');
	checkWritableAny(p, v);
}
/** May the viewer create or change the file at p (any kind)? */
function checkWritableAny(p, v) {
	if (!p) throw httpError(400, 'path required');
	if (A.isReadOnlyArea(p)) throw httpError(403, 'This folder holds copies from elsewhere; edit them at their source');
	const parts = p.split('/');
	if (parts.some((s) => s.startsWith('.') || s.length > 120)) throw httpError(400, 'Folder and file names cannot start with a dot');
	const e = idx.get(p);
	if (e) { if (A.level(e, v) < A.WRITE) throw httpError(403, 'You cannot edit this note'); return; }
	if (v.kind === 'token') { if (!A.tokenCanWrite(v, p)) throw httpError(403, 'This token cannot write there'); return; }
	// New note: editors anywhere outside Personal zones; a zone only by its owner.
	const z = A.zoneOf(p);
	if (z ? !(v.kind === 'local' || (v.kind === 'person' && v.uid === z.owner && v.allowed)) : !v.editor) throw httpError(403, 'You cannot create notes here');
}

async function saveNote(p, content, v, { baseHash, message, allowRedact }) {
	checkWritablePath(p, v);
	if (typeof content !== 'string' || content.length > 2 * 1024 * 1024) throw httpError(400, 'Content missing or too large');
	const e = idx.get(p);
	if (e && baseHash !== undefined && baseHash !== e.hash) {
		const cur = readVault(p);
		if (sha256(cur).slice(0, 16) !== baseHash) throw Object.assign(httpError(409, 'This note changed since you opened it'), { extra: { conflict: true, hash: e.hash } });
	}
	if (!e && baseHash) throw Object.assign(httpError(409, 'This note was deleted or moved since you opened it'), { extra: { conflict: true } });
	const r = redact(content);
	if (r.count && !allowRedact) throw Object.assign(httpError(422, 'Secret-looking text found'), { extra: { secrets: r.count } });
	const text = r.count ? r.text : content;
	const f = vaultFile(p); if (!f) throw httpError(400, 'bad path');
	await quota.serial(() => {
		const bytes = Buffer.byteLength(text);
		quota.checkRoom(bytes);
		fs.mkdirSync(path.dirname(f), { recursive: true });
		const tmp = f + '.tmp-' + process.pid;
		fs.writeFileSync(tmp, text);
		fs.renameSync(tmp, f);
		quota.added(bytes);
	});
	const rev = await gitv.commit([p], message || `${e ? 'Edit' : 'Create'} ${p}`, v);
	idx.update();
	return { path: p, hash: idx.get(p)?.hash, rev, redacted: r.count || 0 };
}

// ---- dnAI-e (and other) imports ----
const IMPORT_KINDS = new Set(['note', 'memory', 'chat', 'document']);
async function importItems(body, v) {
	const src = String(body.source || 'dnai-e').toLowerCase();
	if (!/^[a-z0-9-]{2,30}$/.test(src) || !(v.scopes?.import || []).includes(src)) throw httpError(403, 'This token cannot import from that source');
	const items = Array.isArray(body.items) ? body.items : [];
	const deleted = Array.isArray(body.deleted) ? body.deleted : [];
	if (items.length > 200 || deleted.length > 500) throw httpError(413, 'At most 200 items (and 500 deletions) per request');
	const incoming = items.reduce((n, it) => n + (typeof it?.markdown === 'string' ? Buffer.byteLength(it.markdown) : 0), 0);
	quota.checkRoom(incoming);
	quota.added(incoming);
	const mapFile = path.join(VAULT, '.notes', `import-${src}.json`);
	fs.mkdirSync(path.dirname(mapFile), { recursive: true });
	let map = {};
	try { map = JSON.parse(fs.readFileSync(mapFile, 'utf8')); } catch { /* new */ }
	const label = src === 'dnai-e' ? 'dnAI-e' : src;
	const personalRoot = ownZones(v.uid)[0] || 'Personal';
	const touched = new Set(); const results = []; let redactions = 0;
	for (const it of items) {
		const id = String(it.id || '').slice(0, 120);
		if (!/^[A-Za-z0-9._:-]{1,120}$/.test(id)) { results.push({ id, error: 'bad id' }); continue; }
		const kind = IMPORT_KINDS.has(it.kind) ? it.kind : 'note';
		const area = it.area === 'business' ? 'business' : 'personal'; // default to the private side
		const title = String(it.title || id).replace(/[\r\n]+/g, ' ').slice(0, 160);
		let md = typeof it.markdown === 'string' ? it.markdown : '';
		if (md.length > 2 * 1024 * 1024) { results.push({ id, error: 'too large' }); continue; }
		const r = redact(md); md = r.text; redactions += r.count;
		const project = it.project ? slugify(it.project) : '';
		const folder = area === 'personal'
			? `${personalRoot}/${label}/${kind === 'memory' ? 'Memory' : kind === 'chat' ? 'Chats' : kind === 'document' ? 'Documents' : 'Notes'}`
			: `${(config().readOnlyFolders || [])[0] || 'Imports'}/${label}/${project || (kind === 'document' ? 'documents' : kind + 's')}`;
		const name = `${slugify(title).slice(0, 60)}--${slugify(id).slice(0, 24)}.md`;
		const rel = `${folder}/${name}`;
		if (map[id] && map[id] !== rel) { const old = vaultFile(map[id]); if (old && fs.existsSync(old)) { fs.unlinkSync(old); pruneEmpty(map[id]); touched.add(map[id]); } }
		const fm = { title, source: label, kind, id, area, ...(it.project ? { project: String(it.project).slice(0, 80) } : {}),
			...(it.created ? { created: String(it.created).slice(0, 40) } : {}), ...(it.updated ? { updated: String(it.updated).slice(0, 40) } : {}),
			...(Array.isArray(it.tags) ? { tags: it.tags.map((t) => String(t).replace(/[^\p{L}\p{N}_\/-]/gu, '-').slice(0, 40)).slice(0, 20) } : {}) };
		const yaml = Object.entries(fm).map(([k, val]) => `${k}: ${Array.isArray(val) ? '[' + val.map((x) => JSON.stringify(x)).join(', ') + ']' : JSON.stringify(val)}`).join('\n');
		const f = vaultFile(rel); if (!f) { results.push({ id, error: 'bad path' }); continue; }
		fs.mkdirSync(path.dirname(f), { recursive: true });
		fs.writeFileSync(f, `---\n${yaml}\n---\n\n${md.trim()}\n`);
		map[id] = rel; touched.add(rel);
		results.push({ id, path: rel, redacted: r.count || undefined });
	}
	for (const idv of deleted) {
		const rel = map[String(idv)];
		if (!rel) continue;
		const f = vaultFile(rel); if (f && fs.existsSync(f)) { fs.unlinkSync(f); pruneEmpty(rel); }
		delete map[String(idv)]; touched.add(rel);
	}
	fs.writeFileSync(mapFile, JSON.stringify(map, null, 1));
	touched.add(`.notes/import-${src}.json`);
	if (touched.size) await gitv.commit([...touched], `import: ${label} ${items.length} item(s)${deleted.length ? `, ${deleted.length} removed` : ''}`, { name: label + ' import', uid: 'import' });
	idx.update();
	return { ok: true, imported: results.filter((r) => r.path).length, redactions, results };
}

// ---- HTTP ----
function themeAttr(req) {
	const t = cookies(req).dnaie_theme || '';
	return t === 'light' ? 'light' : (t === 'dark' || t === 'amoled') ? 'dark' : '';
}
function shell(req, res, v, status = 200) {
	const html = SHELL.replaceAll('{{VERSION}}', UI_VERSION).replaceAll('{{BUILD}}', BUILD).replace('{{THEME}}', themeAttr(req)).replaceAll('{{SITE}}', esc(config().siteName))
		.replace('{{MODE}}', v.allowed ? 'app' : 'public').replace('{{COOKIE_DOMAIN}}', esc(config().themeCookieDomain || ''));
	baseHeaders(res);
	send(res, status, html, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
}
function page(res, status, title, bodyHtml) {
	baseHeaders(res);
	const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><meta name="robots" content="noindex,nofollow"><link rel="stylesheet" href="/static/app.css?v=${BUILD}"><link rel="icon" href="/static/icon.svg"></head><body class="plainpage"><main class="card-page"><a class="brand" href="/"><img src="/static/icon.svg" alt="" width="32" height="32"> dnaie_md</a>${bodyHtml}</main></body></html>`;
	send(res, status, html, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
}

const STATIC_TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
function serveStatic(req, res, rel) {
	const p = cleanPath(rel);
	if (!p || p === 'shell.html') return send(res, 404, 'Not found');
	const f = path.join(PUBLIC_DIR, p);
	if (!f.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send(res, 404, 'Not found');
	baseHeaders(res);
	const ct = STATIC_TYPES[path.extname(f)] || 'application/octet-stream';
	send(res, 200, fs.readFileSync(f), { 'Content-Type': ct, 'Cache-Control': 'public, max-age=31536000, immutable' });
}

const APP_ROUTES = /^\/(?:$|n\/|f\/|search$|tags(?:\/|$)|graph$|recent$|settings$|edit\/|new$|history\/)/;

// ---- Public static folders (config mounts), e.g. a download page ----
const MOUNT_TYPES = { ...STATIC_TYPES, '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.sh': 'text/plain; charset=utf-8', '.ps1': 'text/plain; charset=utf-8',
	'.gz': 'application/gzip', '.zip': 'application/zip', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.xml': 'application/xml', '.sig': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8' };
function serveMount(req, res, prefix, dir, rest) {
	if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
	if (rest === '') return redirect(res, prefix + '/', 301);
	let rel = rest.replace(/^\//, '');
	try { rel = decodeURIComponent(rel); } catch { return send(res, 400, 'Bad path'); }
	if (rel === '' || rel.endsWith('/')) rel += 'index.html';
	const clean = cleanPath(rel);
	if (!clean || clean.split('/').some((x) => x.startsWith('.'))) return send(res, 404, 'Not found');
	const root = path.resolve(dir);
	let f = path.join(root, clean);
	if (!f.startsWith(root + path.sep)) return send(res, 404, 'Not found');
	if (fs.existsSync(f) && fs.statSync(f).isDirectory()) return redirect(res, prefix + '/' + clean + '/', 301);
	if (!fs.existsSync(f) && fs.existsSync(f + '.html')) f += '.html';
	if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { baseHeaders(res, { indexable: true }); return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' }); }
	baseHeaders(res, { indexable: true });
	res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
	const ext = path.extname(f).toLowerCase();
	const ct = MOUNT_TYPES[ext] || 'application/octet-stream';
	const cache = ext === '.html' || ext === '.json' || ext === '.sh' || ext === '.ps1' ? 'public, max-age=300, no-transform' : /\d{4}\.\d+\.\d+/.test(clean) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
	const extra = ['.gz', '.zip'].includes(ext) ? { 'Content-Disposition': `attachment; filename="${path.basename(f)}"` } : {};
	return send(res, 200, fs.readFileSync(f), { 'Content-Type': ct, 'Cache-Control': cache, ...extra });
}

// ---- Images in the vault (shown in notes; the viewer must be able to read the note's folder) ----
const IMG_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif' };
function serveVaultImage(req, res, v, rel) {
	let p; try { p = cleanPath(decodeURIComponent(rel)); } catch { p = null; }
	if (!p || !idx.isAttachment(p) || A.level({ path: p, kind: 'file', is_dir: false, fm: {} }, v) < A.READ) { baseHeaders(res); return send(res, 404, 'Not found'); }
	const f = vaultFile(p);
	if (!f || !fs.existsSync(f) || fs.statSync(f).size > 25 * 1024 * 1024) { baseHeaders(res); return send(res, 404, 'Not found'); }
	baseHeaders(res);
	return send(res, 200, fs.readFileSync(f), { 'Content-Type': IMG_TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'private, max-age=300' });
}

function checkCsrf(req, session) {
	const origin = req.headers.origin;
	if (origin && origin !== config().baseUrl) throw httpError(403, 'Cross-site request refused');
	if (!origin && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') throw httpError(403, 'Cross-site request refused');
	const t = String(req.headers['x-csrf-token'] || '');
	if (!session || t.length !== session.csrf.length || t !== session.csrf) throw httpError(403, 'Security check failed; reload the page');
}

async function api(req, res, url, ctx) {
	const { viewer: v, session, token } = ctx;
	const p0 = url.pathname;
	const q = url.searchParams;
	const method = req.method;
	if (ctx.badToken) return json(res, 401, { error: 'invalid or revoked token' });
	if (p0 === '/api/ui-version') return json(res, 200, { version: UI_VERSION });
	const mode = authMode();
	// A hosted workspace has exactly one person (its owner); people and install settings belong to the service.
	if (mode === 'hosted' && /^\/api\/v1\/(people|install)(\/|$)/.test(p0)) return json(res, 404, { error: 'Not found' });
	const publicMode = !v.allowed && v.kind === 'anon' && config().public.enabled;
	if (!v.allowed && !publicMode) return json(res, session ? 403 : 401, { error: session ? 'Your account does not have access yet' : 'Sign in first', login: '/auth/login' });
	// Tokens may write only through these, and only with a write scope (checked per path in saveNote).
	const tokenWrite = !!token && ['/api/v1/note', '/api/v1/note/append'].includes(p0) && (token.scopes.write || []).length > 0;
	if (token && method !== 'GET' && method !== 'HEAD' && p0 !== '/api/v1/import' && !tokenWrite) return json(res, 405, { error: 'This token is read-only' });
	const write = method !== 'GET' && method !== 'HEAD';
	if (write && p0 !== '/api/v1/import') {
		if (token) { if (!rateLimit('tw:' + token.id, 60, 30)) throw httpError(429, 'Too many changes; wait a minute'); }
		else {
			if (!session) throw httpError(401, 'Sign in first');
			checkCsrf(req, session);
			if (!rateLimit('w:' + session.id, 60, 30)) throw httpError(429, 'Too many changes; wait a minute');
		}
	}
	const path_ = () => { const p = cleanPath(q.get('path') || ''); if (!p) throw httpError(400, 'path required'); return p; };
	const notFound = () => json(res, 404, { error: 'Not found' });

	switch (`${method} ${p0}`) {
	case 'GET /api/v1/me': {
		const c = config();
		const oidc = mode === 'oidc';
		return json(res, 200, { kind: v.kind, uid: v.uid, name: v.name || '', editor: v.editor, team: v.team, csrf: session?.csrf, version: VERSION, personalRoots: ownZones(v.uid), owner: !!v.owner || v.kind === 'local',
			mode, hosted: mode === 'hosted', workspace: WORKSPACE, people: (mode === 'local' || oidc) && !!v.owner, quota: quota.limit(), used: quota.limit() ? quota.usage() : 0,
			exposed: mode === 'none' && (!!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) || (!isLoopback(req) && INSTALL !== 'docker')), uploads: true, export: !!session && v.editor,
			publicEnabled: !!c.public.enabled, issuer: oidc ? c.oidc.issuer : '', siteName: c.siteName, description: c.description, history: gitv.enabled(), hubSync: oidc && !!c.hubSync && !auth.isPublicClient(),
			hubLogout: oidc && !auth.isPublicClient(), cookieDomain: c.themeCookieDomain || '', appsUrl: oidc && auth.isPublicClient() ? `${c.oidc.issuer}/wp-login.php?action=dnaie_account&tab=apps` : '', readOnlyFolders: c.readOnlyFolders || [] });
	}
	case 'GET /api/v1/usage': return json(res, 200, { quota: quota.limit(), used: quota.usage(true) });
	case 'POST /api/v1/upload': {
		if (token || !session) throw httpError(403, 'Uploads need a signed-in person');
		const cu = config().uploads || {};
		const max = Math.max(1, Number(cu.maxBytes) || 10485760);
		const m = /^(.{1,80}?)\.(png|jpe?g|gif|webp|avif)$/i.exec(String(q.get('name') || '').trim());
		if (!m) throw httpError(415, 'Only images can be uploaded (png, jpg, gif, webp, avif)');
		const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase();
		const dir = cleanPath(String(q.get('dir') ?? (cu.folder || 'Attachments')));
		if (dir === null || dir.split('/').some((s) => s.startsWith('.') || s.length > 120)) throw httpError(400, 'bad folder');
		const body = await readRaw(req, max);
		if (!body.length) throw httpError(400, 'The file is empty');
		const MAGIC = { png: (b) => b.length > 8 && b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG', jpg: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
			gif: (b) => /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)), webp: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
			avif: (b) => b.toString('latin1', 4, 8) === 'ftyp' && /^avi[fs]$/.test(b.toString('latin1', 8, 12)) };
		if (!MAGIC[ext](body)) throw httpError(415, `That file is not a ${ext.toUpperCase()} image`);
		const base = slugify(m[1]).slice(0, 60) || 'image';
		let rel = '', f = null;
		for (let i = 1; i < 500; i++) {
			rel = (dir ? dir + '/' : '') + base + (i > 1 ? '-' + i : '') + '.' + ext;
			f = vaultFile(rel);
			if (!f) throw httpError(400, 'bad path');
			if (!fs.existsSync(f)) break;
		}
		checkWritableAny(rel, v);
		await quota.serial(() => {
			quota.checkRoom(body.length);
			fs.mkdirSync(path.dirname(f), { recursive: true });
			fs.writeFileSync(f, body, { flag: 'wx' });
			quota.added(body.length);
		});
		await gitv.commit([rel], `Upload ${rel}`, v);
		idx.update();
		return json(res, 200, { path: rel, embed: `![[${rel}]]` });
	}
	case 'GET /api/v1/export': {
		if (!session || !v.editor) return notFound();
		if (!rateLimit('export:' + (session.id || v.uid), 4, 3)) throw httpError(429, 'Wait a minute before exporting again');
		const files = [];
		(function walk(abs, rel) {
			let list; try { list = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
			for (const d of list) {
				if (d.name.startsWith('.') || d.isSymbolicLink()) continue;
				const r = rel ? rel + '/' + d.name : d.name;
				if (d.isDirectory()) walk(path.join(abs, d.name), r);
				else if (d.isFile() && !/\.tmp-\d+$/.test(d.name)) files.push(r);
			}
		})(VAULT, '');
		const stamp = new Date().toISOString().slice(0, 10);
		res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="dnaie-notes-${stamp}.zip"`, 'Cache-Control': 'no-store' });
		const z = zipWriter((b) => res.write(b));
		for (const r of files.sort()) {
			const e = idx.get(r) || { path: r, kind: isMarkdown(r) ? 'note' : isTextDoc(r.split('/').pop()) ? 'text' : 'file', is_dir: false, fm: {} };
			if (A.level(e, v) < A.READ && A.level({ ...e, kind: 'file' }, v) < A.READ) continue;
			const f = vaultFile(r); if (!f) continue;
			try { const st = fs.statSync(f); z.add(r, fs.readFileSync(f), st.mtimeMs); } catch { /* changed meanwhile */ }
		}
		z.end();
		return res.end();
	}
	case 'POST /api/v1/history/clear': {
		if (!(v.owner || v.kind === 'local') || !session) throw httpError(403, 'Only the owner can do that');
		if (!gitv.enabled()) throw httpError(400, 'History is off here');
		const rev = await gitv.reset(v);
		quota.recount();
		return json(res, 200, { ok: true, rev, used: quota.usage(true) });
	}
	case 'POST /api/v1/account/password': {
		if (mode !== 'local' || !session || v.kind !== 'person') return notFound();
		if (!rateLimit('pw:' + v.uid, 5, 5)) throw httpError(429, 'Too many tries; wait a minute');
		const b = await readJson(req);
		const row = open().prepare('SELECT username FROM local_users WHERE uid = ?').get(v.uid);
		if (!row || !(await pw.verify(row.username, String(b.current || '')))) throw httpError(403, 'The current password is not right');
		await pw.setPassword(v.uid, String(b.next || ''));
		auth.endSessionsOf(v.uid);
		const s = auth.createSession({ uid: v.uid, name: row.username });
		return json(res, 200, { ok: true }, { 'Set-Cookie': s.setCookie });
	}
	case 'GET /api/v1/tree': {
		const d = cleanPath(q.get('dir') || '');
		if (d === null) throw httpError(400, 'bad dir');
		return json(res, 200, { dir: d, items: tree(d, v) });
	}
	case 'GET /api/v1/notes': {
		const prefix = cleanPath(q.get('prefix') || '') ?? '';
		const kind = q.get('kind') || '';
		const limit = Math.max(1, Math.min(500, Number(q.get('limit')) || 100));
		const cursor = q.get('cursor') || '';
		const list = visible(v).filter(({ e, L }) => L >= A.TITLE && (!prefix || e.path === prefix || e.path.startsWith(prefix + '/')) && (!kind || e.kind === kind) && (!cursor || e.path > cursor))
			.sort((a, b) => (a.e.path < b.e.path ? -1 : 1));
		const page_ = list.slice(0, limit).map(({ e, L }) => entryOut(e, L));
		return json(res, 200, { items: page_, next: list.length > limit ? page_[page_.length - 1].path : null, total: list.length });
	}
	case 'GET /api/v1/note': {
		const p = path_();
		const n = noteJson(p, v, { render: q.get('render') !== '0' });
		return n ? json(res, 200, n) : notFound();
	}
	case 'GET /api/v1/raw': {
		const p = path_(); const e = idx.get(p);
		if (!e || A.level(e, v) < A.READ || !(e.kind === 'note' || e.kind === 'text')) return notFound();
		return send(res, 200, readVault(p), { 'Content-Type': (e.kind === 'note' ? 'text/markdown' : 'text/plain') + '; charset=utf-8', 'Cache-Control': 'no-store' });
	}
	case 'GET /api/v1/search': {
		const pre = cleanPath(q.get('prefix') || '') ?? '';
		return json(res, 200, search(q.get('q') || '', v, { limit: Math.min(100, Number(q.get('limit')) || 20), offset: Math.max(0, Number(q.get('offset')) || 0), prefix: pre }));
	}
	case 'GET /api/v1/switch': return json(res, 200, { items: switcher(q.get('q'), v) });
	case 'GET /api/v1/tags': {
		const counts = new Map();
		for (const { e, L } of visible(v)) if (L >= A.READ) for (const t of e.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
		return json(res, 200, { tags: [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)) });
	}
	case 'GET /api/v1/tag': {
		const t = String(q.get('name') || '').toLowerCase();
		const items = visible(v).filter(({ e, L }) => L >= A.READ && (e.tags || []).some((x) => x.toLowerCase() === t || x.toLowerCase().startsWith(t + '/'))).map(({ e, L }) => entryOut(e, L));
		return json(res, 200, { tag: t, items: items.sort((a, b) => b.mtime - a.mtime).slice(0, 500) });
	}
	case 'GET /api/v1/recent': {
		const lim = Math.min(200, Number(q.get('limit')) || 40);
		const items = visible(v).filter(({ e, L }) => L >= A.TITLE && (e.kind === 'note' || e.kind === 'text')).sort((a, b) => b.e.mtime - a.e.mtime).slice(0, lim).map(({ e, L }) => entryOut(e, L));
		return json(res, 200, { items });
	}
	case 'GET /api/v1/backlinks': { const p = path_(); if (levelOf(p, v) < A.TITLE) return notFound(); return json(res, 200, backlinksFor(p, v)); }
	case 'GET /api/v1/unlinked': { const p = path_(); if (levelOf(p, v) < A.READ) return notFound(); return json(res, 200, { items: unlinked(p, v) }); }
	case 'GET /api/v1/graph': {
		const c = q.get('path') ? cleanPath(q.get('path')) : '';
		if (c && levelOf(c, v) < A.TITLE) return notFound();
		return json(res, 200, graph(v, c, Number(q.get('depth')) || 1));
	}
	case 'GET /api/v1/history': { const p = path_(); if (levelOf(p, v) < A.READ) return notFound(); return json(res, 200, { items: await gitv.log(p, Number(q.get('limit')) || 50) }); }
	case 'GET /api/v1/diff': { const p = path_(); if (levelOf(p, v) < A.READ) return notFound(); return send(res, 200, await gitv.diff(p, String(q.get('rev') || '')), { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); }
	case 'GET /api/v1/version': { const p = path_(); if (levelOf(p, v) < A.READ) return notFound(); return send(res, 200, await gitv.show(p, String(q.get('rev') || '')), { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' }); }
	case 'GET /api/v1/sources': if (!v.editor) return notFound(); return json(res, 200, { sources: sourcesStatus() });
	case 'POST /api/v1/preview': {
		const b = await readJson(req, 3 * 1024 * 1024);
		const p = cleanPath(String(b.path || '')) || 'Notes/untitled.md';
		const r = renderMarkdown(String(b.content || ''), linkEnv(v, p));
		return json(res, 200, { html: r.html, outline: r.outline, fm: r.fm });
	}
	case 'PUT /api/v1/note': {
		const b = await readJson(req, 3 * 1024 * 1024);
		const p = cleanPath(String(b.path || ''));
		if (!p) throw httpError(400, 'path required');
		return json(res, 200, await saveNote(p, b.content, v, { baseHash: b.baseHash, message: b.message, allowRedact: !!b.allowRedact }));
	}
	case 'POST /api/v1/note/append': {
		const b = await readJson(req, 3 * 1024 * 1024);
		const p = cleanPath(String(b.path || ''));
		const text = String(b.text || '').trim();
		if (!p) throw httpError(400, 'path required');
		if (!text) throw httpError(400, 'text required');
		const e = idx.get(p);
		const content = e ? readVault(p).replace(/\s*$/, '') + '\n\n' + text + '\n' : (b.title ? `# ${String(b.title).replace(/[\r\n]+/g, ' ').slice(0, 200)}\n\n` : '') + text + '\n';
		return json(res, 200, await saveNote(p, content, v, { baseHash: e?.hash, message: b.message || `${e ? 'Append to' : 'Create'} ${p}`, allowRedact: !!b.allowRedact }));
	}
	case 'GET /api/v1/token': {
		if (!token) return notFound();
		return json(res, 200, { id: token.id, name: token.name, scopes: token.scopes, canWrite: (token.scopes.write || []).length > 0, expires: token.expires || 0, site: config().siteName, version: VERSION });
	}
	case 'GET /api/v1/attachments': {
		if (!v.editor) return notFound();
		const items = [];
		for (const p of idx.attachmentPaths()) {
			if (A.level({ path: p, kind: 'file', is_dir: false, fm: {} }, v) < A.READ) continue;
			try { const st = fs.statSync(vaultFile(p)); items.push({ path: p, size: st.size, mtime: st.mtimeMs, readOnly: A.isReadOnlyArea(p) }); } catch { /* gone */ }
		}
		return json(res, 200, { items: items.sort((a, b) => b.size - a.size).slice(0, 500) });
	}
	case 'POST /api/v1/note/delete': {
		const b = await readJson(req); const p = cleanPath(String(b.path || ''));
		if (p && !idx.get(p) && idx.isAttachment(p)) {
			// An image: whoever may write there may delete it.
			if (token) throw httpError(403, 'Tokens cannot delete images');
			checkWritableAny(p, v);
			if (A.level({ path: p, kind: 'file', is_dir: false, fm: {} }, v) < A.READ) throw httpError(403, 'You cannot delete this image');
			fs.unlinkSync(vaultFile(p)); pruneEmpty(p); quota.recount();
			const rev = await gitv.commit([p], `Delete ${p}`, v);
			idx.update();
			return json(res, 200, { ok: true, rev });
		}
		const e = p && idx.get(p);
		if (!e || A.level(e, v) < A.WRITE) throw httpError(403, 'You cannot delete this note');
		fs.unlinkSync(vaultFile(p)); pruneEmpty(p); quota.recount();
		const rev = await gitv.commit([p], `Delete ${p}`, v);
		idx.update();
		return json(res, 200, { ok: true, rev });
	}
	case 'POST /api/v1/note/rename': {
		const b = await readJson(req); const from = cleanPath(String(b.from || '')); const to = cleanPath(String(b.to || ''));
		const e = from && idx.get(from);
		if (!e || A.level(e, v) < A.WRITE) throw httpError(403, 'You cannot move this note');
		if (!to || idx.get(to) || fs.existsSync(vaultFile(to) || '/nonexistent-x')) throw httpError(409, 'A note already exists there');
		checkWritablePath(to, v);
		fs.mkdirSync(path.dirname(vaultFile(to)), { recursive: true });
		fs.renameSync(vaultFile(from), vaultFile(to)); pruneEmpty(from);
		const rev = await gitv.commit([from, to], `Move ${from} to ${to}`, v);
		idx.update();
		return json(res, 200, { ok: true, path: to, rev });
	}
	case 'GET /api/v1/prefs': {
		if (!session) return notFound();
		const own = ownZones(v.uid);
		const sections = [];
		for (const root of own) {
			const s = new Set(['']);
			for (const e of idx.all().values()) { const z = A.zoneOf(e.path, e.is_dir); if (z && z.root === root && z.section !== null) s.add(z.section); }
			for (const k of Object.keys(A.getPrefs(v.uid).sections)) s.add(k);
			for (const name of s) sections.push({ root, section: name, mode: A.sectionMode(v.uid, name) });
		}
		return json(res, 200, { prefs: A.getPrefs(v.uid), sections, modes: A.SECTION_MODES, publicEnabled: !!config().public.enabled });
	}
	case 'PUT /api/v1/prefs': {
		const b = await readJson(req);
		const cur = A.getPrefs(v.uid);
		const next = A.setPrefs(v.uid, { ...cur, ...b, sections: { ...(b.sections || cur.sections) } });
		bumpAccess();
		return json(res, 200, { prefs: next });
	}
	case 'POST /api/v1/theme': {
		const b = await readJson(req);
		const t = ['', 'light', 'dark'].includes(b.theme) ? b.theme : '';
		const ok = await auth.pushThemeToHub(v.uid, t);
		return json(res, 200, { ok, theme: t });
	}
	case 'GET /api/v1/tokens': if (!session || !v.editor) return notFound(); return json(res, 200, { tokens: auth.listTokens(v.uid) });
	case 'POST /api/v1/tokens': {
		if (!v.editor) throw httpError(403, 'Only editors can make tokens');
		const b = await readJson(req);
		const read = (Array.isArray(b.read) ? b.read : ['']).map((x) => (x === '' || x === '*' ? '' : cleanPath(String(x)))).filter((x) => x !== null).slice(0, 20);
		const own = ownZones(v.uid);
		const personal = (Array.isArray(b.personal) ? b.personal : []).filter((r) => own.includes(r));
		if (!rateLimit('mktoken:' + v.uid, 10, 10)) throw httpError(429, 'Too many new tokens; wait a minute');
		const write = (Array.isArray(b.write) ? b.write : []).map((x) => (x === '' || x === '*' ? '' : cleanPath(String(x)))).filter((x) => x !== null).slice(0, 20);
		const t = auth.createToken({ name: String(b.name || 'agent').slice(0, 80), owner: v.uid, read, personal, write, days: Math.max(0, Math.min(3650, Number(b.days) || 0)) });
		return json(res, 200, t);
	}
	case 'POST /api/v1/tokens/revoke': {
		const b = await readJson(req);
		return json(res, 200, { revoked: auth.revokeToken(String(b.id || ''), v.uid) });
	}
	// ---- People (owner): who else may sign in ----
	case 'GET /api/v1/people': {
		if (!v.owner || !session) return notFound();
		const db = open();
		const members = db.prepare('SELECT uid, name, role, added, seen FROM members ORDER BY added').all();
		const invites = db.prepare("SELECT id, role, note, created, expires FROM invites WHERE used_by = '' AND expires > ? ORDER BY created DESC").all(Date.now());
		const c = config();
		return json(res, 200, { owner: { uid: c.owner, name: v.name }, members, invites, configured: { editors: c.access.editors.uids.length + c.access.editors.roles.length, team: c.access.team.uids.length + c.access.team.roles.length } });
	}
	case 'POST /api/v1/people/invite': {
		if (!v.owner) throw httpError(403, 'Only the owner can invite people');
		const b = await readJson(req);
		const inv = auth.createInvite({ role: b.role, note: b.note || '', days: Number(b.days) || 7, by: v.uid });
		return json(res, 200, { id: inv.id, url: `${config().baseUrl}/invite/${inv.code}` });
	}
	case 'POST /api/v1/people/invite/revoke': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		const b = await readJson(req);
		return json(res, 200, { revoked: Number(open().prepare("DELETE FROM invites WHERE id = ? AND used_by = ''").run(String(b.id || '')).changes) });
	}
	case 'POST /api/v1/people/role': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		const b = await readJson(req);
		const role = b.role === 'editor' ? 'editor' : 'team';
		return json(res, 200, { changed: Number(open().prepare('UPDATE members SET role = ? WHERE uid = ?').run(role, String(b.uid || '')).changes) });
	}
	case 'POST /api/v1/people/remove': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		const b = await readJson(req);
		const uid = String(b.uid || '');
		if (uid === config().owner) throw httpError(400, 'The owner cannot be removed');
		const n = Number(open().prepare('DELETE FROM members WHERE uid = ?').run(uid).changes);
		if (mode === 'local') pw.removeUser(uid);
		auth.endSessionsOf(uid); bumpAccess();
		return json(res, 200, { removed: n });
	}
	// ---- This install (owner) ----
	case 'GET /api/v1/install': {
		if (!v.owner || !session) return notFound();
		const c = config();
		return json(res, 200, { version: VERSION, install: INSTALL, vault: VAULT, address: c.baseUrl, listen: c.listen, history: gitv.enabled(), historySetting: c.history, configFile: configFile(), mode,
			hub: c.oidc.issuer, clientId: c.oidc.clientId, registered: !!secret('registration-token'), update: upd.status() });
	}
	case 'POST /api/v1/install/check': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		return json(res, 200, await upd.check({ force: true }));
	}
	case 'POST /api/v1/install/update': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		const r = await upd.apply();
		if (r.updated) setTimeout(() => process.exit(75), 500);
		return json(res, 200, r);
	}
	case 'POST /api/v1/import': {
		if (!token) throw httpError(401, 'Import needs a token');
		if (!rateLimit('imp:' + token.id, 30, 10)) throw httpError(429, 'Too many imports; wait a minute');
		return json(res, 200, await importItems(await readJson(req, 25 * 1024 * 1024), v));
	}
	default: return notFound();
	}
}

function notAllowedPage(res, c, name) {
	const hub = authMode() === 'oidc' && c.oidc.issuer ? ` to ${esc(c.oidc.issuer.replace(/^https:\/\//, ''))}` : '';
	return page(res, 403, 'Not available to your account', `<h1>This ${esc(c.siteName)} isn't open to your account</h1><p>You're signed in${hub} as <strong>${esc(name || 'this account')}</strong>, but the owner of this install hasn't invited you. Ask them for an invite link.</p>`);
}

/**
 * DNS rebinding guard: a web page elsewhere must not reach this install through a host name it controls.
 * Allowed: the address in baseUrl, localhost, IP addresses, and config allowedHosts.
 */
function hostAllowed(req) {
	if (authMode() === 'hosted') return true;
	const h = String(req.headers.host || '').toLowerCase();
	const name = h.replace(/:\d+$/, '');
	const c = config();
	let base = ''; try { base = new URL(c.baseUrl).hostname.toLowerCase(); } catch { /* none */ }
	if (!h || name === base || name === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || /^\[[0-9a-f:.]+\]$/.test(name)) return true;
	return (c.allowedHosts || []).some((x) => String(x).toLowerCase() === name || String(x).toLowerCase() === h);
}

// ---- Local accounts (auth.mode 'local'): sign-in form, invite sign-up ----
const PRE = 'notes-pre';
function preToken(req, res) {
	let t = cookies(req)[PRE];
	if (!t || !/^[A-Za-z0-9_-]{20,64}$/.test(t)) { t = rand(18); res.setHeader('Set-Cookie', cookie(PRE, t, { maxAge: 3600, secure: config().baseUrl.startsWith('https://') })); }
	return t;
}
function preOk(req, form) {
	const o = req.headers.origin;
	if (o && o !== config().baseUrl) return false;
	const t = cookies(req)[PRE] || '', f = String(form.get('pre') || '');
	return t.length >= 20 && t === f;
}
function loginForm(req, res, { next = '/', error = '', user = '' } = {}) {
	const t = preToken(req, res);
	return page(res, error ? 400 : 200, 'Sign in', `<h1>Sign in</h1>${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
	<form method="post" action="/auth/login" class="setup-form"><input type="hidden" name="pre" value="${esc(t)}"><input type="hidden" name="next" value="${esc(auth.safeNext(next))}">
	<label for="u">User name</label><input id="u" name="username" value="${esc(user)}" autocomplete="username" required autofocus spellcheck="false" autocapitalize="none">
	<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
	<p><button class="btn primary" type="submit">Sign in</button></p></form><p class="help">Forgot it? Ask the owner of this install to invite you again.</p>`);
}
function inviteForm(req, res, code, inv, { error = '', user = '' } = {}) {
	const t = preToken(req, res);
	const c = config();
	return page(res, error ? 400 : 200, 'You are invited', `<h1>You're invited to ${esc(c.siteName)}</h1><p>${inv.role === 'editor' ? 'You will be able to read and edit the notes here.' : 'You will be able to read the notes that are shared with the team.'} Pick a user name and a password for this install.</p>
	${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
	<form method="post" action="/invite/${esc(code)}" class="setup-form"><input type="hidden" name="pre" value="${esc(t)}">
	<label for="u">User name</label><input id="u" name="username" value="${esc(user)}" autocomplete="username" required spellcheck="false" autocapitalize="none" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{1,31}">
	<label for="p">Password (at least 10 characters)</label><input id="p" name="password" type="password" autocomplete="new-password" minlength="10" required>
	<label for="p2">The same password again</label><input id="p2" name="password2" type="password" autocomplete="new-password" minlength="10" required>
	<p><button class="btn primary" type="submit">Create my account</button></p></form><p class="help">The link works once and ends ${esc(new Date(inv.expires).toLocaleDateString('en-GB'))}.</p>`);
}
async function localAuth(req, res, url, ip) {
	const p = url.pathname;
	if (p === '/auth/login' && req.method === 'GET') return loginForm(req, res, { next: url.searchParams.get('next') || '/' });
	if (p === '/auth/login' && req.method === 'POST') {
		const f = new URLSearchParams(await readBody(req, 8192));
		const user = String(f.get('username') || '').trim(), next = f.get('next') || '/';
		if (!preOk(req, f)) return loginForm(req, res, { next, user, error: 'The form expired. Try again.' });
		if (!rateLimit('login:' + ip, 10, 5) || !rateLimit('login-u:' + user.toLowerCase(), 5, 5)) return loginForm(req, res, { next, user, error: 'Too many tries. Wait a minute.' });
		const u = await pw.verify(user, String(f.get('password') || ''));
		const v = u && A.personViewer(u.uid, [], u.username);
		if (!u || !v.allowed) { console.log('local sign-in refused'); return loginForm(req, res, { next, user, error: 'That user name and password do not match.' }); }
		const s = auth.createSession({ uid: u.uid, name: u.username });
		open().prepare('UPDATE members SET seen = ? WHERE uid = ?').run(Date.now(), u.uid);
		return redirect(res, auth.safeNext(next), 302, { 'Set-Cookie': [s.setCookie, cookie(PRE, '', { maxAge: 0, secure: config().baseUrl.startsWith('https://') })] });
	}
	return false;
}

async function handle(req, res) {
	const c = config();
	const url = new URL(req.url, c.baseUrl);
	const ip = clientIp(req);
	const p = url.pathname;

	if (p === '/healthz') return req.headers['cf-connecting-ip'] ? send(res, 404, 'Not found') : send(res, 200, 'ok');
	const mode = authMode();
	if (!hostAllowed(req)) { console.warn('refused a request for host', String(req.headers.host || '').slice(0, 80)); return send(res, 421, 'This address is not one this install answers to (see allowedHosts in config.json).', { 'Content-Type': 'text/plain' }); }
	if (mode === 'hosted' && p.startsWith('/internal/')) return internal(req, res);
	if (p.startsWith('/static/')) return serveStatic(req, res, p.slice(8));
	const moved = (c.redirects || {})[p];
	if (typeof moved === 'string' && /^(https:\/\/|\/)/.test(moved) && (req.method === 'GET' || req.method === 'HEAD')) {
		baseHeaders(res, { indexable: true });
		res.writeHead(301, { Location: moved, 'Cache-Control': 'public, max-age=3600', 'Content-Length': 0 });
		return res.end();
	}
	for (const [prefix, dir] of Object.entries(c.mounts || {})) {
		if (p === prefix || p.startsWith(prefix + '/')) return serveMount(req, res, prefix, dir, p.slice(prefix.length));
	}
	if (p === '/robots.txt') {
		baseHeaders(res);
		const allow = Object.keys(c.mounts || {}).map((m) => `Allow: ${m}/\n`).join('');
		return send(res, 200, `User-agent: *\n${allow}Disallow: /\n`, { 'Content-Type': 'text/plain' });
	}
	if (p === '/favicon.ico') return redirect(res, '/static/icon.svg', 301);

	if (!rateLimit('ip:' + ip, 600, 300)) { baseHeaders(res); return json(res, 429, { error: 'Too many requests' }); }

	// ---- First run: everything goes to setup until an owner has signed in ----
	if (setupNeeded() && !p.startsWith('/auth/')) {
		baseHeaders(res);
		if (!rateLimit('setup:' + ip, 30, 20)) return page(res, 429, 'Slow down', '<h1>Too many tries</h1><p>Wait a minute.</p>');
		if (p === '/setup' || p.startsWith('/setup/')) { if (await setup.handle(req, res, url, { send, redirect, build: BUILD, onDone: startVault })) return; }
		return redirect(res, '/setup');
	}
	if (p === '/setup' || p.startsWith('/setup/')) return redirect(res, '/');

	// ---- Sign-in ----
	if (p.startsWith('/auth/') && mode !== 'oidc') {
		baseHeaders(res);
		if (mode === 'hosted') return send(res, 404, 'Not found');
		if (p === '/auth/logout' && req.method === 'POST') {
			const s = mode === 'local' ? auth.sessionFrom(req) : null;
			if (s) { checkCsrf(req, s); auth.endSession(s.id); }
			return json(res, 200, { to: mode === 'local' ? '/signed-out' : '/' }, mode === 'local' ? { 'Set-Cookie': auth.clearSessionCookie() } : {});
		}
		if (mode === 'none') return redirect(res, '/');
		if (!rateLimit('auth:' + ip, 30, 15)) return page(res, 429, 'Slow down', '<h1>Too many sign-in attempts</h1><p>Wait a minute and try again.</p>');
		if (await localAuth(req, res, url, ip) !== false) return;
		return send(res, 404, 'Not found');
	}
	if (p.startsWith('/auth/')) {
		baseHeaders(res);
		if (!rateLimit('auth:' + ip, 20, 10)) return page(res, 429, 'Slow down', '<h1>Too many sign-in attempts</h1><p>Wait a minute and try again.</p>');
		const hubName = esc(c.oidc.issuer.replace(/^https:\/\//, ''));
		if (p === '/auth/login' && req.method === 'GET') {
			const purpose = url.searchParams.get('purpose') === 'setup' && setupNeeded() && setup.hasSetupCookie(req) ? 'setup' : '';
			if (setupNeeded() && !purpose) return redirect(res, '/setup');
			const invite = String(url.searchParams.get('invite') || '');
			try {
				const { url: to, setCookie } = await auth.startLogin(url.searchParams.get('next'), { invite: auth.inviteFor(invite) ? invite : '', purpose });
				return redirect(res, to, 302, { 'Set-Cookie': setCookie });
			} catch (e) {
				console.error('sign-in start failed:', e.message);
				return page(res, 503, 'Sign-in unavailable', `<h1>Can't reach ${hubName} right now</h1><p>${e.userError ? esc(e.message) : 'The sign-in service did not answer.'} Try again in a moment.</p><p><a class="btn" href="${esc(url.pathname + url.search)}">Try again</a></p>`);
			}
		}
		if (p === '/auth/callback' && req.method === 'GET') {
			let r;
			try { r = await auth.finishLogin(req, url.searchParams); } catch (e) {
				const again = `<p><a class="btn" href="/auth/login${setupNeeded() ? '?purpose=setup' : ''}">Try again</a></p>`;
				if (e.userError) return page(res, 400, 'Sign-in cancelled', `<h1>Sign-in didn't finish</h1><p>${esc(e.code === 'access_denied' ? 'The app was not allowed. You can try again and choose Allow.' : e.message)}</p>${again}`);
				console.error('sign-in failed:', e.message);
				return page(res, 400, 'Sign-in failed', `<h1>Sign-in failed</h1><p>${esc(e.message)}</p>${again}`);
			}
			const cl = r.claims;
			const name = cl.name || cl.preferred_username || '';
			if (r.purpose === 'setup' && setupNeeded()) {
				writeConfigOwner(r.uid);
				setup.finishSetup();
				await startVault();
				console.log('setup finished; owner signed in');
			}
			let invited = null;
			if (r.invite) invited = auth.useInvite(r.invite, r.uid, name);
			const v = A.personViewer(r.uid, Array.isArray(cl.roles) ? cl.roles : [], name);
			if (!v.allowed) {
				console.log('sign-in refused (not invited):', r.uid);
				return notAllowedPage(res, c, cl.preferred_username || name);
			}
			if (invited) bumpAccess();
			open().prepare('UPDATE members SET seen = ?, name = ? WHERE uid = ?').run(Date.now(), String(name).slice(0, 80), r.uid);
			const s = auth.createSession({ uid: r.uid, name, email: cl.email || '', roles: v.roles, hubSid: cl.sid || '' });
			const cookiesOut = [r.clearCookie, s.setCookie];
			if (c.themeCookieDomain && cl.prefs && typeof cl.prefs.theme === 'string') {
				const t = cl.prefs.theme === 'amoled' ? 'dark' : cl.prefs.theme;
				cookiesOut.push(`dnaie_theme=${encodeURIComponent(t)}; Domain=${c.themeCookieDomain}; Path=/; Max-Age=${t ? 31536000 : 0}; Secure; SameSite=Lax`);
			}
			res.setHeader('Set-Cookie', cookiesOut);
			console.log('signed in:', r.uid);
			return redirect(res, r.purpose === 'setup' ? '/?welcome=1' : r.next);
		}
		if (p === '/auth/logout' && req.method === 'POST') {
			const s = auth.sessionFrom(req);
			if (s) { checkCsrf(req, s); auth.endSession(s.id); }
			// Self-hosted installs only end their own session; a hand-registered app also signs out of the hub.
			const o = c.oidc;
			const to = auth.isPublicClient() ? '/signed-out' : `${o.issuer}/oauth/logout?client_id=${encodeURIComponent(o.clientId)}&post_logout_redirect_uri=${encodeURIComponent(c.baseUrl + '/signed-out')}`;
			return json(res, 200, { to }, { 'Set-Cookie': auth.clearSessionCookie() });
		}
		if (p === '/auth/backchannel' && req.method === 'POST') {
			try {
				const body = new URLSearchParams(await readBody(req, 64 * 1024));
				const n = await auth.backchannel(body.get('logout_token') || '');
				console.log('back-channel logout: ended', n, 'session(s)');
				return send(res, 200, '', { 'Cache-Control': 'no-store' });
			} catch (e) { console.warn('back-channel refused:', e.message); return json(res, 400, { error: 'invalid_request' }); }
		}
		return send(res, 404, 'Not found');
	}
	if (p === '/signed-out') return page(res, 200, 'Signed out', `<h1>You're signed out</h1><p><a class="btn" href="/auth/login">Sign in again</a></p>`);
	if (p.startsWith('/invite/') && mode !== 'hosted' && mode !== 'none') {
		const code = p.slice(8);
		const inv = auth.inviteFor(code);
		if (!rateLimit('invite:' + ip, 20, 10)) return page(res, 429, 'Slow down', '<h1>Too many tries</h1><p>Wait a minute.</p>');
		if (!inv) return page(res, 404, 'Invite not found', '<h1>This invite link has expired or was already used</h1><p>Ask the person who sent it for a new one.</p>');
		if (mode === 'local') {
			if (req.method !== 'POST') return inviteForm(req, res, code, inv);
			const f = new URLSearchParams(await readBody(req, 8192));
			const user = String(f.get('username') || '').trim();
			if (!preOk(req, f)) return inviteForm(req, res, code, inv, { user, error: 'The form expired. Try again.' });
			if (String(f.get('password')) !== String(f.get('password2'))) return inviteForm(req, res, code, inv, { user, error: 'The two passwords are not the same.' });
			let uid;
			try { uid = await pw.createUser(user, String(f.get('password') || '')); } catch (e) { return inviteForm(req, res, code, inv, { user, error: e.message }); }
			if (!auth.useInvite(code, uid, user)) { pw.removeUser(uid); return page(res, 404, 'Invite not found', '<h1>This invite link was just used</h1>'); }
			bumpAccess();
			const s = auth.createSession({ uid, name: user });
			return redirect(res, '/?welcome=1', 302, { 'Set-Cookie': s.setCookie });
		}
		return page(res, 200, 'You are invited', `<h1>You're invited to ${esc(c.siteName)}</h1><p>${inv.role === 'editor' ? 'You will be able to read and edit the notes here.' : 'You will be able to read the notes that are shared with the team.'}</p><p>Sign in with your Retesseo account (or make one) and approve <strong>${esc(c.siteName)}</strong> at <strong>${esc(c.baseUrl)}</strong>. It only gets your name, username and email, never your password.</p><p><a class="btn primary" href="/auth/login?invite=${encodeURIComponent(code)}">Sign in with Retesseo</a></p><p class="help">The link works once and ends ${esc(new Date(inv.expires).toLocaleDateString('en-GB'))}.</p>`);
	}

	// One-time token pickup (admin.mjs token create --pickup): no sign-in, the code is the credential.
	if (p === '/api/v1/pickup' && req.method === 'POST') {
		baseHeaders(res);
		if (!rateLimit('pickup:' + ip, 10, 5)) return json(res, 429, { error: 'Too many tries' });
		let b = {}; try { b = await readJson(req, 4096); } catch { /* bad body */ }
		const t = auth.redeemPickup(b.code);
		if (!t) return json(res, 404, { error: 'Unknown, used or expired pickup code' });
		console.log('token picked up');
		return json(res, 200, { token: t });
	}

	const ctx = auth.viewerFor(req);
	if (p.startsWith('/file/')) return serveVaultImage(req, res, ctx.viewer, p.slice(6));
	if (p.startsWith('/api/')) {
		baseHeaders(res);
		const key = ctx.token ? 'tok:' + ctx.token.id : ctx.session ? 'ses:' + ctx.session.id : 'ip:' + ip;
		if (!rateLimit('api:' + key, ctx.token ? 600 : 300, 120)) return json(res, 429, { error: 'Too many requests' });
		return api(req, res, url, ctx);
	}
	if (p === '/llms.txt') {
		baseHeaders(res);
		if (ctx.badToken || !ctx.viewer.allowed) return json(res, 401, { error: 'Sign in or send a token' });
		return send(res, 200, llmsTxt(ctx.viewer), { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
	}
	if (req.method === 'GET' && APP_ROUTES.test(p)) {
		if (ctx.viewer.allowed && (ctx.viewer.kind === 'person' || ctx.viewer.kind === 'local')) return shell(req, res, ctx.viewer);
		if (ctx.session) return notAllowedPage(res, c, ctx.session.name);
		if (c.public.enabled && p.startsWith('/n/')) return shell(req, res, ctx.viewer);
		baseHeaders(res);
		return redirect(res, '/auth/login?next=' + encodeURIComponent(p + url.search));
	}
	baseHeaders(res);
	return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
}

function writeConfigOwner(uid) {
	writeConfig({ owner: uid });
}

const server = http.createServer(async (req, res) => {
	const t0 = Date.now();
	try { await handle(req, res); } catch (e) {
		const status = e.status || 500;
		if (status >= 500) console.error(req.method, new URL(req.url, 'http://x').pathname, e.stack || e.message);
		if (!res.headersSent) json(res, status, { error: status >= 500 ? 'Something went wrong' : e.message, ...(e.extra || {}) });
		else res.end();
	}
	if (process.env.NOTES_ACCESS_LOG) console.log(req.method, new URL(req.url, 'http://x').pathname, res.statusCode, Date.now() - t0 + 'ms');
});
server.headersTimeout = 20000;
server.requestTimeout = 60000;
server.keepAliveTimeout = 30000;

// ---- Hosted service: calls from the router (signed; only over the workspace's own socket) ----
async function internal(req, res) {
	const o = auth.routerSigned(req, 'internal');
	if (!o || typeof o.op !== 'string') return json(res, 403, { error: 'forbidden' });
	const c = config();
	switch (o.op) {
	case 'info': return json(res, 200, { owner: c.owner, quota: quota.limit(), used: quota.usage(true), entries: idx.all().size, personalRoots: ownZones(c.owner), history: gitv.enabled(), version: VERSION });
	case 'token': {
		if (!/^[A-Za-z0-9-]{8,60}$/.test(String(o.id || '')) || !/^[0-9a-f]{64}$/.test(String(o.hash || ''))) return json(res, 400, { error: 'bad token' });
		const list = (x) => (Array.isArray(x) ? x : []).map((s) => (s === '' ? '' : cleanPath(String(s)))).filter((s) => s !== null).slice(0, 20);
		const personal = list(o.personal).filter((r) => ownZones(c.owner).some((z) => r === z || r.startsWith(z + '/')));
		open().prepare('DELETE FROM tokens WHERE id = ?').run(o.id);
		const t = auth.createToken({ id: o.id, hash: o.hash, name: String(o.name || 'App').slice(0, 80), owner: c.owner, read: list(o.read), personal, write: list(o.write), days: Math.min(400, Number(o.days) || 0) });
		return json(res, 200, { id: t.id, scopes: t.scopes });
	}
	case 'revoke': return json(res, 200, { revoked: auth.revokeToken(String(o.id || '')) });
	case 'tokens': return json(res, 200, { tokens: auth.listTokens().map((t) => ({ id: t.id, name: t.name, revoked: t.revoked, last_used: t.last_used })) });
	default: return json(res, 400, { error: 'unknown op' });
	}
}

const { host, port } = config().listen;
const where = SOCKET || `${host}:${port}`;
server.on('error', (e) => { console.error(`cannot listen on ${where}: ${e.message}`); process.exit(e.code === 'EADDRINUSE' ? 3 : 1); });
if (SOCKET) { try { fs.unlinkSync(SOCKET); } catch { /* none */ } }
const listening = () => {
	if (SOCKET) { try { fs.chmodSync(SOCKET, 0o600); } catch { /* ignore */ } console.log(`workspace ${WORKSPACE} ready on ${SOCKET}, ${idx.all().size} entries`); return; }
	if (authMode() === 'none' && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
		console.warn(`\n  WARNING: dnaie_md has no sign-in (auth.mode "none") and listens on ${host}:${port}.\n  Anyone who can reach this port can read and change your notes. Use "Only this computer" in setup,\n  or switch to local accounts (auth.mode "local") before opening it to a network.\n`);
	}
	if (setupNeeded()) {
		console.log(`dnaie_md ${VERSION} is waiting to be set up.\n\n  Open this link to set it up: ${setup.setupUrl()}\n`);
	} else console.log(`dnaie_md ${VERSION} on http://${host}:${port} (${config().baseUrl}), vault ${VAULT}, ${idx.all().size} entries, sign-in: ${authMode()}`);
};
if (SOCKET) server.listen(SOCKET, listening); else server.listen(port, host, listening);

// ---- Keeping the index in step with the folder ----
let rescanTimer = null, outsideTimer = null;
function rescanSoon(ms = 1200) {
	clearTimeout(rescanTimer);
	rescanTimer = setTimeout(() => {
		try { const n = idx.update(); if (n) console.log('reindexed', n, 'entries'); if (n && config().commitExternal) commitOutsideSoon(); } catch (e) { console.warn('rescan failed:', e.message); }
	}, ms);
}
function commitOutsideSoon() {
	clearTimeout(outsideTimer);
	outsideTimer = setTimeout(() => gitv.commitOutside().catch((e) => console.warn('history:', e.message)), 3 * 60000);
}
// The vault side starts once the install is set up (at start, or the moment setup finishes).
let vaultStarted = false;
async function startVault() {
	if (vaultStarted) return;
	vaultStarted = true;
	ensureDirs();
	await gitv.ensureRepo();
	idx.update();
	if (config().watch) {
		try {
			fs.watch(VAULT, { recursive: true }, (ev, name) => {
				const n = String(name || '');
				if (n.startsWith('.git') || n.startsWith('.notes') || /(^|[\\/])\.git([\\/]|$)/.test(n) || /\.tmp-\d+$/.test(n)) return;
				rescanSoon();
			}).on('error', (e) => console.warn('watching the folder stopped:', e.message));
		} catch (e) { console.warn('cannot watch the folder (', e.message, '); rescanning every', config().scanSeconds, 's'); }
	}
	setInterval(() => rescanSoon(0), Math.max(15, Number(config().scanSeconds) || 60) * 1000).unref();
	// Other writers that commit to the vault (sync jobs) are picked up quickly.
	let lastHead = await gitv.head();
	setInterval(async () => { const h = await gitv.head(); if (h !== lastHead) { lastHead = h; rescanSoon(0); } }, 15000).unref();
	// If the address changed since this install registered, tell the hub (same app, same people).
	if (authMode() === 'oidc') auth.syncRegistration().then((d) => d && console.log('updated the sign-in address at', config().oidc.issuer)).catch((e) => console.warn('could not update the sign-in address:', e.message));
}
if (!setupNeeded()) await startVault();
setInterval(() => { try { open().prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now()); } catch { /* ignore */ } }, 3600000).unref();
if (authMode() !== 'hosted') {
	setTimeout(() => upd.check().catch(() => {}), 30000).unref();
	setInterval(() => upd.check().catch(() => {}), 6 * 3600000).unref();
}

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); process.exit(0); });
