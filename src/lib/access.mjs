// SPDX-License-Identifier: Apache-2.0
// Who may see what. Every listing, search, graph, backlink and API answer goes through level().
//   0 = nothing, 1 = only the section's name (Personal sections), 2 = title only, 3 = read, 4 = read + edit.
// Code by JustSimplyDnaie (https://dnaie.com).
import { config, personalZones } from './config.mjs';
import { open } from './db.mjs';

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
export function setPrefs(uid, p) {
	const clean = {
		sectionDefault: SECTION_MODES.includes(p.sectionDefault) ? p.sectionDefault : 'name',
		personalLinks: p.personalLinks === 'hidden' ? 'hidden' : 'stub',
		sections: {},
		theme: ['', 'light', 'dark'].includes(p.theme) ? p.theme : undefined,
		lineBreaks: ['strict', 'soft'].includes(p.lineBreaks) ? p.lineBreaks : undefined,
		newNoteTemplate: typeof p.newNoteTemplate === 'string' && p.newNoteTemplate.length <= 200 && !p.newNoteTemplate.split('/').some((x) => x === '..' || x.startsWith('.')) ? p.newNoteTemplate : undefined,
	};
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

/** Viewer for a signed-in account. The owner is always an editor; config lists and members add more. */
export function personViewer(uid, roles = [], name = '') {
	const c = config(), a = c.access, m = memberRole(uid);
	const owner = !!uid && uid === c.owner;
	const editor = owner || m === 'editor' || inList(a.editors, uid, roles);
	const team = editor || m === 'team' || inList(a.team, uid, roles);
	return { kind: 'person', uid, roles, name, owner, editor, team, allowed: editor || team };
}
export const anonViewer = () => ({ kind: 'anon', uid: '', editor: false, team: false, allowed: false });
export const localViewer = () => ({ kind: 'local', uid: config().owner, owner: true, editor: true, team: true, allowed: true });
export function tokenViewer(t) {
	const owner = personViewer(t.owner);
	return { kind: 'token', uid: t.owner, name: t.name, tokenId: t.id, scopes: t.scopes, editor: false, team: false, allowed: owner.editor };
}
/** May this token write (create, edit, append) at path p? Write prefixes never reach past the read scope. */
export function tokenCanWrite(v, p) {
	if (v.kind !== 'token' || !v.allowed || isReadOnlyArea(p)) return false;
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
	const z = zoneOf(e.path, e.is_dir);
	const canEdit = (lvl) => (lvl === READ && (e.kind === 'note' || e.kind === 'text') && !isReadOnlyArea(e.path) ? WRITE : lvl);
	if (v.kind === 'local') return canEdit(READ);
	if (z) {
		if (v.kind === 'person' && v.uid === z.owner && v.allowed) return canEdit(READ);
		// Token personal scopes are zone roots ("Personal") or folders inside one ("Personal/dnAI-e").
		if (v.kind === 'token') return v.allowed && v.uid === z.owner && prefixOk(v.scopes?.personal, e.path) ? (tokenCanWrite(v, e.path) && (e.kind === 'note' || e.kind === 'text') ? WRITE : READ) : NONE;
		const mode = sectionMode(z.owner, z.section);
		if (v.kind === 'anon' || !v.allowed) return mode === 'public' && config().public.enabled && v.kind === 'anon' ? READ : NONE;
		return { hidden: NONE, name: NAME, titles: TITLE, team: READ, public: READ }[mode] ?? NONE;
	}
	if (v.kind === 'token') return v.allowed && prefixOk(v.scopes?.read, e.path) ? (tokenCanWrite(v, e.path) && (e.kind === 'note' || e.kind === 'text') ? WRITE : READ) : NONE;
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
