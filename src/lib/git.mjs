// SPDX-License-Identifier: Apache-2.0
// Optional history: with config history 'git' the vault is a git repository and every save is a commit;
// history and diffs come from git. With 'off' (or no git on this computer) saves just write files.
// Code by JustSimplyDnaie (https://dnaie.com).
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { VAULT, config } from './config.mjs';

let gitFound = null;
export function gitAvailable() {
	if (gitFound === null) { try { execFileSync('git', ['--version'], { stdio: 'ignore', timeout: 5000 }); gitFound = true; } catch { gitFound = false; } }
	return gitFound;
}
/** Is history on for this process? (Decided at start; changing it needs a restart.) */
let historyOn = null;
export function enabled() {
	if (historyOn === null) historyOn = config().history === 'git' && gitAvailable();
	return historyOn;
}
const host = () => { try { return new URL(config().baseUrl).hostname || 'localhost'; } catch { return 'localhost'; } };

function git(args, { input, allowFail = false } = {}) {
	return new Promise((resolve, reject) => {
		const p = execFile('git', ['-C', VAULT, '-c', 'core.quotepath=off', ...args], { maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }, (err, stdout, stderr) => {
			if (err && !allowFail) reject(Object.assign(new Error((stderr || err.message).trim().split('\n').pop()), { stderr })); else resolve(stdout);
		});
		if (input !== undefined) { p.stdin.end(input); }
	});
}

// One git writer at a time inside this process; retry if the sync job holds the index lock.
let chain = Promise.resolve();
function serial(fn) {
	const run = chain.then(fn, fn);
	chain = run.catch(() => {});
	return run;
}
async function withLockRetry(fn) {
	for (let i = 0; ; i++) {
		try { return await fn(); } catch (e) {
			if (i < 20 && /index\.lock|could not lock/i.test(String(e.stderr || e.message))) { await new Promise((r) => setTimeout(r, 500)); continue; }
			throw e;
		}
	}
}

export async function ensureRepo() {
	if (!enabled()) return false;
	fs.mkdirSync(VAULT, { recursive: true });
	if (!fs.existsSync(path.join(VAULT, '.git'))) {
		await git(['init', '-q', '-b', 'main']);
		await git(['config', 'user.name', 'dnaie_md']);
		await git(['config', 'user.email', `notes@${host()}`]);
		return 'created';
	}
	return true;
}

const authorOf = (who) => `${String(who.name || 'Someone').replace(/[<>\n]/g, '').slice(0, 60) || 'Someone'} <${String(who.uid || 'notes').replace(/[^A-Za-z0-9.#:_-]/g, '').replace(/[#:]/g, '-').slice(0, 60)}@${host()}>`;

/** Commit the given vault paths (added, changed or deleted). */
export function commit(paths, message, who, { foldWithinMs = 0, foldSubject = '' } = {}) {
	if (!enabled()) return Promise.resolve(null);
	return serial(() => withLockRetry(async () => {
		// A path that is neither on disk nor tracked (e.g. a file deleted before it was ever committed) would make
		// git refuse the whole pathspec, so leave such paths out.
		const tracked = new Set((await git(['ls-files', '-z', '--', ...paths])).split('\0').filter(Boolean));
		paths = paths.filter((p) => tracked.has(p) || fs.existsSync(path.join(VAULT, p)));
		if (!paths.length) return null;
		await git(['add', '-A', '--', ...paths]);
		const st = await git(['status', '--porcelain', '--', ...paths]);
		if (!st.trim()) return null;
		// Fold into the last version when it is this person's edit of exactly these paths, recent, with the same message
		// (autosave while typing), so history has one version per editing session instead of one per pause.
		if (foldWithinMs > 0 && paths.length === 1) {
			const last = await git(['log', '-1', '--format=%an <%ae>%x09%at%x09%s', '--name-only'], { allowFail: true });
			const [head = '', ...files] = last.split('\n').filter((l) => l.trim());
			const [au, at, subj] = head.split('\t');
			const count = Number((await git(['rev-list', '--count', 'HEAD'], { allowFail: true })).trim()) || 0;
			if (count > 1 && au === authorOf(who) && subj === String(foldSubject || message).slice(0, 200) && Date.now() - Number(at) * 1000 < foldWithinMs && files.length === 1 && files[0] === paths[0]) {
				await git(['commit', '-q', '--amend', '--no-edit', '--author', authorOf(who), '--', ...paths]);
				return (await git(['rev-parse', 'HEAD'])).trim();
			}
		}
		await git(['commit', '-q', '--author', authorOf(who), '-m', String(message).slice(0, 200), '--', ...paths]);
		return (await git(['rev-parse', 'HEAD'])).trim();
	}));
}

