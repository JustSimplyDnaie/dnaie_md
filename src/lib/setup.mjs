// SPDX-License-Identifier: Apache-2.0
// First-run setup: notes folder, address, history, and who can open it: no sign-in (one local user, the
// default) or local accounts with passwords (the person finishing setup becomes the owner). Installs whose
// config.json already says auth.mode "oidc" connect to that provider instead. Guarded by a one-time setup
// code printed to the console (and kept in <DATA>/setup-code), so nobody else who can reach the port can claim it.
// Plain HTML forms (the CSP allows no inline script). Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config, writeConfig, DATA, APP_DIR, VAULT, VAULT_FIXED, INSTALL, expandHome, configFile, HOME, authMode } from './config.mjs';
import * as pw from './passwords.mjs';
import { createSession } from './auth.mjs';
import { gitAvailable } from './git.mjs';
import { registerWithHub } from './auth.mjs';
import { esc, cookie, cookies, readBody } from './util.mjs';
import { lockup } from './brand.mjs';

const CODE_FILE = path.join(DATA, 'setup-code');
const COOKIE = 'notes-setup';
// What the running process started with (listen/vault/history changes need a restart).
const STARTED = (() => { const c = config(); return { host: c.listen.host, port: c.listen.port, vault: VAULT, history: c.history }; })();

export function setupCode() {
	try { const c = fs.readFileSync(CODE_FILE, 'utf8').trim(); if (c.length >= 16) return c; } catch { /* make one */ }
	const words = crypto.randomBytes(12).toString('base64url');
	fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
	fs.writeFileSync(CODE_FILE, words + '\n', { mode: 0o600 });
	return words;
}
export const setupUrl = () => `${config().baseUrl}/setup?code=${setupCode()}`;
export function finishSetup() { try { fs.unlinkSync(CODE_FILE); } catch { /* gone */ } }

const eq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const hasSetupCookie = (req) => eq(cookies(req)[COOKIE] || '', setupCode());

/** http:// is only for this computer or a private network address (the same rule the hub uses). */
export function localHost(h) {
	h = String(h).toLowerCase().replace(/^\[|\]$/g, '');
	if (['localhost', '127.0.0.1', '::1'].includes(h) || h.endsWith('.localhost')) return true;
	const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
	if (m) { const [a, b] = [Number(m[1]), Number(m[2])]; return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 127; }
	return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(local|home\.arpa)$/.test(h);
}
function lanAddress() {
	for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal && localHost(a.address)) return a.address;
	return '';
}
function countNotes(dir, max = 5000) {
	let n = 0; const stack = [dir];
	while (stack.length && n < max) {
		let list; try { list = fs.readdirSync(stack.pop(), { withFileTypes: true }); } catch { continue; }
		for (const d of list) { if (d.name.startsWith('.') || d.name === 'node_modules') continue; const p = path.join(d.parentPath || d.path, d.name); if (d.isDirectory()) stack.push(p); else if (/\.(md|markdown)$/i.test(d.name)) n++; }
	}
	return n;
}

