// SPDX-License-Identifier: Apache-2.0
// Keeps the SQLite index in step with the vault (files + .manifest.json listings from the sync).
// Incremental: only files whose size/mtime changed are re-read. Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import { VAULT, config } from './config.mjs';
import { open, tx } from './db.mjs';
import { sha256 } from './util.mjs';
import { splitFrontMatter, fmTags, inlineTags, wikiTargets, mdLinkTargets, mdAttachTargets, firstHeading, fmLinkTargets, fmAliases, stripComments } from './markdown.mjs';
import { isMarkdown, isTextDoc, MAX_TEXT } from './rules.mjs';

// In-memory copy of the entries table: path -> entry (fm/tags/meta parsed).
const entries = new Map();
// Images in the vault (for ![[embeds]] and ![](relative.png)): lower-case file name -> [paths].
const attachments = new Map();
export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico)$/i;
export const MEDIA_EXT = /\.(mp3|m4a|ogg|oga|wav|flac|webm|mp4|m4v|mov|ogv|pdf)$/i;
const ATTACH_EXT = /\.(png|jpe?g|gif|webp|avif|svg|ico|mp3|m4a|ogg|oga|wav|flac|webm|mp4|m4v|mov|ogv|pdf)$/i;
let generation = 0;
let resolver = null;

export const gen = () => generation;
export const all = () => entries;
export const get = (p) => entries.get(p);