/** Commit everything changed outside the app (config commitExternal). */
export function commitOutside() {
	if (!enabled()) return Promise.resolve(null);
	return serial(() => withLockRetry(async () => {
		const st = await git(['status', '--porcelain']);
		if (!st.trim()) return null;
		await git(['add', '-A']);
		await git(['commit', '-q', '--author', `Outside dnaie_md <outside@${host()}>`, '-m', 'Changes made outside dnaie_md']);
		return (await git(['rev-parse', 'HEAD'])).trim();
	}));
}

/** Start the history again from the files as they are now (frees the space old versions use). */
export function reset(who) {
	if (!enabled()) return Promise.resolve(null);
	return serial(async () => {
		fs.rmSync(path.join(VAULT, '.git'), { recursive: true, force: true });
		await ensureRepo();
		await git(['add', '-A']);
		await git(['commit', '-q', '--allow-empty', '--author', authorOf(who), '-m', 'History cleared; this is how everything looked then']);
		return (await git(['rev-parse', 'HEAD'])).trim();
	});
}

export async function head() {
	if (!enabled()) return '';
	try { return fs.readFileSync(path.join(VAULT, '.git/refs/heads/main'), 'utf8').trim(); } catch { return ''; }
}

const REV = /^[0-9a-f]{7,40}$/;

/** History of one note (follows moves). paths: also where the note was at each version ({ status, path, from }). */
export async function log(p, limit = 50, { paths = false } = {}) {
	if (!enabled()) return [];
	const out = await git(['log', '--follow', `-n${Math.min(200, limit)}`, '--format=%x1e%H%x09%an%x09%at%x09%s', ...(paths ? ['--name-status', '-M'] : []), '--', p], { allowFail: true });
	return out.split('\x1e').filter((r) => r.trim()).map((rec) => {
		const lines = rec.split('\n');
		const [rev, author, at, subject] = lines[0].split('\t');
		const o = { rev, author, at: Number(at) * 1000, subject };
		if (paths) {
			const st = lines.slice(1).find((l) => /^[ACDMRT]\d*\t/.test(l));
			if (st) { const f = st.split('\t'); o.status = f[0][0]; o.path = f[f.length - 1]; if (o.status === 'R' || o.status === 'C') o.from = f[1]; }
		}
		return o;
	});
}

export async function diff(p, rev) {
	if (!REV.test(rev)) throw Object.assign(new Error('bad revision'), { status: 400 });
	return git(['show', '--format=', '--no-color', '--no-ext-diff', '-M', rev, '--', p], { allowFail: true });
}

export async function show(p, rev) {
	if (!REV.test(rev)) throw Object.assign(new Error('bad revision'), { status: 400 });
	return git(['show', `${rev}:${p}`]);
}

/** Recently deleted files (Trash): the newest deletion of each path within `days`. Moves are not deletions (-M).
 *  [{ path, rev (the deleting commit), at, author }] newest first. */
export async function deleted(days = 30, limit = 400) {
	if (!enabled()) return [];
	const out = await git(['log', '-M', '--diff-filter=D', '--name-only', `-n${limit}`, `--since=${Math.max(1, days)}.days.ago`, '--format=%x1e%H%x09%an%x09%at'], { allowFail: true });
	const seen = new Set(), items = [];
	for (const rec of out.split('\x1e')) {
		const lines = rec.split('\n').filter((l) => l.trim());
		if (!lines.length) continue;
		const [rev, author, at] = lines[0].split('\t');
		for (const p of lines.slice(1)) { if (seen.has(p)) continue; seen.add(p); items.push({ path: p, rev, at: Number(at) * 1000, author }); }
	}
	return items;
}

/** A file's bytes as they were just before commit `rev` (for restoring deleted files). */
export function before(p, rev) {
	if (!REV.test(rev)) return Promise.reject(Object.assign(new Error('bad revision'), { status: 400 }));
	return new Promise((resolve, reject) => {
		execFile('git', ['-C', VAULT, 'show', `${rev}^:${p}`], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } },
			(err, stdout) => (err ? reject(Object.assign(new Error('That version is not in the history'), { status: 404 })) : resolve(stdout)));
	});
}
