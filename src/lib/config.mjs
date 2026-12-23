// SPDX-License-Identifier: Apache-2.0
// dnaie_md: paths and settings. Code by JustSimplyDnaie (https://dnaie.com).
// Settings live in <DATA>/config.json (merged over the defaults below); secrets in <DATA>/secrets (700).
// Nothing in here is specific to one install: a deployment's own choices go in its config.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '2026.12.45';
export const HOME = os.homedir();
// NOTES_ROOT is set by app/launcher.mjs (the downloadable layout keeps data next to the app).
export const ROOT = process.env.NOTES_ROOT || '';
export const DATA = path.resolve(process.env.NOTES_DATA || (ROOT ? path.join(ROOT, 'data') : path.join(HOME, '.dnaie-notes', 'data')));
export const SECRETS = path.join(DATA, 'secrets');
export const APP_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// How it was installed: 'docker', 'launcher' (download / installer) or 'managed' (deployed by its owner's own scripts).
export const INSTALL = process.env.NOTES_INSTALL || (ROOT ? 'launcher' : 'managed');

export const DEFAULTS = {
	siteName: 'dnaie_md',
	description: 'Notes for you, your AI and your team.',
	baseUrl: '',
	listen: { host: '127.0.0.1', port: 8137 },
	// Who can open it. 'none': no sign-in, one local user (the default; keep it on this computer).
	// 'local': accounts with passwords kept by this install (scrypt hashes), added by invite link.
	// 'oidc': sign in with an OpenID Connect provider (see oidc). 'hosted' is set by the hosted service only.
	// '' = 'oidc' for installs that were set up with a provider before 2026.12.8, otherwise 'none'.
	auth: { mode: '' },
	// Optional: OpenID Connect sign-in (auth.mode 'oidc'). The install registers itself (RFC 7591) at
	// setup, or a hand-registered confidential client keeps its secret in secrets/oidc-client-secret.
	oidc: { issuer: '', clientId: '', scope: 'openid profile email' },
	// Extra Host names this install answers to (besides the one in baseUrl and localhost).
	allowedHosts: [],
	// Image uploads from the editor (png, jpg, gif, webp, avif).
	uploads: { maxBytes: 10 * 1024 * 1024, folder: 'Attachments' },
	// Storage limit for the notes folder (bytes, history included; 0 = none). The hosted service sets it.
	quotaBytes: 0,
	// ChatGPT and Claude imports (Settings): they don't count towards quotaBytes. maxBytes = their own limit (0 = none);
	// reserveBytes = free disk space an import must leave.
	imports: { maxBytes: 0, reserveBytes: 1024 ** 3 },
	// The account that owns this install (set when setup finishes). It is always an editor.
	owner: '',
	access: {
		// Editors: full read/write of everything except other people's Personal zones.
		editors: { uids: [], roles: [] },
		// Team: may read notes marked team or public, and Personal sections their owner opens to the team.
		team: { uids: [], roles: [] },
	},
	// Public read-only pages for notes marked public. Off until the owner turns it on.
	public: { enabled: false },
	// Default visibility per folder (longest prefix wins; front-matter "visibility:" beats it).
	folders: { '': 'private' },
	// Personal zones: top-level folder -> owner uid ("owner" = the install's owner).
	personal: {},
	// Folders that are copies from elsewhere: read-only in the app, front-matter visibility ignored.
	readOnlyFolders: [],
	// Never indexed (any level). .git and .notes are always skipped.
	ignore: ['.obsidian', '.trash', '.Trash', '.stfolder', '.stversions', '.sync', 'node_modules'],
	// Notes folder. NOTES_VAULT beats it. "~/" is the home folder.
	vault: '',
	// History: 'git' keeps every save as a git commit in the vault; 'off' just writes files.
	history: 'git',
	// Also commit changes made outside the app (another editor, Obsidian, a sync tool) every few minutes.
	commitExternal: false,
	// Watch the vault folder for changes made outside the app; a full rescan runs every scanSeconds anyway.
	watch: true,
	scanSeconds: 60,
	// Optional: read a small signed file once a day to see whether a new version exists (off unless chosen).
	updates: { check: false, feed: 'https://md.dnaie.com/get/latest.json' },
	// Send the light/dark choice to the hub (/oauth/prefs). Only for hand-registered confidential clients.
	hubSync: false,
	// Domain for the shared light/dark cookie ('' = this host only).
	themeCookieDomain: '',
	// Behind a proxy that sets CF-Connecting-IP / X-Forwarded-For (only trust it if that's the only way in).
	trustProxy: false,
	// Public static folders served as they are, e.g. { "/get": "/path/to/folder" } (indexable).
	mounts: {},
	// Permanent (301) redirects for exact paths, e.g. { "/get/": "https://example.com/notes/" }.
	redirects: {},
	// Extra redaction patterns: [["name", "regex source"], ...].
	redactPatterns: [],
	session: { absoluteDays: 30, idleDays: 7 },
};

