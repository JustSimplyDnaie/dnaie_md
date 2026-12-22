// SPDX-License-Identifier: Apache-2.0
// Storage limit for the notes folder (config quotaBytes; the hosted service sets 100 MB per workspace).
// Usage = every file in the vault, git history included. Checks and writes are serialised, so parallel
// requests cannot both slip under the limit. Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import { DATA, VAULT, config } from './config.mjs';
import { httpError } from './util.mjs';

let cache = { at: 0, bytes: 0, imported: 0 };
// Files brought in by an import (lib/chatimport.mjs) don't count. The list lives outside the notes folder, so it can't be
// edited from a note; each name counts once, up to its imported size, wherever the file is moved to.
const LEDGER = path.join(DATA, 'imports', 'ledger.json');
export function ledger() { try { const l = JSON.parse(fs.readFileSync(LEDGER, 'utf8')); return { files: {}, git: 0, ...l }; } catch { return { files: {}, git: 0 }; } }
export function saveLedger(l) { fs.mkdirSync(path.dirname(LEDGER), { recursive: true, mode: 0o700 }); const t = LEDGER + '.tmp-' + process.pid; fs.writeFileSync(t, JSON.stringify(l), { mode: 0o600 }); fs.renameSync(t, LEDGER); }
export const gitSize = () => du(path.join(VAULT, '.git'));
function du(dir, seen) {
	let n = 0; const stack = [dir];
	while (stack.length) {
		const d = stack.pop();
		let list; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
		for (const e of list) {
			const p = path.join(d, e.name);
			if (e.isSymbolicLink()) continue;
			if (e.isDirectory()) stack.push(p);
			else if (e.isFile()) { try { const s = fs.statSync(p).size; n += s; seen?.(e.name, s); } catch { /* gone */ } }
		}
	}
	return n;
}
export const limit = () => Math.max(0, Number(config().quotaBytes) || 0);
/** Bytes used (recounted at most every 30 s, or now with force). */
export function usage(force = false) {
	if (force || Date.now() - cache.at > 30000) {
		const l = ledger(), left = new Map(Object.entries(l.files)); let free = 0;
		const all = du(VAULT, (name, s) => { const f = left.get(name); if (f) { left.delete(name); free += Math.min(s, Number(f.s) || 0); } });
		const git = l.git ? Math.min(l.git, gitSize()) : 0;
		cache = { at: Date.now(), bytes: Math.max(0, all - free - git), imported: free };
	}
	return cache.bytes;
}
/** Bytes of imported files still here (what an import allowance is measured against). */
export function imported(force = false) { usage(force); return cache.imported; }
const mb = (n) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;
/** Throws 507 if writing `extra` more bytes would go over the limit. */
export function checkRoom(extra = 0) {
	const q = limit(); if (!q) return;
	const u = usage();
	if (u + extra > q) throw Object.assign(httpError(507, `This workspace is full (${mb(u)} of ${mb(q)} used). Delete notes or images, or clear the history in Settings, to make room.`), { extra: { quota: q, used: u } });
}
/** Count a write straight away (the file plus about as much again for its history copy). */
export function added(bytes) { if (cache.at) cache.bytes += Math.max(0, bytes) * 2; }
export function recount() { cache.at = 0; }

let chain = Promise.resolve();
/** Run fn with no other quota-checked write in between. */
export function serial(fn) { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; }
