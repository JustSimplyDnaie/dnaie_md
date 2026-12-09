// SPDX-License-Identifier: Apache-2.0
// Who is asking: sessions, API tokens, and the four ways in (config auth.mode):
//   none   - no sign-in: one local user (requests must use an allowed Host name, see server.mjs)
//   local  - local accounts with passwords (lib/passwords.mjs), sessions, invite links
//   oidc   - optional OpenID Connect sign-in (authorization code + PKCE), with self-registration at the provider
//   hosted - one workspace of the hosted service: the router signs who is asking (x-notes-identity)
// Code by JustSimplyDnaie (https://dnaie.com).
//
// OIDC details:
// A downloaded install registers itself with the hub (RFC 7591) as a public client: no secret, PKCE S256,
// one redirect URI (<baseUrl>/auth/callback). The hub asks each person to approve the install the first
// time, gives it a pairwise ID per person, and lists it in their account (Apps) where they can remove it.
// A hand-registered confidential client (secrets/oidc-client-secret) still works the same way as before.
import crypto from 'node:crypto';
import { config, secret, writeSecret, writeConfig, VERSION, authMode, WORKSPACE } from './config.mjs';
import { open, kvGet, kvSet } from './db.mjs';
import { sha256, rand, cookies, cookie } from './util.mjs';
import { personViewer, anonViewer, tokenViewer, localViewer } from './access.mjs';

// Hosted service: the router's key signs identities and internal calls. Kept out of child processes (git).
const ROUTER_KEY = process.env.NOTES_ROUTER_KEY || '';
delete process.env.NOTES_ROUTER_KEY;
const hmac = (s) => crypto.createHmac('sha256', ROUTER_KEY).update(s).digest('base64url');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** A signed value from the router: header x-notes-<name> = base64url(JSON) and x-notes-<name>-sig. Must not be expired. */
export function routerSigned(req, name) {
	if (!ROUTER_KEY) return null;
	const v = String(req.headers['x-notes-' + name] || ''), sig = String(req.headers['x-notes-' + name + '-sig'] || '');
	if (!v || !same(sig, hmac(name + '|' + v))) return null;
	let o; try { o = JSON.parse(Buffer.from(v, 'base64url').toString()); } catch { return null; }
	if (!o || typeof o !== 'object' || !(o.exp > Date.now()) || (o.ws && o.ws !== WORKSPACE)) return null;
	return o;
}
/** In 'none' mode the one local user still needs a CSRF value for changes (stable across restarts). */
function localCsrf() {
	let t = secret('local-csrf');
	if (!t) { t = rand(24); writeSecret('local-csrf', t); }
	return t;
}

const DAY = 86400000;
const secure = () => config().baseUrl.startsWith('https://');
// __Host- cookies need https; plain-http local installs (localhost, a LAN address) use ordinary names.
export const sessionCookieName = () => (secure() ? '__Host-notes' : 'notes-session');
const stateCookieName = () => (secure() ? '__Host-notes-login' : 'notes-login');

// ---- Discovery + JWKS (cached) ----
let disco = null, discoAt = 0, jwks = null, jwksAt = 0;
async function getJson(url, opts = {}) {
	const r = await fetch(url, { ...opts, headers: { 'User-Agent': `dnaie-notes/${VERSION}`, Accept: 'application/json', ...(opts.headers || {}) }, signal: AbortSignal.timeout(15000) });
	const text = await r.text();
	let j; try { j = text ? JSON.parse(text) : {}; } catch { throw new Error(`${new URL(url).pathname}: not JSON (${r.status})`); }
	if (!r.ok) throw Object.assign(new Error(`${new URL(url).pathname}: ${j.error_description || j.error || r.status}`), { body: j, status: r.status });
	return j;
}
export async function discovery() {
	if (!disco || Date.now() - discoAt > 3600000) {
		const iss = config().oidc.issuer;
		const d = await getJson(iss + '/.well-known/openid-configuration');
		if (d.issuer !== iss) throw new Error('issuer mismatch');
		disco = d; discoAt = Date.now();
	}
	return disco;
}
async function keyFor(kid, retry = true) {
	if (!jwks || Date.now() - jwksAt > 3600000) { jwks = await getJson((await discovery()).jwks_uri); jwksAt = Date.now(); }
	const k = (jwks.keys || []).find((x) => x.kid === kid) || (!kid && jwks.keys?.length === 1 ? jwks.keys[0] : null);
	if (!k && retry) { jwks = null; return keyFor(kid, false); }
	if (!k) throw new Error('unknown signing key');
	return crypto.createPublicKey({ key: k, format: 'jwk' });
}

