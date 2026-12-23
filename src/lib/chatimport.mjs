// SPDX-License-Identifier: Apache-2.0
// Import a ChatGPT or Claude export from Settings: resumable upload in small pieces, conversion in a separate limited process
// (importers/job.mjs), a check of everything it made (importcheck.mjs), then the finished notes move into the owner's private
// ChatGPT or Claude folder. Which of the two it is, the converter finds out from the file.
// Imported files don't count towards the storage limit; they have their own allowance (config imports.maxBytes).
// Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { DATA, VAULT, APP_DIR, SOCKET, config, ownZones, writeConfig } from './config.mjs';
import { cleanPath, httpError, vaultFile } from './util.mjs';
import { NOTICE, frontMatter } from '../importers/notes.mjs';
import { checkStage } from './importcheck.mjs';
import { isTranscript, sourceOf } from './chats.mjs';
import * as quota from './quota.mjs';
import * as idx from './indexer.mjs';
import * as A from './access.mjs';
import * as gitv from './git.mjs';

const DIR = path.join(DATA, 'imports'), CUR = path.join(DIR, 'current'), META = path.join(CUR, 'meta.json'), ZIP = path.join(CUR, 'upload.zip'), STAGE = path.join(CUR, 'stage');
const CHUNK = 4 * 1024 * 1024, DAY = 86400000;
let child = null, busy = false, waiting = null, accessChanged = () => {};
export const onAccessChange = (f) => { accessChanged = f; };
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function write(f, x) { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); const t = f + '.tmp-' + process.pid; fs.writeFileSync(t, JSON.stringify(x), { mode: 0o600 }); fs.renameSync(t, f); }
const set = (x) => { const m = { ...read(META, {}), ...x }; write(META, m); return m; };
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const size = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
const free = () => { try { const s = fs.statfsSync(DATA); return s.bavail * s.bsize; } catch { return Infinity; } };
const mb = (n) => (n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(1) + ' GB' : Math.max(1, Math.round(n / 1048576)) + ' MB');
const limits = () => { const c = config().imports || {}; return { max: Math.max(0, Number(c.maxBytes) || 0), reserve: Math.max(0, Number(c.reserveBytes) || 0) }; };
const room = () => { const { max } = limits(); return max ? Math.max(0, max - quota.imported()) : Infinity; };
const stopped = (m) => m.stage === 'running' && !child && !busy && !waiting;

