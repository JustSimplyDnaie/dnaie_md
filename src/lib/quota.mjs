// SPDX-License-Identifier: Apache-2.0
// Storage limit for the notes folder (config quotaBytes; the hosted service sets 100 MB per workspace).
// Usage = every file in the vault, git history included. Checks and writes are serialised, so parallel
// requests cannot both slip under the limit. Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import { VAULT, config } from './config.mjs';
import { httpError } from './util.mjs';

let cache = { at: 0, bytes: 0 };
function du(dir) {
	let n = 0; const stack = [dir];
	while (stack.length) {
		const d = stack.pop();
		let list; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
		for (const e of list) {
			const p = path.join(d, e.name);
			if (e.isSymbolicLink()) continue;
			if (e.isDirectory()) stack.push(p);
			else if (e.isFile()) { try { n += fs.statSync(p).size; } catch { /* gone */ } }
		}
	}
	return n;
}
export const limit = () => Math.max(0, Number(config().quotaBytes) || 0);
/** Bytes used (recounted at most every 30 s, or now with force). */
export function usage(force = false) {
	if (force || Date.now() - cache.at > 30000) cache = { at: Date.now(), bytes: du(VAULT) };
	return cache.bytes;
}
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
