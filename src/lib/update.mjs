// SPDX-License-Identifier: Apache-2.0
// New versions: a daily check against the release feed, and (for the download/installer layout) a verified
// in-place update: the tarball must match the feed's sha256 AND carry a valid Ed25519 signature from the
// release key below. Docker installs update by pulling the new release instead. Code by JustSimplyDnaie (https://dnaie.com).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, VERSION, ROOT, INSTALL } from './config.mjs';
import { kvGet, kvSet } from './db.mjs';
import { untar } from './untar.mjs';

export const RELEASE_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAeRlEFKWLNVKK1jM/iiYQu6ny9IRdiU622b9Eu7S1njE=
-----END PUBLIC KEY-----`;

const num = (v) => String(v || '').split('.').map((x) => Number(x) || 0);
export function newer(a, b) { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; }
const signedText = (f) => `dnaie-notes\n${f.version}\n${f.tarball?.sha256}\n`;
export function verifyFeed(f) {
	if (!f || !/^20\d{2}\.\d{1,2}\.\d{1,4}$/.test(String(f.version)) || !/^[0-9a-f]{64}$/.test(String(f.tarball?.sha256)) || !f.signature) return false;
	try { return crypto.verify(null, Buffer.from(signedText(f)), crypto.createPublicKey(RELEASE_KEY), Buffer.from(String(f.signature), 'base64')); } catch { return false; }
}

export async function check({ force = false } = {}) {
	const c = config();
	if (!c.updates?.check && !force) return status();
	const last = Number(kvGet('update_checked', '0'));
	if (!force && Date.now() - last < 20 * 3600000) return status();
	try {
		const r = await fetch(c.updates.feed, { headers: { 'User-Agent': `dnaie-notes/${VERSION}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
		const f = await r.json();
		if (verifyFeed(f)) kvSet('update_feed', JSON.stringify(f));
		kvSet('update_checked', String(Date.now()));
	} catch { /* offline: try again later */ }
	return status();
}

export function status() {
	let f = null; try { f = JSON.parse(kvGet('update_feed', 'null')); } catch { /* none */ }
	const avail = f && newer(f.version, VERSION);
	return {
		current: VERSION, install: INSTALL, checking: !!config().updates?.check, checkedAt: Number(kvGet('update_checked', '0')) || 0,
		latest: f?.version || '', available: !!avail, notes: avail ? String(f.notes || '').slice(0, 600) : '', page: f?.page || '',
		canApply: !!avail && INSTALL === 'launcher' && !!ROOT,
		howTo: INSTALL === 'docker' ? 'Download the new release, then run: docker compose up -d --build' : INSTALL === 'launcher' ? 'Press Update now, or run: node app/launcher.mjs update' : 'Updated by its owner’s own deploy scripts.',
	};
}

/** Download, verify and unpack the latest release next to this one, then point app/current.txt at it. */
export async function apply() {
	if (INSTALL !== 'launcher' || !ROOT) throw new Error('This install updates another way');
	const f = JSON.parse(kvGet('update_feed', 'null') || 'null') || (await check({ force: true }), JSON.parse(kvGet('update_feed', 'null')));
	if (!verifyFeed(f)) throw new Error('No verified release information');
	if (!newer(f.version, VERSION)) return { version: VERSION, updated: false };
	const url = new URL(f.tarball.url, config().updates.feed);
	if (url.protocol !== 'https:') throw new Error('Release download must use https');
	const r = await fetch(url, { headers: { 'User-Agent': `dnaie-notes/${VERSION}` }, signal: AbortSignal.timeout(300000) });
	if (!r.ok) throw new Error(`Download failed (${r.status})`);
	const buf = Buffer.from(await r.arrayBuffer());
	if (buf.length > 150 * 1024 * 1024) throw new Error('Download too large');
	if (crypto.createHash('sha256').update(buf).digest('hex') !== f.tarball.sha256) throw new Error('Download does not match the signed checksum');
	const app = path.join(ROOT, 'app');
	const tmp = path.join(app, `.incoming-${f.version}-${process.pid}`);
	fs.rmSync(tmp, { recursive: true, force: true });
	try {
		untar(buf, tmp);
		const src = path.join(tmp, 'dnaie-notes', 'app', f.version);
		if (!fs.existsSync(path.join(src, 'server.mjs'))) throw new Error('Release is missing server.mjs');
		const dest = path.join(app, f.version);
		fs.rmSync(dest, { recursive: true, force: true });
		fs.renameSync(src, dest);
		const launcher = path.join(tmp, 'dnaie-notes', 'app', 'launcher.mjs');
		if (fs.existsSync(launcher)) fs.copyFileSync(launcher, path.join(app, 'launcher.mjs'));
		fs.writeFileSync(path.join(app, 'current.txt'), f.version + '\n');
		// Keep this version too (to go back by editing current.txt); remove older ones.
		const keep = new Set([f.version, VERSION]);
		for (const d of fs.readdirSync(app)) if (/^20\d{2}\.\d+\.\d+$/.test(d) && !keep.has(d)) fs.rmSync(path.join(app, d), { recursive: true, force: true });
	} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
	return { version: f.version, updated: true };
}