/** Verify an RS256 JWT from the hub. Returns the claims. */
export async function verifyJwt(jwt, { aud, nonce, maxAgeSkew = 120 } = {}) {
	const parts = String(jwt).split('.');
	if (parts.length !== 3) throw new Error('malformed token');
	const head = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
	if (head.alg !== 'RS256') throw new Error('unexpected alg');
	const key = await keyFor(head.kid);
	const ok = crypto.verify('sha256', Buffer.from(parts[0] + '.' + parts[1]), key, Buffer.from(parts[2], 'base64url'));
	if (!ok) throw new Error('bad signature');
	const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
	const now = Math.floor(Date.now() / 1000);
	if (c.iss !== config().oidc.issuer) throw new Error('wrong issuer');
	const auds = Array.isArray(c.aud) ? c.aud : [c.aud];
	if (aud && !auds.includes(aud)) throw new Error('wrong audience');
	if (c.exp && now > c.exp + maxAgeSkew) throw new Error('expired');
	if (c.iat && c.iat > now + maxAgeSkew) throw new Error('issued in the future');
	if (nonce !== undefined && c.nonce !== nonce) throw new Error('nonce mismatch');
	return c;
}

// ---- Registering this install with the hub (RFC 7591 / 7592) ----
const redirectUri = () => config().baseUrl + '/auth/callback';
export const isPublicClient = () => !secret('oidc-client-secret');

/** Register (or, if already registered, update the address of) this install. Returns the client id. */
export async function registerWithHub({ name } = {}) {
	const c = config();
	const body = { client_name: String(name || c.siteName).slice(0, 60), redirect_uris: [redirectUri()], token_endpoint_auth_method: 'none',
		grant_types: ['authorization_code'], response_types: ['code'], software_id: 'dnaie-notes', software_version: VERSION };
	const rat = secret('registration-token');
	if (c.oidc.clientId && rat) {
		const uri = kvGet('registration_uri') || `${c.oidc.issuer}/oauth/register?client_id=${encodeURIComponent(c.oidc.clientId)}`;
		try {
			await getJson(uri, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + rat }, body: JSON.stringify(body) });
			kvSet('registered_redirect', redirectUri());
			return c.oidc.clientId;
		} catch (e) { if (e.status !== 401 && e.status !== 404) throw e; /* the hub forgot it: register again */ }
	}
	const d = await discovery();
	if (!d.registration_endpoint) throw new Error(`${c.oidc.issuer} does not take self-hosted apps`);
	const r = await getJson(d.registration_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
	if (!r.client_id || !r.registration_access_token) throw new Error('the hub did not register this install');
	writeSecret('registration-token', r.registration_access_token);
	writeConfig({ oidc: { clientId: r.client_id } });
	kvSet('registration_uri', r.registration_client_uri || '');
	kvSet('registered_redirect', redirectUri());
	return r.client_id;
}
/** If the install's address changed since it registered, tell the hub (same client id, so the same people keep access). */
export async function syncRegistration() {
	if (!config().oidc.clientId || !secret('registration-token')) return false;
	if (kvGet('registered_redirect') === redirectUri()) return false;
	await registerWithHub();
	return true;
}
/** Remove this install from the hub. */
export async function unregister() {
	const c = config(), rat = secret('registration-token');
	if (!c.oidc.clientId || !rat) return false;
	const uri = kvGet('registration_uri') || `${c.oidc.issuer}/oauth/register?client_id=${encodeURIComponent(c.oidc.clientId)}`;
	const r = await fetch(uri, { method: 'DELETE', headers: { Authorization: 'Bearer ' + rat, 'User-Agent': `dnaie-notes/${VERSION}` }, signal: AbortSignal.timeout(15000) });
	return r.status === 204 || r.status === 401;
}

