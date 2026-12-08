#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// dnaie Notes admin (run as the user that runs dnaie Notes, with NOTES_DATA pointing at its data folder). Secrets are written to files (600), never printed.
//   node admin.mjs token create --name NAME [--read Notes/,Team/] [--personal Personal|Personal/Sub] [--write Team/] [--import dnai-e] [--days N] [--pickup HOURS] --out FILE
//   node admin.mjs token list | token revoke ID
//   node admin.mjs session create --uid UID [--name N] [--hours 1] --out FILE   (test sessions; note "test")
//   node admin.mjs session list | session end-tests | session end-all
//   node admin.mjs reindex
// Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import { config, ensureDirs } from './lib/config.mjs';
import { open } from './lib/db.mjs';
import * as auth from './lib/auth.mjs';
import * as idx from './lib/indexer.mjs';

ensureDirs();
const [, , what, verb, ...rest] = process.argv;
const opt = (k, d) => { const i = rest.indexOf('--' + k); return i >= 0 ? rest[i + 1] : d; };
const out = (file, value) => {
	if (!file) { console.error('--out FILE is required (secrets are never printed)'); process.exit(2); }
	fs.writeFileSync(file, value + '\n', { mode: 0o600 });
	fs.chmodSync(file, 0o600);
};

if (what === 'token' && verb === 'create') {
	// --read omitted = everything outside Personal ([""]); --read "" = nothing; otherwise a comma list of folders.
	const list = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean);
	const t = auth.createToken({
		name: opt('name', 'agent'), owner: opt('owner', config().owner),
		read: opt('read') === undefined ? [''] : list(opt('read')), personal: list(opt('personal')), write: list(opt('write')), imports: list(opt('import')), days: Number(opt('days', 0)),
	});
	if (opt('pickup')) {
		// Hand-over without the token in any message: the file gets a one-time pickup code instead.
		out(opt('out'), auth.createPickup(t.token, Number(opt('pickup')) || 24));
		console.log(`token ${t.id} created, scopes ${JSON.stringify(t.scopes)}; one-time pickup code (${Number(opt('pickup')) || 24} h) written to ${opt('out')}`);
	} else {
		out(opt('out'), t.token);
		console.log(`token ${t.id} created, scopes ${JSON.stringify(t.scopes)}, secret written to ${opt('out')}`);
	}
} else if (what === 'token' && verb === 'list') {
	for (const t of auth.listTokens()) console.log(t.id, t.revoked ? 'REVOKED' : 'active', JSON.stringify(t.name), JSON.stringify(t.scopes), 'last used', t.last_used ? new Date(t.last_used).toISOString() : 'never');
} else if (what === 'token' && verb === 'revoke') {
	console.log('revoked', auth.revokeToken(rest[0]));
} else if (what === 'session' && verb === 'create') {
	const s = auth.createSession({ uid: opt('uid', config().owner), name: opt('name', 'Test session'), roles: [], note: 'test', hours: Number(opt('hours', 1)) });
	out(opt('out'), s.token);
	console.log(`test session for ${opt('uid', config().owner)} written to ${opt('out')} (${opt('hours', 1)} h)`);
} else if (what === 'session' && verb === 'list') {
	for (const s of open().prepare('SELECT uid, name, note, created, seen, expires FROM sessions').all()) console.log(s.uid, JSON.stringify(s.name), s.note || 'sign-in', new Date(s.created).toISOString(), 'expires', new Date(s.expires).toISOString());
} else if (what === 'session' && verb === 'end-tests') {
	console.log('ended', open().prepare("DELETE FROM sessions WHERE note = 'test'").run().changes, 'test session(s)');
} else if (what === 'session' && verb === 'end-all') {
	console.log('ended', open().prepare('DELETE FROM sessions').run().changes, 'session(s)');
} else if (what === 'reindex') {
	console.log('changed', idx.update(), 'entries;', idx.all().size, 'in the index');
} else {
	console.log(fs.readFileSync(new URL(import.meta.url)).toString().split('\n').slice(1, 8).join('\n'));
	process.exit(what ? 2 : 0);
}