export function clear() { if (busy) throw httpError(409, 'The import is finishing; wait a moment'); waiting = null; if (child) { child.kill('SIGKILL'); child = null; } unlock(); fs.rmSync(CUR, { recursive: true, force: true }); }
export function status() {
	let m = read(META, null);
	if (m && !child && !busy && !waiting && Date.now() - m.at > DAY && m.stage !== 'done') { clear(); m = null; }
	const { max } = limits();
	return { chunk: CHUNK, max, used: quota.imported(true), job: m && { id: m.id, name: m.name, size: m.size, received: m.stage === 'upload' ? size(ZIP) : m.size, stage: stopped(m) ? 'error' : m.stage, error: stopped(m) ? 'The import was interrupted. Try again; nothing was lost.' : m.error || '', retry: stopped(m) || !!m.retry, progress: m.progress || 0, queued: !!waiting && !child && !busy, result: m.result || null } };
}
export function start({ name, size: n, tz, notice }) {
	n = Number(n); if (!Number.isSafeInteger(n) || n < 100) throw httpError(400, 'Choose the zip file ChatGPT or Claude gave you');
	const m = read(META, null);
	if (m && (child || busy || waiting)) throw httpError(409, 'An import is already running');
	name = String(name || 'export.zip').replace(/[\r\n]/g, ' ').slice(0, 160);
	if (m?.stage === 'upload' && m.name === name && m.size === n) return status();
	if (n > room()) throw httpError(413, `This export is ${mb(n)}; there is ${mb(room())} left for imports here`);
	if (free() - limits().reserve < n * 2.5) throw httpError(507, 'There is not enough free disk space for this import right now');
	try { new Intl.DateTimeFormat('en', { timeZone: String(tz) }); } catch { tz = 'UTC'; }
	clear(); fs.mkdirSync(CUR, { recursive: true, mode: 0o700 }); fs.writeFileSync(ZIP, '', { mode: 0o600 });
	set({ id: crypto.randomBytes(8).toString('hex'), name, size: n, tz: String(tz), notice: notice !== false, stage: 'upload', at: Date.now() });
	return status();
}
let receiving = false;
export async function chunk(req, { id, at }) {
	const m = read(META, null); if (!m || m.id !== id || m.stage !== 'upload') { req.resume(); throw httpError(404, 'That upload is no longer open; start again'); }
	if (receiving) { req.resume(); throw httpError(409, 'Another piece is still arriving'); }
	receiving = true;
	try {
		const have = size(ZIP); at = Number(at);
		if (at !== have) { req.resume(); return { received: have }; }
		let n = 0; const cap = Math.min(CHUNK, m.size - have);
		const guard = new Transform({ transform(b, _, cb) { n += b.length; cb(n > cap ? httpError(413, 'That piece is too big') : null, b); } });
		try { await pipeline(req, guard, fs.createWriteStream(ZIP, { flags: 'r+', start: have })); } catch (e) { fs.truncateSync(ZIP, have); throw e.status ? e : httpError(400, 'The upload was cut off; it continues from the last piece'); }
		return { received: have + n };
	} finally { receiving = false; }
}
// Hosted: one conversion at a time on the whole server (its memory is shared). The lock sits beside the sockets.
const LOCK = SOCKET ? path.join(path.dirname(SOCKET), 'chat-import.lock') : ''; let held = false;
function lock() {
	if (!LOCK || held) return true;
	try { const o = read(LOCK, null); if (o) { let live = true; try { process.kill(o.pid, 0); } catch (e) { live = e.code === 'EPERM'; } if (!live || Date.now() - o.at > 15 * 60000) fs.rmSync(LOCK, { force: true }); } fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx', mode: 0o600 }); held = true; return true; } catch { return false; }
}
function unlock() { if (held) { held = false; fs.rmSync(LOCK, { force: true }); } }

export function finish(id, v) {
	const m = read(META, null); if (!m || m.id !== id) throw httpError(404, 'That upload is no longer open; start again');
	if (child || busy || waiting) return status();
	if (m.stage !== 'upload' && !m.retry && !stopped(m)) throw httpError(409, 'Nothing to import');
	if (size(ZIP) !== m.size) throw httpError(409, 'The upload is not complete yet');
	set({ stage: 'running', progress: 0, error: '', retry: false }); waiting = id; run(id, v); return status();
}
function fail(error, retry = false) { waiting = null; unlock(); fs.rmSync(STAGE, { recursive: true, force: true }); if (!retry) fs.rmSync(ZIP, { force: true }); if (fs.existsSync(META)) set({ stage: 'error', error, retry }); }
function run(id, v) {
	if (waiting !== id) return; let maxKept = 0;
	if (!lock()) { set({ stage: 'running', progress: 0 }); setTimeout(() => run(id, v), 3000).unref(); return; }
	try {
		const m = read(META, {}); fs.rmSync(STAGE, { recursive: true, force: true }); fs.mkdirSync(STAGE, { mode: 0o700 });
		const kept = Math.min(room(), Math.max(0, free() - limits().reserve));
		maxKept = Number.isFinite(kept) ? Math.max(1, kept) : 0;
		const o = { tz: m.tz, notice: m.notice, maxFile: 100 * 1048576, maxUnpacked: 8 * 1024 ** 3, maxKept };
		child = spawn(process.execPath, ['--permission', `--allow-fs-read=${APP_DIR}`, `--allow-fs-read=${CUR}`, `--allow-fs-write=${STAGE}`, '--max-old-space-size=256', '--disable-warning=ExperimentalWarning', path.join(APP_DIR, 'importers', 'job.mjs'), ZIP, STAGE, JSON.stringify(o)],
			{ cwd: APP_DIR, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, LANG: 'C.UTF-8', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) } });
	} catch { child = null; return fail('The converter could not start', true); }
	const c = child; let buf = '', done = null, err = ''; const timer = setTimeout(() => c.kill('SIGKILL'), 10 * 60000);
	c.stdout.setEncoding('utf8'); c.stdout.on('data', (d) => {
		buf += d; if (buf.length > 16 * 1048576) { c.kill('SIGKILL'); buf = ''; return; } const l = buf.split('\n'); buf = l.pop();
		for (const x of l) { try { const j = JSON.parse(x); if (j.done) done = j.done; else if (j.error) err = String(j.error).slice(0, 200); else if (j.progress && child === c) set({ progress: Math.min(99, Math.max(0, Math.round(Number(j.progress)) || 0)) }); } catch { /* not ours */ } }
	});
	c.on('error', () => { err = 'The converter could not start'; });
	c.on('close', async (code) => {
		clearTimeout(timer); if (child !== c) return; child = null;
		if (!done || code) return fail(err || 'The converter ran out of memory or time. A self-hosted dnaie_md can import bigger exports.');
		busy = true;
		try { const result = await install(checkStage(STAGE, done, { max: maxKept }), v); fs.rmSync(ZIP, { force: true }); fs.rmSync(STAGE, { recursive: true, force: true }); set({ stage: 'done', progress: 100, result, at: Date.now() }); } catch (e) { console.error('chat import:', e.stack || e.message); busy = false; return e.code === 'UNSAFE' ? fail(e.message + '. Nothing was imported') : fail('The notes could not be put in place', true); }
		busy = false; waiting = null; unlock();
	});
}
function move(from, to) { fs.mkdirSync(path.dirname(to), { recursive: true }); try { fs.renameSync(from, to); } catch (e) { if (e.code !== 'EXDEV') throw e; fs.copyFileSync(from, to); fs.unlinkSync(from); } }
const esc = (s) => s.replace(/[[\]|#*_<>`\\]/g, ' ').replace(/\s+/g, ' ').trim() || 'Untitled';

/** The notes that come with an import, by name. They say how to use it and are replaced by the next one, unless edited here. */
function extras(kind, rows, done, notice, older) {
	const S = kind.label, head = (title) => frontMatter({ title, type: 'index', tags: [kind.tag] }) + '\n' + (notice ? NOTICE + '\n' : '');
	const years = Map.groupBy([...rows, ...older], (c) => c.year); let list = head(kind.list) + `# ${kind.list}\n\n${rows.length} chats in the last import.\n`;
	for (const [y, cs] of [...years].sort((a, b) => (a[0] < b[0] ? 1 : -1))) list += `\n## ${y}\n` + (kind.key === 'chatgpt' ? cs : cs.sort((a, b) => (a.created < b.created ? -1 : 1))).reverse().map((c) => `- ${c.created.slice(0, 10)} · [[${c.stem}|${esc(c.title)}]]${c.messages ? ` · ${c.messages} messages` : ''}\n`).join('');
	if (done.missingNames.length) { const st = new Map(rows.map((c) => [c.id, c.stem])); list += `\n## Files missing from the export\n${S === 'Claude' ? 'Claude does not put the files you uploaded in its export' : 'ChatGPT mentions these in a chat but left them out of the export'}.\n` + done.missingNames.map((x) => `- ${esc(x.name) === 'Untitled' ? 'Unnamed file' : esc(x.name)} · [[${st.get(x.chat) || kind.list}]]\n`).join(''); }
	if (done.skipped.length) list += '\n## Chats that were not imported\n' + done.skipped.map((x) => `- ${esc(x.title)} · ${x.why === 'big' ? 'too big for the importer' : 'could not be read'}\n`).join('');
	const guide = fs.readFileSync(path.join(APP_DIR, 'importers', 'guide.md'), 'utf8');
	return {
		[kind.list]: list,
		[kind.sort]: head(kind.sort) + (kind.key === 'chatgpt' ? guide : guide.replaceAll('ChatGPT', S).replaceAll('the note Sort with AI', `the note ${kind.sort}`).replaceAll('[[Chats]]', `[[${kind.list}]]`)),
		[kind.about]: head(kind.about) + `# ${kind.about}\n\nYour ${S} chats, brought in by dnaie_md. Every message is here, including edited and regenerated versions.\n\n- [[${kind.list}]]: every chat by date, and files ${S} left out of the export\n- [[${kind.sort}]]: how to have an AI agent group and summarise them, if you want that\n\n**Good to know**\n- Only you can see this folder. AI agents you connected with access to it can read it too.\n- Nothing is masked: passwords or keys you typed into a chat are in its note. Replace any that still work.\n- ${S}'s answers have not been checked.\n${kind.key === 'claude' ? '- Thinking, tool use and pasted files are in the notes too. The Chats view folds them.\n' : ''}- These files don't count towards your storage limit. Edits you make to them do.\n- You can import a newer export at any time. Chats you changed here stay as you left them.\n`,
	};
}
/** checked: what importcheck.mjs passed. Nothing else from the converter is used. */
async function install({ kind, rows, attachments, done }, v) {
	const m = read(META, {}); const zone = ownZones(v.uid)[0]; const base = (zone ? zone + '/' : '') + kind.folder; const abs = (r) => path.join(VAULT, r);
	// Private before anything lands: hidden from everyone else in the workspace.
	if (zone) { const p = A.getPrefs(v.uid); A.setPrefs(v.uid, { ...p, sections: { ...p.sections, [kind.folder]: 'hidden' } }); } else if (!A.privateFolders().includes(base)) writeConfig({ privateFolders: [...A.privateFolders(), base] });
	accessChanged();
	return quota.serial(async () => {
		idx.update();
		const led = quota.ledger(); const files = { ...led.files }; const have = new Map();
		for (const e of idx.all().values()) if (isTranscript(e) && sourceOf(e) === kind.label) { const k = String(e.fm.chat_id); if (!have.has(k)) have.set(k, []); have.get(k).push(e); }
		// A file of ours that nobody changed may be replaced; anything else with that name stays.
		const ours = (r) => !fs.existsSync(abs(r)) || files[path.posix.basename(r)]?.h === hash(fs.readFileSync(abs(r)));
		const moves = [], drop = [], out = { ...done, source: kind.label, list: kind.list, sort: kind.sort, added: 0, updated: 0, same: 0, kept: 0, folder: base }; const inRows = new Set(rows.map((c) => c.id));
		for (const c of rows) {
			const old = (have.get(c.id) || []).map((e) => e.path); const from = (n) => path.join(STAGE, 'Transcripts', c.year, n); let dir = `${base}/Transcripts/${c.year}`; const spot = new Map(old.map((p) => [path.posix.basename(p), p]));
			if (old.length) {
				const now = new Map(old.map((p) => [path.posix.basename(p), hash(fs.readFileSync(abs(p)))]));
				if (c.files.length === old.length && c.files.every((n) => now.get(n) === hash(fs.readFileSync(from(n))))) { out.same++; continue; }
				// Edited here since the import (or brought in some other way): the person's version stays.
				if (![...now].every(([n, h]) => files[n]?.h === h)) { out.kept++; continue; }
				dir = path.posix.dirname(old[0]);
			}
			const to = c.files.map((n) => [from(n), spot.get(n) || `${dir}/${n}`]); if (!to.every(([, r]) => ours(r))) { out.kept++; continue; }
			if (old.length) { drop.push(...old); out.updated++; } else out.added++; moves.push(...to);
		}
		const here = new Set(idx.attachmentPaths().map((p) => path.posix.basename(p))); for (const n of attachments) if (!here.has(n) && !fs.existsSync(abs(`${base}/Attachments/${n}`))) moves.push([path.join(STAGE, 'Attachments', n), `${base}/Attachments/${n}`]);
		// Claude can send an export in several zips: chats from an earlier one stay in the list.
		const older = kind.key === 'claude' ? [...have].filter(([id]) => !inRows.has(id)).map(([, es]) => es.find((e) => e.fm.part === 1) || es[0]).map((e) => { const created = String(e.fm.created || 'no time'); return { created, year: /^\d{4}/.exec(created)?.[0] || 'Undated', stem: path.posix.basename(e.path, '.md'), title: String(e.fm.title || e.title) }; }) : [];
		for (const [n, text] of Object.entries(extras(kind, rows, done, m.notice, older))) { const r = `${base}/${n}.md`, f = path.join(STAGE, 'new-' + n); if (!ours(r)) continue; fs.writeFileSync(f, text); moves.push([f, r]); }
		// Last look before anything is written: every place must be inside the notes folder, with no link on the way there.
		for (const r of [...drop, ...moves.map(([, r]) => r)]) if (!r || cleanPath(r) !== r || !vaultFile(r)) throw Object.assign(new Error('The import would write outside its folder'), { code: 'UNSAFE' });
		// The ledger is written first: if this stops half way, running it again picks up where it was.
		for (const [f, r] of moves) files[path.posix.basename(r)] = { s: size(f), h: hash(fs.readFileSync(f)) };
		quota.saveLedger({ ...led, files });
		for (const p of drop) fs.rmSync(abs(p), { force: true }); for (const [f, r] of moves) move(f, abs(r));
		const g0 = quota.gitSize(); await gitv.commit([...new Set([...drop, ...moves.map(([, r]) => r).filter((r) => r.endsWith('.md'))])], `Import ${kind.label} chats (${out.added} new, ${out.updated} updated)`, v);
		quota.saveLedger({ ...quota.ledger(), git: (led.git || 0) + Math.max(0, quota.gitSize() - g0) }); quota.recount(); idx.update(); delete out.missingNames; return out;
	});
}