// ---- Login flow ----
export async function startLogin(next, { invite = '', purpose = '' } = {}) {
	const d = await discovery();
	const o = config().oidc;
	if (!o.clientId) throw Object.assign(new Error('This install is not connected to a sign-in hub yet'), { userError: true });
	const state = rand(24), verifier = rand(48), nonce = rand(24);
	const db = open();
	db.prepare('DELETE FROM logins WHERE created < ?').run(Date.now() - 15 * 60000);
	db.prepare('INSERT INTO logins (state, verifier, nonce, next, created, invite, purpose) VALUES (?,?,?,?,?,?,?)').run(state, verifier, nonce, safeNext(next), Date.now(), String(invite).slice(0, 100), String(purpose).slice(0, 20));
	const q = new URLSearchParams({
		response_type: 'code', client_id: o.clientId, redirect_uri: redirectUri(), scope: o.scope,
		state, nonce, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
	});
	return { url: d.authorization_endpoint + '?' + q.toString(), setCookie: cookie(stateCookieName(), state, { maxAge: 900, secure: secure() }) };
}

export function safeNext(n) {
	n = String(n || '/');
	return /^\/(?![\/\\])[^\s]*$/.test(n) && !n.startsWith('/auth/') ? n.slice(0, 1000) : '/';
}

export async function finishLogin(req, query) {
	const db = open();
	const state = String(query.get('state') || '');
	const c = cookies(req)[stateCookieName()] || '';
	if (query.get('error')) throw Object.assign(new Error(query.get('error_description') || query.get('error')), { userError: true, code: query.get('error') });
	if (!state || !c || state.length !== c.length || !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(c))) throw new Error('sign-in state did not match (try again)');
	const row = db.prepare('SELECT * FROM logins WHERE state = ?').get(state);
	db.prepare('DELETE FROM logins WHERE state = ?').run(state);
	if (!row || Date.now() - row.created > 15 * 60000) throw new Error('sign-in took too long (try again)');
	if (query.get('iss') && query.get('iss') !== config().oidc.issuer) throw new Error('wrong issuer');
	const d = await discovery();
	const o = config().oidc;
	const sec = secret('oidc-client-secret');
	const form = { grant_type: 'authorization_code', code: String(query.get('code') || ''), redirect_uri: redirectUri(), code_verifier: row.verifier };
	const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
	if (sec) headers.Authorization = 'Basic ' + Buffer.from(encodeURIComponent(o.clientId) + ':' + encodeURIComponent(sec)).toString('base64');
	else form.client_id = o.clientId; // Public client: PKCE alone protects the code.
	const tok = await getJson(d.token_endpoint, { method: 'POST', headers, body: new URLSearchParams(form).toString() });
	if (!tok.id_token) throw new Error('no ID token');
	const claims = await verifyJwt(tok.id_token, { aud: o.clientId, nonce: row.nonce });
	const uid = String(claims.uid || claims.sub || '');
	if (!uid) throw new Error('account has no ID');
	return { claims, uid, next: row.next, invite: row.invite || '', purpose: row.purpose || '', clearCookie: cookie(stateCookieName(), '', { maxAge: 0, secure: secure() }) };
}