function merge(a, b) {
	if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b;
	const out = { ...a };
	for (const k of Object.keys(b)) out[k] = (a && typeof a[k] === 'object' && !Array.isArray(a[k])) ? merge(a[k], b[k]) : b[k];
	return out;
}

const CONFIG_FILE = path.join(DATA, 'config.json');
let cached = null, cachedMtime = 0;
export function config() {
	let m = 0;
	try { m = fs.statSync(CONFIG_FILE).mtimeMs; } catch { /* defaults only */ }
	if (!cached || m !== cachedMtime) {
		let user = {};
		try { user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* none yet */ }
		const c = merge(DEFAULTS, user);
		if (process.env.NOTES_PORT) c.listen = { ...c.listen, port: Number(process.env.NOTES_PORT) };
		if (process.env.NOTES_LISTEN_HOST) c.listen = { ...c.listen, host: process.env.NOTES_LISTEN_HOST };
		if (process.env.NOTES_BASE_URL) c.baseUrl = process.env.NOTES_BASE_URL;
		if (process.env.NOTES_QUOTA_BYTES) c.quotaBytes = Number(process.env.NOTES_QUOTA_BYTES) || 0;
		if (process.env.NOTES_IMPORT_MAX) c.imports = { maxBytes: Number(process.env.NOTES_IMPORT_MAX) || 0, reserveBytes: Number(process.env.NOTES_IMPORT_RESERVE) || c.imports.reserveBytes };
		if (!c.baseUrl) c.baseUrl = `http://localhost:${c.listen.port}`;
		// Installs set up with Retesseo sign-in before 2026.12.8 kept the issuer only as the old default.
		if (c.oidc.clientId && !c.oidc.issuer) c.oidc = { ...c.oidc, issuer: 'https://retesseo.com' };
		c.baseUrl = String(c.baseUrl).replace(/\/+$/, '');
		cached = c;
		cachedMtime = m;
	}
	return cached;
}

/** The config file as written (no defaults), for setup and Settings to change. */
export function readOwnConfig() {
	try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; }
}
/** Merge changes into config.json (atomic write, 600). */
export function writeConfig(changes) {
	const next = merge(readOwnConfig(), changes);
	if (!next._help) next._help = 'dnaie_md settings. Most changes apply on the next request; listen, vault and history need a restart.';
	fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
	const tmp = CONFIG_FILE + '.tmp-' + process.pid;
	fs.writeFileSync(tmp, JSON.stringify(next, null, 1) + '\n', { mode: 0o600 });
	fs.renameSync(tmp, CONFIG_FILE);
	cached = null;
	return next;
}
export const configFile = () => CONFIG_FILE;

export const expandHome = (p) => (p === '~' ? HOME : String(p).startsWith('~/') ? path.join(HOME, String(p).slice(2)) : String(p));

// The vault is fixed for the life of the process (changing it needs a restart).
export const VAULT = path.resolve(expandHome(process.env.NOTES_VAULT || config().vault || path.join(HOME, 'Notes')));
export const VAULT_FIXED = !!process.env.NOTES_VAULT; // e.g. Docker: the folder is a mounted volume.

/** Personal zones with "owner" resolved: { root: uid }. */
export function personalZones() {
	const c = config();
	const out = {};
	for (const [root, o] of Object.entries(c.personal || {})) {
		const uid = o === 'owner' ? c.owner : o;
		if (uid) out[root] = uid;
	}
	return out;
}
export const ownZones = (uid) => Object.entries(personalZones()).filter(([, o]) => o === uid).map(([r]) => r);

export const setupNeeded = () => !config().owner;

/** How people get in: 'none' | 'local' | 'oidc' | 'hosted' (see DEFAULTS.auth). */
export function authMode() {
	if (process.env.NOTES_AUTH === 'hosted') return 'hosted';
	const c = config();
	if (['none', 'local', 'oidc'].includes(c.auth?.mode)) return c.auth.mode;
	return c.oidc?.clientId ? 'oidc' : 'none';
}
// Hosted service: this process serves one workspace, behind the router (unix socket, signed identity).
export const WORKSPACE = process.env.NOTES_WORKSPACE || '';
export const SOCKET = process.env.NOTES_SOCKET || '';

export function secret(name) {
	try { return fs.readFileSync(path.join(SECRETS, name), 'utf8').trim(); } catch { return ''; }
}
export function writeSecret(name, value) {
	fs.mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
	const f = path.join(SECRETS, name);
	fs.writeFileSync(f, String(value) + '\n', { mode: 0o600 });
	try { fs.chmodSync(f, 0o600); } catch { /* Windows */ }
}
export function dropSecret(name) { try { fs.unlinkSync(path.join(SECRETS, name)); } catch { /* gone */ } }

export function ensureDirs() {
	fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
	fs.mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
	if (!setupNeeded()) fs.mkdirSync(VAULT, { recursive: true });
}