// Bump when what the indexer extracts changes, so every file is read again once (3: aliases, links in front-matter, comments; 4: attachment links; 5: titles keep underscores inside words).
const INDEX_FORMAT = '5';
function load() {
	if (entries.size) return;
	const db = open();
	const f = db.prepare("SELECT v FROM kv WHERE k = 'index-format'").get();
	if (f?.v !== INDEX_FORMAT) {
		db.exec('DELETE FROM entries; DELETE FROM fts; DELETE FROM links;');
		db.prepare("INSERT INTO kv (k, v) VALUES ('index-format', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(INDEX_FORMAT);
	}
	for (const r of open().prepare('SELECT * FROM entries').all()) entries.set(r.path, parseRow(r));
}
function parseRow(r) {
	return { ...r, is_dir: !!r.is_dir, fm: JSON.parse(r.fm || '{}'), tags: JSON.parse(r.tags || '[]'), meta: JSON.parse(r.meta || '{}') };
}

function walk(dir, rel, out, manifests, ignore, images) {
	let list;
	try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
	for (const d of list) {
		const name = d.name;
		if (name === '.git' || (rel === '' && name === '.notes') || ignore.has(name)) continue;
		const r = rel ? rel + '/' + name : name;
		const abs = path.join(dir, name);
		if (d.isSymbolicLink()) continue;
		if (d.isDirectory()) { walk(abs, r, out, manifests, ignore, images); continue; }
		if (!d.isFile()) continue;
		if (name === '.manifest.json') { manifests.push(r); continue; }
		if (ATTACH_EXT.test(name)) { images.push(r); continue; }
		if (!isTextDoc(name) && !/\.(base|canvas)$/i.test(name)) continue;
		out.push(r);
	}
}

function titleFor(rel, fm, body) {
	const base = rel.split('/').pop();
	if (typeof fm.title === 'string' && fm.title.trim()) return fm.title.trim().slice(0, 200);
	const h = isMarkdown(base) ? firstHeading(body) : '';
	if (h && !/^(claude\.md|readme)$/i.test(base.replace(/\.md$/i, ''))) return h.slice(0, 200);
	return base.replace(/\.(md|markdown|mdx)$/i, '');
}

/** Scan the vault and bring the index up to date. Returns the number of changed entries. */
export function update() {
	load();
	const db = open();
	const files = []; const manifests = []; const images = [];
	walk(VAULT, '', files, manifests, new Set(config().ignore || []), images);
	attachments.clear();
	for (const r of images) { const k = r.split('/').pop().toLowerCase(); if (!attachments.has(k)) attachments.set(k, []); attachments.get(k).push(r); }
	const seen = new Set();
	const changed = [];

	// The sync's manifests: where copies came from, listed-only files and locked placeholders.
	const origins = new Map(); const virtual = [];
	for (const mf of manifests) {
		let m;
		try { m = JSON.parse(fs.readFileSync(path.join(VAULT, mf), 'utf8')); } catch { continue; }
		const base = path.posix.dirname(mf);
		for (const it of m.items || []) {
			if (typeof it.p !== 'string' || it.p.split('/').includes('..')) continue;
			const rel = base + '/' + it.p;
			if (it.k === 'copy') { origins.set(rel, String(it.o || '')); continue; }
			virtual.push({ rel, it });
		}
	}

	for (const rel of files) {
		seen.add(rel);
		let st;
		try { st = fs.statSync(path.join(VAULT, rel)); } catch { continue; }
		const cur = entries.get(rel);
		const sm = Math.round(st.mtimeMs);
		// meta.sm = the file's own mtime (to spot changes); mtime = when the CONTENT last changed (what people see).
		if (cur && cur.size === st.size && (cur.meta?.sm ?? cur.mtime) === sm && ['note', 'text', 'base', 'canvas'].includes(cur.kind)) continue;
		if (st.size > MAX_TEXT) continue;
		const text = fs.readFileSync(path.join(VAULT, rel), 'utf8');
		const hash = sha256(text).slice(0, 16);
		// Only the timestamp moved (a sync rewrote the same bytes, a checkout, a restore, touch): keep the old change time.
		const shown = cur && cur.hash === hash && cur.mtime && ['note', 'text', 'base', 'canvas'].includes(cur.kind) ? Math.min(cur.mtime, sm) : sm;
		const md = isMarkdown(rel);
		// Obsidian Bases (.base, YAML) and JSON Canvas (.canvas): indexed as their own kinds. A canvas's file nodes count
		// as links (backlinks, graph); its text nodes are searchable.
		const special = /\.base$/i.test(rel) ? 'base' : /\.canvas$/i.test(rel) ? 'canvas' : '';
		if (special) {
			let body = text, links = [];
			if (special === 'canvas') {
				let j = null; try { j = JSON.parse(text); } catch { /* shown as an error */ }
				const nodes = Array.isArray(j?.nodes) ? j.nodes : [];
				body = nodes.map((n) => (n && n.type === 'text' ? String(n.text || '') : n && n.type === 'group' ? String(n.label || '') : '')).filter(Boolean).join('\n\n');
				links = [...new Set(nodes.filter((n) => n && n.type === 'file' && typeof n.file === 'string').map((n) => n.file))].map((raw) => ({ raw, kind: 'wiki' }));
				links.push(...wikiTargets(stripComments(body)).map((raw) => ({ raw, kind: 'wiki' })));
			}
			changed.push({ path: rel, kind: special, is_dir: false, title: rel.split('/').pop().replace(/\.(base|canvas)$/i, ''), size: st.size, mtime: shown,
				hash, fm: {}, tags: [], origin: '', meta: { sm }, body, links });
			continue;
		}
		const { fm, body } = md ? splitFrontMatter(text) : { fm: {}, body: text };
		const tags = md ? [...new Set([...fmTags(fm), ...inlineTags(body)])] : [];
		const meta = { sm };
		if (fm.source || fm.origin) meta.origin = String(fm.origin || fm.source);
		changed.push({
			path: rel, kind: md ? 'note' : 'text', is_dir: false, title: titleFor(rel, fm, body), size: st.size, mtime: shown,
			hash, fm, tags, origin: origins.get(rel) || (typeof fm.origin === 'string' ? fm.origin : ''), meta, body,
			links: md ? (() => { const b = stripComments(body); return [...wikiTargets(b).map((raw) => ({ raw, kind: 'wiki' })), ...mdLinkTargets(b).map((raw) => ({ raw, kind: 'md' })), ...fmLinkTargets(fm).map((raw) => ({ raw, kind: 'wiki' })), ...mdAttachTargets(b).map((raw) => ({ raw, kind: 'img' }))]; })() : [],
		});
	}

	for (const { rel, it } of virtual) {
		if (seen.has(rel)) continue;
		seen.add(rel);
		const kind = it.k === 'locked' ? 'locked' : 'file';
		const hash = `${it.s}:${it.m}:${it.n || 0}:${kind}`;
		const cur = entries.get(rel);
		if (cur && cur.hash === hash) continue;
		changed.push({
			path: rel, kind, is_dir: !!it.d, title: rel.split('/').pop(), size: it.s || 0, mtime: it.m || 0, hash,
			fm: {}, tags: [], origin: String(it.o || ''), meta: it.n ? { count: it.n } : {}, body: '', links: [],
		});
	}

	const removed = [...entries.keys()].filter((p) => !seen.has(p));
	if (!changed.length && !removed.length) { computeAttachRefs(); return 0; }

	tx(() => {
		const delE = db.prepare('DELETE FROM entries WHERE path = ?');
		const delF = db.prepare('DELETE FROM fts WHERE path = ?');
		const delL = db.prepare('DELETE FROM links WHERE src = ?');
		const insE = db.prepare(`INSERT INTO entries (path, kind, is_dir, title, size, mtime, hash, fm, tags, origin, meta) VALUES (?,?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT(path) DO UPDATE SET kind=excluded.kind, is_dir=excluded.is_dir, title=excluded.title, size=excluded.size, mtime=excluded.mtime,
			hash=excluded.hash, fm=excluded.fm, tags=excluded.tags, origin=excluded.origin, meta=excluded.meta`);
		const insF = db.prepare('INSERT INTO fts (path, title, body, tags) VALUES (?,?,?,?)');
		const insL = db.prepare('INSERT INTO links (src, dst, raw, kind) VALUES (?,?,?,?)');
		for (const p of removed) { delE.run(p); delF.run(p); delL.run(p); entries.delete(p); }
		for (const e of changed) {
			insE.run(e.path, e.kind, e.is_dir ? 1 : 0, e.title, e.size, e.mtime, e.hash, JSON.stringify(e.fm), JSON.stringify(e.tags), e.origin, JSON.stringify(e.meta));
			delF.run(e.path); delL.run(e.path);
			// Locked items: name and path only, never content.
			insF.run(e.path, e.title, e.kind === 'locked' || e.kind === 'file' ? '' : e.body.slice(0, 400000), e.tags.join(' ') + ' ' + e.path.replace(/[\/._-]+/g, ' '));
			for (const l of e.links) insL.run(e.path, null, l.raw, l.kind);
			const { body, links, ...rest } = e;
			entries.set(e.path, rest);
		}
	});
	resolveAll();
	computeAttachRefs();
	generation++;
	return changed.length + removed.length;
}

// ---- Link resolution ----
function buildResolver() {
	const byName = new Map();
	for (const e of entries.values()) {
		if (!['note', 'text', 'base', 'canvas'].includes(e.kind)) continue;
		const base = e.path.split('/').pop().toLowerCase();
		for (const k of new Set([base, base.replace(/\.(md|markdown|mdx)$/, '')])) {
			if (!byName.has(k)) byName.set(k, []);
			byName.get(k).push(e.path);
		}
		if (e.kind === 'base' || e.kind === 'canvas') continue; // found by file name (with extension) only
		const t = e.title.toLowerCase();
		if (!byName.has('title:' + t)) byName.set('title:' + t, []);
		byName.get('title:' + t).push(e.path);
		for (const a of fmAliases(e.fm)) {
			const k = 'alias:' + a.toLowerCase();
			if (!byName.has(k)) byName.set(k, []);
			byName.get(k).push(e.path);
		}
	}
	return byName;
}
function zoneKey(p) {
	const s = p.split('/');
	return s[0] === 'Sources' ? s.slice(0, 2).join('/') : s[0];
}

/** [[target]] from a note -> vault path, or null. keep (optional): a filter for the viewer; notes it rejects are treated as if they did not exist, so a link
 *  never resolves to a hidden note when a visible one of the same name exists (and nothing shows that one exists). */
export function resolveWiki(target, from, keep = null) {
	if (!resolver) resolver = buildResolver();
	let t = String(target).replace(/\\/g, '/').replace(/^\/+/, '').trim();
	if (!t) return null;
	const ok = (p) => !keep || keep(p);
	if (entries.has(t) && ok(t)) return t;
	if (entries.has(t + '.md') && ok(t + '.md')) return t + '.md';
	const lower = t.toLowerCase();
	const last = lower.split('/').pop();
	const pick = (list) => (keep ? (list || []).filter(keep) : list || []);
	let cands = pick(resolver.get(last));
	if (!cands.length) cands = pick(resolver.get(last.replace(/\.(md|markdown|mdx)$/, '')));
	if (lower.includes('/')) {
		const tail = lower.replace(/\.(md|markdown|mdx)$/, '');
		cands = cands.filter((c) => { const lc = c.toLowerCase().replace(/\.(md|markdown|mdx)$/, ''); return lc === tail || lc.endsWith('/' + tail); });
	}
	if (!cands.length) cands = pick(resolver.get('alias:' + lower));
	if (!cands.length) cands = pick(resolver.get('title:' + lower));
	if (!cands.length) return null;
	if (cands.length === 1) return cands[0];
	const fz = from ? zoneKey(from) : '';
	const fd = from ? path.posix.dirname(from) : '';
	return [...cands].sort((a, b) => {
		const za = zoneKey(a) === fz ? 0 : 1, zb = zoneKey(b) === fz ? 0 : 1;
		if (za !== zb) return za - zb;
		const da = path.posix.dirname(a) === fd ? 0 : 1, dbb = path.posix.dirname(b) === fd ? 0 : 1;
		if (da !== dbb) return da - dbb;
		return a.length - b.length;
	})[0];
}

/** [text](relative/path.md) from a note -> vault path, or null. */
export function resolveRel(href, from) {
	let h = href.split('#')[0];
	try { h = decodeURIComponent(h); } catch { /* keep */ }
	if (!h) return null;
	const p = path.posix.normalize(path.posix.join(path.posix.dirname(from || ''), h));
	if (p.startsWith('..') || p.startsWith('/')) return null;
	return entries.has(p) ? p : null;
}

function resolveAll() {
	resolver = buildResolver();
	const db = open();
	const rows = db.prepare('SELECT rowid, src, raw, kind FROM links').all();
	const upd = db.prepare('UPDATE links SET dst = ? WHERE rowid = ?');
	tx(() => { for (const r of rows) upd.run(r.kind === 'md' ? resolveRel(r.raw, r.src) : r.kind === 'img' ? null : resolveWiki(r.raw, r.src), r.rowid); });
}

// Which notes refer to each attachment (![[x.png]], [[x.pdf]], ![](rel/x.png)): attachment path -> Set of note paths.
// Rebuilt on every scan, so a picture uploaded after the note that names it is covered at once.
const attachRefs = new Map();
const NO_REFS = new Set();
function computeAttachRefs() {
	attachRefs.clear();
	for (const r of open().prepare('SELECT src, raw, kind FROM links WHERE dst IS NULL').iterate()) {
		const p = r.kind === 'img' ? resolveImage(r.raw, r.src, false, ATTACH_EXT) : r.kind === 'wiki' ? resolveImage(r.raw, r.src, true, ATTACH_EXT) : null;
		if (!p) continue;
		if (!attachRefs.has(p)) attachRefs.set(p, new Set());
		attachRefs.get(p).add(r.src);
	}
}
export const attachmentRefs = (p) => attachRefs.get(p) || NO_REFS;

export function backlinkRows(p) {
	return open().prepare('SELECT DISTINCT src FROM links WHERE dst = ? AND src != ?').all(p, p).map((r) => r.src);
}
export function outlinkRows(p) {
	return open().prepare('SELECT DISTINCT dst FROM links WHERE src = ? AND dst IS NOT NULL').all(p).map((r) => r.dst);
}
export function outlinkDetail(p) {
	return open().prepare('SELECT raw, dst, kind FROM links WHERE src = ?').all(p);
}
export function allLinks() {
	return open().prepare('SELECT DISTINCT src, dst FROM links WHERE dst IS NOT NULL AND src != dst').all();
}
export function bump() { generation++; }

/** An image a note refers to: ![[name.png]] (by name, nearest first) or ![](relative/path.png). */
export function resolveImage(target, from, embed, re = IMAGE_EXT, keep = null) {
	let t = String(target).split('|')[0].split('#')[0].trim();
	try { t = decodeURIComponent(t); } catch { /* keep */ }
	if (!t || !re.test(t) || /^[a-z][a-z0-9+.-]*:/i.test(t)) return null;
	if (!embed || t.includes('/')) {
		const p = embed ? path.posix.normalize(t.replace(/^\/+/, '')) : path.posix.normalize(path.posix.join(path.posix.dirname(from || ''), t));
		if (p.startsWith('..') || p.startsWith('/')) return null;
		const list = attachments.get(p.split('/').pop().toLowerCase()) || [];
		if (list.includes(p) && (!keep || keep(p))) return p;
		if (!embed) return null;
	}
	const list = (attachments.get(t.split('/').pop().toLowerCase()) || []).filter((x) => !keep || keep(x));
	if (!list.length) return null;
	const fd = path.posix.dirname(from || '');
	return [...list].sort((a, b) => (path.posix.dirname(a) === fd ? 0 : 1) - (path.posix.dirname(b) === fd ? 0 : 1) || a.length - b.length)[0];
}
/** Audio, video or PDF a note embeds with ![[name.ext]]. */
export const resolveMedia = (target, from, keep = null) => resolveImage(target, from, true, MEDIA_EXT, keep);
export const attachmentPaths = () => [...attachments.values()].flat();
export const isAttachment = (p) => (attachments.get(String(p).split('/').pop().toLowerCase()) || []).includes(p);