// ---- Sessions ----
export function createSession({ uid, name = '', email = '', roles = [], hubSid = '', note = '', hours }) {
	const s = config().session;
	const token = rand(32);
	const now = Date.now();
	const expires = now + (hours ? hours * 3600000 : s.absoluteDays * DAY);
	open().prepare('INSERT INTO sessions (id, uid, name, email, roles, hub_sid, csrf, created, seen, expires, note) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
		.run(sha256(token), uid, name, email, JSON.stringify(roles), hubSid, rand(24), now, now, expires, note);
	return { token, setCookie: cookie(sessionCookieName(), token, { maxAge: Math.floor((expires - now) / 1000), secure: secure() }) };
}
export const clearSessionCookie = () => cookie(sessionCookieName(), '', { maxAge: 0, secure: secure() });

export function sessionFrom(req) {
	const t = cookies(req)[sessionCookieName()];
	if (!t || t.length > 100) return null;
	const db = open();
	const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sha256(t));
	if (!s) return null;
	const now = Date.now();
	if (now > s.expires || now - s.seen > config().session.idleDays * DAY) { db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id); return null; }
	if (now - s.seen > 60000) db.prepare('UPDATE sessions SET seen = ? WHERE id = ?').run(now, s.id);
	return { ...s, roles: JSON.parse(s.roles) };
}
export function endSession(id) { open().prepare('DELETE FROM sessions WHERE id = ?').run(id); }
export function endSessionsOf(uid) { return Number(open().prepare('DELETE FROM sessions WHERE uid = ?').run(uid).changes); }

// ---- Back-channel logout from the hub (hand-registered clients only; the hub never calls self-hosted installs) ----
export async function backchannel(logoutToken) {
	const c = await verifyJwt(logoutToken, { aud: config().oidc.clientId });
	if (!c.events || !c.events['http://schemas.openid.net/event/backchannel-logout']) throw new Error('not a logout token');
	if (c.nonce) throw new Error('logout token must not have a nonce');
	const db = open();
	if (c.jti) {
		db.prepare('DELETE FROM seen_jti WHERE exp < ?').run(Date.now());
		if (db.prepare('SELECT 1 FROM seen_jti WHERE jti = ?').get(String(c.jti))) return 0;
		db.prepare('INSERT INTO seen_jti (jti, exp) VALUES (?, ?)').run(String(c.jti), Date.now() + 3600000);
	}
	let n = 0;
	if (c.sid) n += Number(db.prepare('DELETE FROM sessions WHERE hub_sid = ?').run(String(c.sid)).changes);
	else if (c.uid) n += Number(db.prepare('DELETE FROM sessions WHERE uid = ?').run(String(c.uid)).changes);
	if (c.uid && Object.keys(c.events).some((e) => e.endsWith('/account-deleted'))) n += Number(db.prepare('DELETE FROM sessions WHERE uid = ?').run(String(c.uid)).changes);
	return n;
}

// ---- People: invites ----
export function createInvite({ role, note = '', days = 7, by }) {
	const id = rand(6).replace(/[-_]/g, 'x');
	const code = 'inv_' + id + '_' + rand(24);
	open().prepare('INSERT INTO invites (id, hash, role, note, created, expires, created_by) VALUES (?,?,?,?,?,?,?)')
		.run(id, sha256(code), role === 'editor' ? 'editor' : 'team', String(note).slice(0, 80), Date.now(), Date.now() + Math.max(1, Math.min(30, days)) * DAY, by);
	return { id, code };
}
/** A usable invite for a code, or null. */
export function inviteFor(code) {
	if (!/^inv_[A-Za-z0-9_-]{20,80}$/.test(String(code))) return null;
	const r = open().prepare('SELECT * FROM invites WHERE hash = ?').get(sha256(code));
	return r && !r.used_by && Date.now() < r.expires ? r : null;
}
export function useInvite(code, uid, name) {
	const inv = inviteFor(code);
	if (!inv) return null;
	const db = open();
	db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE id = ?').run(uid, Date.now(), inv.id);
	const cur = db.prepare('SELECT role FROM members WHERE uid = ?').get(uid);
	// An invite never lowers someone's access.
	const role = cur?.role === 'editor' ? 'editor' : inv.role;
	db.prepare('INSERT INTO members (uid, name, role, added, added_by) VALUES (?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET role = excluded.role, name = excluded.name')
		.run(uid, String(name || '').slice(0, 80), role, Date.now(), inv.created_by);
	return { ...inv, role };
}