function layout(title, body, base) {
	return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><meta name="robots" content="noindex,nofollow"><link rel="stylesheet" href="/static/app.css?v=${base}"><link rel="stylesheet" href="/static/dnaie-theme.css?v=${base}"><link rel="icon" href="/static/md-favicon.svg?v=${base}" type="image/svg+xml"><link rel="icon" href="/static/md-favicon-32.png?v=${base}" sizes="32x32" type="image/png"></head><body class="plainpage"><main class="card-page setup"><a class="brand" href="/setup" aria-label="dnaie_md setup">${lockup(26)}</a>${body}</main></body></html>`;
}

export function page(req, res, { send, build, error = '', values = null }) {
	const c = config();
	const v = values || {
		vault: VAULT_FIXED ? VAULT : (c.vault || path.join(HOME, 'Notes')), port: c.listen.port, host: c.listen.host,
		baseUrl: c.baseUrl, name: c.siteName, history: gitAvailable() ? c.history : 'off', personal: '', updates: c.updates.check ? '1' : '', auth: 'none', user: '',
	};
	const oidc = authMode() === 'oidc';
	const lan = lanAddress();
	const docker = INSTALL === 'docker';
	const found = fs.existsSync(expandHome(v.vault)) ? countNotes(expandHome(v.vault)) : -1;
	const obs = fs.existsSync(path.join(expandHome(v.vault), '.obsidian'));
	const body = `<h1>Set up dnaie_md</h1><p class="lead">Four quick choices. Your notes stay on this computer and nothing is sent anywhere.</p>
	${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
	<form method="post" action="/setup" class="setup-form">
	<fieldset><legend><span class="step">1</span> Your notes folder</legend>
		<p class="help">Any folder of markdown files. An existing Obsidian vault works as it is (dnaie_md skips <code>.obsidian</code>).</p>
		<label for="vault">Folder</label>
		<input id="vault" name="vault" value="${esc(v.vault)}" ${VAULT_FIXED ? 'readonly' : ''} required spellcheck="false" autocomplete="off">
		<p class="help">${VAULT_FIXED ? 'Set by the container (mount your folder there).' : found >= 0 ? `Found ${found}${found >= 5000 ? '+' : ''} markdown file(s)${obs ? ', an Obsidian vault' : ''}.` : 'It will be created.'}</p>
	</fieldset>
	<fieldset><legend><span class="step">2</span> Address</legend>
		<label for="port">Port</label><input id="port" name="port" type="number" min="1024" max="65535" value="${esc(v.port)}" required ${docker ? 'readonly' : ''}>
		<fieldset class="radios"><legend>Who can open it</legend>
			<label class="radio"><input type="radio" name="host" value="127.0.0.1" ${v.host !== '0.0.0.0' ? 'checked' : ''} ${docker ? 'disabled' : ''}> Only this computer</label>
			<label class="radio"><input type="radio" name="host" value="0.0.0.0" ${v.host === '0.0.0.0' ? 'checked' : ''} ${docker ? 'disabled' : ''}> This computer and my network${lan ? ` (e.g. http://${esc(lan)}:${esc(v.port)})` : ''}</label>
		</fieldset>
		${docker ? '<p class="help">In Docker the port and network access are set in compose.yaml.</p>' : ''}
		<label for="baseUrl">Address people use</label>
		<input id="baseUrl" name="baseUrl" value="${esc(v.baseUrl)}" required spellcheck="false" autocomplete="off">
		<p class="help">Use <code>https://</code> for a public address (behind your own HTTPS proxy or tunnel). Plain <code>http://</code> works for this computer and private network addresses only. Sign-in returns here, so it must be exact.</p>
		<label for="name">Name shown when people sign in</label>
		<input id="name" name="name" value="${esc(v.name)}" maxlength="60" required>
	</fieldset>
	<fieldset><legend><span class="step">3</span> History and privacy</legend>
		<label class="radio"><input type="checkbox" name="history" value="git" ${v.history === 'git' ? 'checked' : ''} ${gitAvailable() ? '' : 'disabled'}> Keep every save (git history in the folder)${gitAvailable() ? '' : ' (git is not installed)'}</label>
		<label class="radio"><input type="checkbox" name="personal" value="1" ${v.personal ? 'checked' : ''}> A <code>Personal</code> folder only I can see (useful with other people)</label>
		<label class="radio"><input type="checkbox" name="updates" value="1" ${v.updates ? 'checked' : ''}> Check for new versions once a day (optional)</label>
		<p class="help">The update check reads a small signed file from md.dnaie.com and sends nothing about you or your notes. Off by default.</p>
	</fieldset>
	${oidc ? `<fieldset><legend><span class="step">4</span> Sign-in with ${esc(c.oidc.issuer.replace(/^https:\/\//, ''))}</legend>
		<p class="help">This install is set (in config.json) to sign people in with <strong>${esc(c.oidc.issuer)}</strong>. It registers itself there (it sends the name and address above, nothing else); then you sign in and approve it, and that account becomes the owner.</p>
	</fieldset>` : `<fieldset class="radios"><legend><span class="step">4</span> Who can open it</legend>
		<label class="radio"><input type="radio" name="auth" value="none" ${v.auth !== 'local' ? 'checked' : ''}> <span><strong>Just me, no sign-in</strong> (best when only this computer can open it)</span></label>
		<label class="radio"><input type="radio" name="auth" value="local" ${v.auth === 'local' ? 'checked' : ''}> <span><strong>Accounts with passwords</strong> (for a network or a public address; invite other people later)</span></label>
		<p class="help">Without sign-in, anyone who can reach the port can read and change your notes, so keep "Only this computer" above. Passwords are stored only here, as scrypt hashes.</p>
		<div class="sub-fields">
		<label for="user">Your user name (accounts only)</label><input id="user" name="user" value="${esc(v.user)}" autocomplete="username" spellcheck="false" autocapitalize="none">
		<label for="pass">Password (at least 10 characters)</label><input id="pass" name="pass" type="password" autocomplete="new-password">
		<label for="pass2">The same password again</label><input id="pass2" name="pass2" type="password" autocomplete="new-password">
		</div>
	</fieldset>`}
	<p><button class="btn primary" type="submit">${oidc ? 'Save and connect' : 'Save and open my notes'}</button></p>
	</form>`;
	send(res, 200, layout('Set up dnaie_md', body, build), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
}

/** Handle GET /setup?code=, GET /setup, POST /setup, GET /setup/connect. Returns true if handled. */
export async function handle(req, res, url, h) {
	const { send, redirect, build } = h;
	const p = url.pathname;
	const secure = config().baseUrl.startsWith('https://');
	if (p === '/setup' && req.method === 'GET' && url.searchParams.get('code')) {
		if (!eq(url.searchParams.get('code'), setupCode())) return send(res, 403, layout('Setup', '<h1>That setup link is not right</h1><p>Use the link the installer printed, or the code in <code>data/setup-code</code>.</p>', build), { 'Content-Type': 'text/html; charset=utf-8' }), true;
		redirect(res, url.searchParams.get('then') === 'connect' ? '/setup/connect' : '/setup', 302, { 'Set-Cookie': cookie(COOKIE, setupCode(), { maxAge: 3600, secure }) });
		return true;
	}
	if (!hasSetupCookie(req)) {
		send(res, 403, layout('Setup', `<h1>Finish setting up dnaie_md</h1><p>Open the setup link the installer printed (it ends in <code>/setup?code=…</code>). Lost it? The code is in <code>${esc(path.join(DATA, 'setup-code'))}</code>.</p>`, build), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
		return true;
	}
	if (p === '/setup' && req.method === 'GET') { page(req, res, h); return true; }
	if (p === '/setup/connect' && req.method === 'GET') {
		const c = config();
		send(res, 200, layout('Sign in to finish', `<h1>Almost done</h1><p>Sign in with your Retesseo account and approve <strong>${esc(c.siteName)}</strong> at <strong>${esc(c.baseUrl)}</strong>. The account you use becomes the owner of this install.</p><p><a class="btn primary" href="/auth/login?purpose=setup">Sign in with Retesseo</a></p><p class="help">No Retesseo account yet? You can make one on the sign-in page.</p>`, build), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
		return true;
	}
	if (p === '/setup' && req.method === 'POST') {
		const f = new URLSearchParams(await readBody(req, 16384));
		if (req.headers.origin && !/^https?:\/\/[^/]+$/.test(req.headers.origin)) return send(res, 403, 'Refused'), true;
		const v = { vault: String(f.get('vault') || '').trim(), port: Number(f.get('port')), host: f.get('host') === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1',
			baseUrl: String(f.get('baseUrl') || '').trim().replace(/\/+$/, ''), name: String(f.get('name') || '').trim().replace(/\s+/g, ' '),
			history: f.get('history') === 'git' ? 'git' : 'off', personal: f.get('personal') ? '1' : '', updates: f.get('updates') ? '1' : '',
			auth: f.get('auth') === 'local' ? 'local' : 'none', user: String(f.get('user') || '').trim() };
		const oidc = authMode() === 'oidc';
		const fail = (error) => { page(req, res, { ...h, error, values: v }); return true; };
		const vault = VAULT_FIXED ? VAULT : path.resolve(expandHome(v.vault));
		if (!VAULT_FIXED && (!path.isAbsolute(expandHome(v.vault)) || vault === path.parse(vault).root)) return fail('Give the full path of a folder (for example ~/Notes).');
		if ([DATA, APP_DIR].some((d) => vault === d || vault.startsWith(d + path.sep) || d.startsWith(vault + path.sep))) return fail('Pick a folder outside the app and its data folder.');
		if (!(v.port >= 1024 && v.port <= 65535)) return fail('The port must be between 1024 and 65535.');
		let u; try { u = new URL(v.baseUrl); } catch { return fail('The address must look like http://localhost:8137 or https://notes.example.com.'); }
		if (u.pathname !== '/' || u.search || u.hash || u.username) return fail('The address must not have a path, query or user name.');
		if (u.protocol === 'http:' ? !localHost(u.hostname) : u.protocol !== 'https:') return fail('Use https:// for a public address; http:// only works for this computer or a private network address.');
		if (!v.name || v.name.length > 60 || /retesseo|\bloop\b/i.test(v.name)) return fail('Pick a name of up to 60 characters (it cannot use the Retesseo or Loop names).');
		if (!oidc && v.auth === 'none' && !localHost(u.hostname)) return fail('A public address needs sign-in: choose "Accounts with passwords".');
		if (!oidc && v.auth === 'local') {
			if (!pw.USERNAME_RE.test(v.user)) return fail('Pick a user name of 2 to 32 letters, digits, dots, dashes or underscores.');
			if (String(f.get('pass')) !== String(f.get('pass2'))) return fail('The two passwords are not the same.');
			const prob = pw.passwordProblem(f.get('pass'), v.user);
			if (prob) return fail(prob);
		}
		try { fs.mkdirSync(vault, { recursive: true }); fs.accessSync(vault, fs.constants.R_OK | fs.constants.W_OK); } catch { return fail('dnaie_md cannot write to that folder.'); }
		const hadGit = fs.existsSync(path.join(vault, '.git'));
		writeConfig({
			vault: VAULT_FIXED ? undefined : vault, listen: INSTALL === 'docker' ? undefined : { host: v.host, port: v.port }, baseUrl: u.origin, siteName: v.name,
			history: v.history, commitExternal: v.history === 'git' && !hadGit, personal: v.personal ? { Personal: 'owner' } : {}, updates: { check: !!v.updates },
			...(oidc ? {} : { auth: { mode: v.auth } }),
		});
		if (oidc) {
			try { await registerWithHub({ name: v.name }); } catch (e) { return fail(`Could not register with ${config().oidc.issuer}: ${e.message}. Check the internet connection and try again.`); }
		}
		const c = config();
		const restart = !VAULT_FIXED && vault !== STARTED.vault || c.listen.host !== STARTED.host || c.listen.port !== STARTED.port || c.history !== STARTED.history;
		let setCookie = [];
		if (!oidc) {
			// Done: no provider to connect. The owner is the one local user, or the account made here.
			let owner = 'local';
			if (v.auth === 'local') {
				const existing = pw.getUser(v.user);
				owner = existing ? existing.uid : await pw.createUser(v.user, String(f.get('pass')));
				if (existing) await pw.setPassword(owner, String(f.get('pass')));
				setCookie = [createSession({ uid: owner, name: v.user }).setCookie];
			}
			writeConfig({ owner });
			finishSetup();
			const home = `${u.origin}/?welcome=1`;
			if (restart) {
				send(res, 200, layout('Restarting', `<h1>Saved. Restarting…</h1><p>dnaie_md is starting again with the new settings. This page moves on by itself; if it doesn't, open <a href="${esc(home)}">${esc(u.origin)}</a>.</p><meta http-equiv="refresh" content="4;url=${esc(home)}">`, build), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Set-Cookie': setCookie });
				setTimeout(() => process.exit(75), 300);
				return true;
			}
			if (h.onDone) await h.onDone();
			redirect(res, home, 302, { 'Set-Cookie': setCookie });
			return true;
		}
		if (restart) {
			const next = `${u.origin}/setup?code=${setupCode()}&then=connect`;
			send(res, 200, layout('Restarting', `<h1>Saved. Restarting…</h1><p>dnaie_md is starting again with the new settings. This page moves on by itself; if it doesn't, open <a href="${esc(next)}">${esc(u.origin)}/setup</a>.</p><meta http-equiv="refresh" content="4;url=${esc(next)}">`, build), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
			setTimeout(() => process.exit(75), 300);
			return true;
		}
		// Go on at the address just chosen, so the sign-in cookie and the return address match.
		redirect(res, `${u.origin}/setup?code=${setupCode()}&then=connect`);
		return true;
	}
	return false;
}
export const helpText = () => `Settings file: ${configFile()}`;
