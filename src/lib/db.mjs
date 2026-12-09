// SPDX-License-Identifier: Apache-2.0
// SQLite (node:sqlite, FTS5): index, sessions, tokens, preferences, members, invites, local accounts. Code by JustSimplyDnaie (https://dnaie.com).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './config.mjs';

let db = null;

export function open() {
	if (db) return db;
	fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
	const file = path.join(DATA, 'notes.db');
	db = new DatabaseSync(file);
	try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
	db.exec(`
	PRAGMA journal_mode = WAL;
	PRAGMA synchronous = NORMAL;
	PRAGMA foreign_keys = ON;
	CREATE TABLE IF NOT EXISTS entries (
		path TEXT PRIMARY KEY,         -- vault-relative path (virtual for listed-only and locked items)
		kind TEXT NOT NULL,            -- note | text | file | locked
		is_dir INTEGER NOT NULL DEFAULT 0,
		title TEXT NOT NULL,
		size INTEGER NOT NULL DEFAULT 0,
		mtime INTEGER NOT NULL DEFAULT 0,  -- ms
		hash TEXT NOT NULL DEFAULT '',
		fm TEXT NOT NULL DEFAULT '{}',     -- front-matter JSON
		tags TEXT NOT NULL DEFAULT '[]',
		origin TEXT NOT NULL DEFAULT '',   -- host:/original/path for collected items
		meta TEXT NOT NULL DEFAULT '{}'    -- count (locked folders), redactions, ...
	);
	CREATE INDEX IF NOT EXISTS entries_mtime ON entries(mtime);
	CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(path UNINDEXED, title, body, tags, tokenize = 'porter unicode61 remove_diacritics 2');
	CREATE TABLE IF NOT EXISTS links (
		src TEXT NOT NULL, dst TEXT, raw TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'wiki'
	);
	CREATE INDEX IF NOT EXISTS links_src ON links(src);
	CREATE INDEX IF NOT EXISTS links_dst ON links(dst);
	CREATE TABLE IF NOT EXISTS sessions (
		id TEXT PRIMARY KEY,           -- sha256 of the cookie value
		uid TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
		roles TEXT NOT NULL DEFAULT '[]', hub_sid TEXT NOT NULL DEFAULT '', csrf TEXT NOT NULL,
		created INTEGER NOT NULL, seen INTEGER NOT NULL, expires INTEGER NOT NULL, note TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX IF NOT EXISTS sessions_uid ON sessions(uid);
	CREATE TABLE IF NOT EXISTS logins (
		state TEXT PRIMARY KEY, verifier TEXT NOT NULL, nonce TEXT NOT NULL, next TEXT NOT NULL, created INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS tokens (
		id TEXT PRIMARY KEY,           -- short public id (shown in lists)
		hash TEXT NOT NULL UNIQUE,     -- sha256 of the secret
		name TEXT NOT NULL, owner TEXT NOT NULL,
		scopes TEXT NOT NULL,          -- JSON { read: [prefixes], personal: [zone roots], import: [sources] }
		created INTEGER NOT NULL, expires INTEGER NOT NULL DEFAULT 0, last_used INTEGER NOT NULL DEFAULT 0, revoked INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE IF NOT EXISTS prefs ( uid TEXT PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}', updated INTEGER NOT NULL );
	CREATE TABLE IF NOT EXISTS seen_jti ( jti TEXT PRIMARY KEY, exp INTEGER NOT NULL );
	CREATE TABLE IF NOT EXISTS kv ( k TEXT PRIMARY KEY, v TEXT NOT NULL );
	CREATE TABLE IF NOT EXISTS members (
		uid TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL, added INTEGER NOT NULL, added_by TEXT NOT NULL DEFAULT '', seen INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE IF NOT EXISTS local_users (
		uid TEXT PRIMARY KEY,          -- local:<username in lower case>
		username TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL, last_login INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE IF NOT EXISTS invites (
		id TEXT PRIMARY KEY,           -- short public id
		hash TEXT NOT NULL UNIQUE,     -- sha256 of the invite code
		role TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, expires INTEGER NOT NULL,
		created_by TEXT NOT NULL, used_by TEXT NOT NULL DEFAULT '', used_at INTEGER NOT NULL DEFAULT 0
	);
	`);
	// 2026.12.4: a sign-in can carry an invite or the setup claim.
	for (const col of ['invite', 'purpose']) {
		try { db.exec(`ALTER TABLE logins ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`); } catch { /* already there */ }
	}
	// 2026.12.13: members of a shared workspace can have folder rules (JSON { rules, def }; '' = none).
	try { db.exec("ALTER TABLE members ADD COLUMN rules TEXT NOT NULL DEFAULT ''"); } catch { /* already there */ }
	// 2026.12.14: when a token was revoked (stamped the first time it is seen revoked; pruned 30 days later).
	try { db.exec('ALTER TABLE tokens ADD COLUMN revoked_at INTEGER NOT NULL DEFAULT 0'); } catch { /* already there */ }
	return db;
}

export function kvGet(k, d = '') {
	const r = open().prepare('SELECT v FROM kv WHERE k = ?').get(k);
	return r ? r.v : d;
}
export function kvSet(k, v) {
	open().prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v));
}

export function tx(fn) {
	const d = open();
	d.exec('BEGIN');
	try { const r = fn(d); d.exec('COMMIT'); return r; } catch (e) { d.exec('ROLLBACK'); throw e; }
}