// ---- API tokens: read scopes for agents, optional write scopes (create/edit/append notes), "import" for pushes ----
// Token ids in a hosted workspace start with the workspace id (dnn_<ws>-<id>_<secret>), so the router
// knows where to send them; the workspace itself still checks the secret's hash.
export const newTokenId = () => (WORKSPACE ? WORKSPACE + '-' : '') + rand(6).replace(/[-_]/g, 'x');
export function createToken({ name, owner, read = [''], personal = [], write = [], imports = [], days = 0, id = '', hash = '' }) {
	if (!id) id = newTokenId();
	const tokenSecret = hash ? '' : 'dnn_' + id + '_' + rand(32);
	const scopes = { read, personal, write, import: imports };
	if (WORKSPACE && Number(open().prepare('SELECT COUNT(*) AS n FROM tokens WHERE revoked = 0').get().n) >= 50) throw Object.assign(new Error('This workspace has 50 tokens; revoke some first'), { status: 409 });
	open().prepare('INSERT INTO tokens (id, hash, name, owner, scopes, created, expires) VALUES (?,?,?,?,?,?,?)')
		.run(id, hash || sha256(tokenSecret), String(name).slice(0, 80), owner, JSON.stringify(scopes), Date.now(), days ? Date.now() + days * DAY : 0);
	return { id, token: tokenSecret, scopes };
}
/** Revoked tokens are kept 30 days (so Settings can show what was revoked lately), expired ones 30 days after expiry. */
const KEEP_GONE = 30 * 86400000;
export function pruneTokens(now = Date.now()) {
	const db = open();
	db.prepare('UPDATE tokens SET revoked_at = ? WHERE revoked = 1 AND revoked_at = 0').run(now);
	return Number(db.prepare('DELETE FROM tokens WHERE (revoked = 1 AND revoked_at < ?) OR (expires > 0 AND expires < ?)').run(now - KEEP_GONE, now - KEEP_GONE).changes);
}
export function listTokens(owner) {
	pruneTokens();
	const rows = owner ? open().prepare('SELECT * FROM tokens WHERE owner = ? ORDER BY created DESC').all(owner) : open().prepare('SELECT * FROM tokens ORDER BY created DESC').all();
	return rows.map(({ hash, ...r }) => ({ ...r, scopes: JSON.parse(r.scopes), revoked: !!r.revoked }));
}
export function revokeToken(id, owner) {
	return Number(open().prepare('UPDATE tokens SET revoked = 1 WHERE id = ?' + (owner ? ' AND owner = ?' : '')).run(...(owner ? [id, owner] : [id])).changes);
}
export function tokenFrom(req) {
	const h = String(req.headers.authorization || '');
	const m = /^Bearer\s+(dnn_[A-Za-z0-9_-]{20,120})$/.exec(h);
	if (!m) return null;
	const t = open().prepare('SELECT * FROM tokens WHERE hash = ?').get(sha256(m[1]));
	if (!t || t.revoked || (t.expires && Date.now() > t.expires)) return false;
	if (Date.now() - t.last_used > 60000) open().prepare('UPDATE tokens SET last_used = ? WHERE id = ?').run(Date.now(), t.id);
	return { ...t, scopes: JSON.parse(t.scopes) };
}

