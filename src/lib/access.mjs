// SPDX-License-Identifier: Apache-2.0
// Who may see what. Every listing, search, graph, backlink and API answer goes through level().
//   0 = nothing, 1 = only the section's name (Personal sections), 2 = title only, 3 = read, 4 = read + edit.
// Code by JustSimplyDnaie (https://dnaie.com).
import { config, personalZones } from './config.mjs';
import { open } from './db.mjs';

/** Kinds that are edited as text (notes, plain text, Obsidian .base YAML and .canvas JSON). */
export const EDITABLE = new Set(['note', 'text', 'base', 'canvas']);
export const NONE = 0, NAME = 1, TITLE = 2, READ = 3, WRITE = 4;

// Per-section choices an owner can make for their Personal zone.
export const SECTION_MODES = ['hidden', 'name', 'titles', 'team', 'public'];
const DEFAULT_PREFS = { sectionDefault: 'name', sections: {}, personalLinks: 'stub' };

const prefCache = new Map();
export function getPrefs(uid) {
	if (prefCache.has(uid)) return prefCache.get(uid);
	const r = open().prepare('SELECT json FROM prefs WHERE uid = ?').get(uid);
	let p = { ...DEFAULT_PREFS, sections: {} };
	try { if (r) { const j = JSON.parse(r.json); p = { ...p, ...j, sections: { ...(j.sections || {}) } }; } } catch { /* defaults */ }
	if (!SECTION_MODES.includes(p.sectionDefault)) p.sectionDefault = 'name';
	if (!['stub', 'hidden'].includes(p.personalLinks)) p.personalLinks = 'stub';
	prefCache.set(uid, p);
	return p;
}
const str = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');
const okPath = (x) => typeof x === 'string' && x.length > 0 && x.length <= 400 && !x.split('/').some((s) => s === '..' || s === '.' || s === '') && !x.startsWith('/');
export function cleanBookmark(b) {
	if (!b || typeof b !== 'object') return null;
	const base = { group: str(b.group, 80), title: str(b.title, 120) };
	if (b.type === 'search') { const q = str(b.q, 300); return q ? { type: 'search', q, ...base } : null; }
	if (!okPath(b.path)) return null;
	if (b.type === 'folder') return { type: 'folder', path: b.path, ...base };
	if (b.type === 'note' || b.type === 'heading') return { type: b.sub ? 'heading' : 'note', path: b.path, sub: str(b.sub, 200), ...base };
	return null;
}
function cleanGraph(g) {
	const groups = (Array.isArray(g.groups) ? g.groups : []).slice(0, 20).map((x) => ({ q: str(x?.q, 200), color: /^#[0-9a-fA-F]{6}$/.test(x?.color || '') ? x.color : '#18A898' })).filter((x) => x.q);
	return { search: str(g.search, 200), orphans: g.orphans === true, ...(g.chats === true ? { chats: true } : {}), groups, depth: [1, 2, 3].includes(g.depth) ? g.depth : 1, labels: g.labels === false ? false : true };
}
export function setPrefs(uid, p) {
	const clean = {
		sectionDefault: SECTION_MODES.includes(p.sectionDefault) ? p.sectionDefault : 'name',
		personalLinks: p.personalLinks === 'hidden' ? 'hidden' : 'stub',
		sections: {},
		theme: ['', 'light', 'dark'].includes(p.theme) ? p.theme : undefined,
		lineBreaks: ['strict', 'soft'].includes(p.lineBreaks) ? p.lineBreaks : undefined,
		obsidianTypes: p.obsidianTypes === true ? true : undefined,
		editor: ['live', 'plain'].includes(p.editor) ? p.editor : undefined,
		gettingStarted: p.gettingStarted === 'hidden' ? 'hidden' : undefined,
		newNoteTemplate: typeof p.newNoteTemplate === 'string' && p.newNoteTemplate.length <= 200 && !p.newNoteTemplate.split('/').some((x) => x === '..' || x.startsWith('.')) ? p.newNoteTemplate : undefined,
	};
	// 2026.12.20: bookmarks and graph settings (per person; checked against access when shown, never trusted).
	if (Array.isArray(p.bookmarks)) clean.bookmarks = p.bookmarks.map(cleanBookmark).filter(Boolean).slice(0, 500);
	if (p.graph && typeof p.graph === 'object') clean.graph = cleanGraph(p.graph);
	// 2026.12.21: AI preferences (per person): how they like AI agents to work and respond. A guide for agents, shown to
	// MCP clients when they connect. Plain markdown, at most 8000 characters; who/when last changed it is kept beside it.
	if (typeof p.aiPrefs === 'string' && p.aiPrefs.trim()) clean.aiPrefs = p.aiPrefs.replace(/\r\n?/g, '\n').slice(0, 8000);
	if (clean.aiPrefs && p.aiPrefsMeta && typeof p.aiPrefsMeta === 'object') clean.aiPrefsMeta = { at: Number(p.aiPrefsMeta.at) || 0, by: str(p.aiPrefsMeta.by, 120) };
	for (const [k, v] of Object.entries(p.sections || {})) {
		if (typeof k === 'string' && k.length <= 120 && SECTION_MODES.includes(v)) clean.sections[k] = v;
	}
	open().prepare('INSERT INTO prefs (uid, json, updated) VALUES (?,?,?) ON CONFLICT(uid) DO UPDATE SET json = excluded.json, updated = excluded.updated')
		.run(uid, JSON.stringify(clean), Date.now());
	prefCache.delete(uid);
	return getPrefs(uid);
}

function inList(list, uid, roles) {
	return !!list && ((list.uids || []).includes(uid) || (roles || []).some((r) => (list.roles || []).includes(r)));
}

/** People added in the app (Settings → People): uid -> role ('editor' | 'team'). */
export function memberRole(uid) {
	if (!uid) return '';
	const r = open().prepare('SELECT role FROM members WHERE uid = ?').get(uid);
	return r ? r.role : '';
}

// ---- Folder rules (shared workspaces) ----
// A member (or token) can carry rules: { rules: { "<folder>": "write" | "read" | "hidden" }, def: <mode for everything else> }.
// The longest matching folder wins. "hidden" means the folder does not exist for them: every listing, search, link,
// embed, attachment and history answer goes through level(), which returns NONE there. Rules only ever narrow access.
export const RULE_MODES = ['write', 'read', 'hidden'];
const CAP = { write: WRITE, read: READ, hidden: NONE };
export function cleanRules(o) {
	const out = { rules: {}, def: RULE_MODES.includes(o?.def) ? o.def : 'write' };
	for (const [k, v] of Object.entries(o?.rules || {})) {
		const key = String(k).replace(/^\/+|\/+$/g, '');
		if (key && key.length <= 200 && !key.split('/').some((x) => x === '..' || x === '.' || x === '') && RULE_MODES.includes(v)) out.rules[key] = v;
	}
	return out;
}
/** Mode of one rule set for path p. */
export function ruleMode(r, p) {
	let best = '', mode = r.def || 'write';
	for (const [k, v] of Object.entries(r.rules || {})) if ((p === k || p.startsWith(k + '/')) && k.length > best.length) { best = k; mode = v; }
	return mode;
}
/** Highest level the viewer's folder rules allow at p (WRITE when there are none). */
export function folderCap(v, p) {
	let cap = WRITE;
	for (const r of v.ruleSets || []) cap = Math.min(cap, CAP[ruleMode(r, p)] ?? NONE);
	return cap;
}
export const restricted = (v) => !!(v.ruleSets && v.ruleSets.length);
/** Folder prefixes that are read-only for this viewer (for the UI; hidden ones are never listed). */
export function readOnlyRuleFolders(v) {
	const out = new Set();
	for (const r of v.ruleSets || []) for (const [k, m] of Object.entries(r.rules || {})) if (m === 'read') out.add(k);
	return [...out];
}
/** Text that must not appear in what this viewer is shown (history messages): hidden folder names, or everything when the default is hidden. */
export function hiddenWords(v) {
	const out = new Set(); let all = false;
	for (const r of v.ruleSets || []) { if (r.def === 'hidden') all = true; for (const [k, m] of Object.entries(r.rules || {})) if (m === 'hidden') out.add(k); }
	return { all, words: [...out] };
}
/** The owner's private folders as a rule set (null when there are none). */
export function privateFolders() {
	return (Array.isArray(config().privateFolders) ? config().privateFolders : []).map((f) => String(f).replace(/^\/+|\/+$/g, '')).filter((f) => f && !f.split('/').some((x) => x === '..' || x === '.' || x === '')).slice(0, 50);
}
function privateRules() {
	const f = privateFolders();
	return f.length ? { rules: Object.fromEntries(f.map((x) => [x, 'hidden'])), def: 'write' } : null;
}
/** People added to this workspace with their folder rules: uid -> { name, role, rules, def }. */
export function memberRow(uid) {
	if (!uid) return null;
	return open().prepare('SELECT uid, name, role, rules FROM members WHERE uid = ?').get(uid) || null;
}
function memberRules(row) {
	if (!row || !row.rules) return null;
	try { return cleanRules(JSON.parse(row.rules)); } catch { return { rules: {}, def: 'hidden' }; }
}
/** Members who have folder rules (shared workspaces), as viewers. */
export function restrictedMembers() {
	return open().prepare("SELECT uid FROM members WHERE rules != ''").all().map((r) => personViewer(r.uid));
}

/** Viewer for a signed-in account. The owner is always an editor; config lists and members add more. */
export function personViewer(uid, roles = [], name = '') {
	const c = config(), a = c.access, row = memberRow(uid), m = row ? row.role : '';
	const owner = !!uid && uid === c.owner;
	const editor = owner || m === 'editor' || inList(a.editors, uid, roles);
	const team = editor || m === 'team' || inList(a.team, uid, roles);
	const r = owner ? null : memberRules(row);
	const ruleSets = r ? [r] : [];
	// 2026.12.22: the owner's private folders ("Only me") are hidden from everyone else, whatever their own rules say.
	const pf = owner ? null : privateRules();
	if (pf && (editor || team)) ruleSets.push(pf);
	return { kind: 'person', uid, roles, name, owner, editor, team, allowed: editor || team, ruleSets };
}
export const anonViewer = () => ({ kind: 'anon', uid: '', editor: false, team: false, allowed: false });
export const localViewer = () => ({ kind: 'local', uid: config().owner, owner: true, editor: true, team: true, allowed: true });
export function tokenViewer(t) {
	const owner = personViewer(t.owner);
	// A token never has more than the person it belongs to: their folder rules, plus the token's own (optional).
	const ruleSets = [...owner.ruleSets];
	if (t.scopes?.rules && typeof t.scopes.rules === 'object') ruleSets.push(cleanRules(t.scopes.rules));
	return { kind: 'token', uid: t.owner, name: t.name, tokenId: t.id, scopes: t.scopes, editor: false, team: false, allowed: owner.editor, ruleSets };
}
/** May this token write (create, edit, append) at path p? Write prefixes never reach past the read scope. */
export function tokenCanWrite(v, p) {
	if (v.kind !== 'token' || !v.allowed || isReadOnlyArea(p) || folderCap(v, p) < WRITE) return false;
	const z = zoneOf(p);
	if (!prefixOk(v.scopes?.write, p)) return false;
	return z ? v.uid === z.owner && prefixOk(v.scopes?.personal, p) : prefixOk(v.scopes?.read, p);
}

/** Personal zone of a path: { root, owner, section } or null. Files straight in the root have section ''. */
export function zoneOf(p, isDir = false) {
	const zones = personalZones();
	for (const [root, owner] of Object.entries(zones)) {
		if (p === root) return { root, owner, section: null };
		if (p.startsWith(root + '/')) {
			const rest = p.slice(root.length + 1).split('/');
			const section = rest.length > 1 || isDir ? rest[0] : '';
			return { root, owner, section };
		}
	}
	return null;
}

export function sectionMode(owner, section) {
	const pr = getPrefs(owner);
	return pr.sections[section ?? ''] || pr.sectionDefault;
}

function folderVisibility(p) {
	const f = config().folders || {};
	let best = '', vis = f[''] || 'private';
	for (const [k, v] of Object.entries(f)) {
		if (k && (p === k || p.startsWith(k + '/')) && k.length > best.length) { best = k; vis = v; }
	}
	return vis;
}
export function visibilityOf(e) {
	// Collected copies (read-only folders) follow the folder settings only, never their own front-matter.
	const v = isReadOnlyArea(e.path) ? '' : String(e.fm?.visibility || '').toLowerCase();
	return ['private', 'team', 'public'].includes(v) ? v : folderVisibility(e.path);
}

export const isReadOnlyArea = (p) => (config().readOnlyFolders || []).some((f) => f && (p === f || p.startsWith(f + '/')));

function prefixOk(list, p) {
	return (list || []).some((x) => x === '' || x === '*' || p === x || p.startsWith(x.replace(/\/$/, '') + '/'));
}

/** Access level of a viewer to an entry { path, kind, is_dir, fm }. */
export function level(e, v) {
	if (!e) return NONE;
	const cap = folderCap(v, e.path);
	return cap === NONE ? NONE : Math.min(cap, baseLevel(e, v));
}
function baseLevel(e, v) {
	const z = zoneOf(e.path, e.is_dir);
	const canEdit = (lvl) => (lvl === READ && EDITABLE.has(e.kind) && !isReadOnlyArea(e.path) ? WRITE : lvl);
	if (v.kind === 'local') return canEdit(READ);
	if (z) {
		if (v.kind === 'person' && v.uid === z.owner && v.allowed) return canEdit(READ);
		// Token personal scopes are zone roots ("Personal") or folders inside one ("Personal/dnAI-e").
		if (v.kind === 'token') return v.allowed && v.uid === z.owner && prefixOk(v.scopes?.personal, e.path) ? (tokenCanWrite(v, e.path) && EDITABLE.has(e.kind) ? WRITE : READ) : NONE;
		const mode = sectionMode(z.owner, z.section);
		if (v.kind === 'anon' || !v.allowed) return mode === 'public' && config().public.enabled && v.kind === 'anon' ? READ : NONE;
		return { hidden: NONE, name: NAME, titles: TITLE, team: READ, public: READ }[mode] ?? NONE;
	}
	if (v.kind === 'token') return v.allowed && prefixOk(v.scopes?.read, e.path) ? (tokenCanWrite(v, e.path) && EDITABLE.has(e.kind) ? WRITE : READ) : NONE;
	if (v.kind === 'person' && v.editor) return canEdit(READ);
	const vis = visibilityOf(e);
	if (v.kind === 'person' && v.team && (vis === 'team' || vis === 'public')) return READ;
	if (v.kind === 'anon' && config().public.enabled && vis === 'public') return READ;
	return NONE;
}

/** How a hidden personal note should look when a readable note links to it: 'stub' or 'hidden'. */
export function personalLinkMode(p) {
	const z = zoneOf(p);
	return z ? getPrefs(z.owner).personalLinks : 'hidden';
}