// ---- One-time pickup: hand a new token to an agent without putting it in a message ----
// The token is stored encrypted with a key derived from the pickup code (only its hash is kept), fetched
// once with POST /api/v1/pickup, then deleted. Codes last at most 48 hours.
function pickupKey(code) { return crypto.createHash('sha256').update('dnaie-notes-pickup|' + code).digest(); }
export function createPickup(token, hours = 24) {
	const code = 'pk_' + rand(24);
	const iv = crypto.randomBytes(12);
	const c = crypto.createCipheriv('aes-256-gcm', pickupKey(code), iv);
	const enc = Buffer.concat([c.update(token, 'utf8'), c.final()]);
	const blob = Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
	const db = open();
	db.exec('CREATE TABLE IF NOT EXISTS pickups (hash TEXT PRIMARY KEY, blob TEXT NOT NULL, expires INTEGER NOT NULL)');
	db.prepare('INSERT INTO pickups (hash, blob, expires) VALUES (?,?,?)').run(sha256(code), blob, Date.now() + Math.min(48, Math.max(1, hours)) * 3600000);
	return code;
}
export function redeemPickup(code) {
	if (!/^pk_[A-Za-z0-9_-]{20,60}$/.test(String(code))) return null;
	const db = open();
	db.exec('CREATE TABLE IF NOT EXISTS pickups (hash TEXT PRIMARY KEY, blob TEXT NOT NULL, expires INTEGER NOT NULL)');
	db.prepare('DELETE FROM pickups WHERE expires < ?').run(Date.now());
	const r = db.prepare('SELECT blob FROM pickups WHERE hash = ?').get(sha256(code));
	if (!r) return null;
	db.prepare('DELETE FROM pickups WHERE hash = ?').run(sha256(code));
	const b = Buffer.from(r.blob, 'base64');
	const d = crypto.createDecipheriv('aes-256-gcm', pickupKey(code), b.subarray(0, 12));
	d.setAuthTag(b.subarray(12, 28));
	return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

/** A token from another workspace that the router has checked and linked here (x-notes-delegate). It acts with the
 *  link's scopes, and never more than its person may do in this workspace (personViewer of its owner, folder rules included). */
function delegatedToken(req) {
	const d = routerSigned(req, 'delegate');
	if (!d || typeof d.owner !== 'string' || !/^[A-Za-z0-9]{2,24}$/.test(String(d.home || '')) || !/^[A-Za-z0-9-]{4,60}$/.test(String(d.tokenId || ''))) return null;
	const sc = d.scopes && typeof d.scopes === 'object' ? d.scopes : {};
	const list = (x, def) => (Array.isArray(x) ? x : def).map((s) => String(s)).filter((s) => s === '' || (!s.split('/').includes('..') && s.length < 200)).slice(0, 20);
	return { id: `${d.home}:${d.tokenId}`, name: String(d.name || 'token').slice(0, 80), owner: d.owner, expires: 0, delegated: d.home,
		scopes: { read: list(sc.read, ['']), personal: [], write: list(sc.write, []), import: [], ...(sc.rules ? { rules: sc.rules } : {}) } };
}

/** Work out who is asking. */
export function viewerFor(req) {
	if (authMode() === 'hosted' && !req.headers.authorization) {
		const dt = delegatedToken(req);
		if (dt) return { viewer: tokenViewer(dt), token: dt };
	}
	const tk = tokenFrom(req);
	if (tk === false) return { viewer: anonViewer(), badToken: true };
	if (tk) return { viewer: tokenViewer(tk), token: tk };
	const mode = authMode();
	if (mode === 'hosted') {
		const who = routerSigned(req, 'identity');
		if (!who || typeof who.uid !== 'string' || !who.uid) return { viewer: anonViewer() };
		const s = { id: String(who.sid || ''), uid: who.uid, name: String(who.name || ''), csrf: String(who.csrf || ''), roles: [] };
		return { viewer: personViewer(s.uid, [], s.name), session: s };
	}
	if (mode === 'none') return { viewer: localViewer(), session: { id: 'local', uid: config().owner, name: '', csrf: localCsrf(), roles: [] } };
	const s = sessionFrom(req);
	if (s) return { viewer: personViewer(s.uid, s.roles, s.name), session: s };
	return { viewer: anonViewer() };
}

// ---- Theme preference to the hub (only for hand-registered clients with hubSync on) ----
export async function pushThemeToHub(uid, theme) {
	const o = config().oidc;
	const sec = secret('oidc-client-secret');
	if (authMode() !== 'oidc' || !config().hubSync || !sec) return false;
	try {
		await getJson(o.issuer + '/oauth/prefs', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(encodeURIComponent(o.clientId) + ':' + encodeURIComponent(sec)).toString('base64') },
			body: JSON.stringify({ uid, theme }),
		});
		return true;
	} catch { return false; }
}
