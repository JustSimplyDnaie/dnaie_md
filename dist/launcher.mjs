#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// dnaie Notes launcher (download / installer layout). Code by JustSimplyDnaie (https://dnaie.com).
//
//   <root>/app/launcher.mjs      this file
//   <root>/app/current.txt       the version to run, e.g. 2026.12.4
//   <root>/app/<version>/        the app (server.mjs, lib/, public/, node_modules/)
//   <root>/data/                 settings, index, secrets (yours; updates never touch it)
//
//   node app/launcher.mjs            run it (restarts after setup and updates)
//   node app/launcher.mjs update     download, verify and install the newest release, then exit
//   node app/launcher.mjs version    print the version that would run
//   node app/launcher.mjs setup-link print the first-run setup link again
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(APP);
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) { console.error(`dnaie Notes needs Node.js 22.13 or newer (24 LTS recommended); this is ${process.version}.`); process.exit(1); }

const env = { ...process.env, NOTES_ROOT: ROOT, NODE_ENV: 'production' };
if (!env.NOTES_INSTALL) env.NOTES_INSTALL = 'launcher';
Object.assign(process.env, env);
const current = () => fs.readFileSync(path.join(APP, 'current.txt'), 'utf8').trim();
const appDir = () => path.join(APP, current());
const cmd = process.argv[2] || '';

if (cmd === 'version') { console.log(current()); process.exit(0); }
if (cmd === 'setup-link') {
	const c = (() => { try { return JSON.parse(fs.readFileSync(path.join(env.NOTES_DATA || path.join(ROOT, 'data'), 'config.json'), 'utf8')); } catch { return {}; } })();
	let code = ''; try { code = fs.readFileSync(path.join(env.NOTES_DATA || path.join(ROOT, 'data'), 'setup-code'), 'utf8').trim(); } catch { /* none */ }
	if (c.owner || !code) { console.log('This install is already set up (or has not started yet).'); process.exit(0); }
	console.log(`${(c.baseUrl || `http://localhost:${c.listen?.port || process.env.NOTES_PORT || 8137}`).replace(/\/+$/, '')}/setup?code=${code}`);
	process.exit(0);
}
if (cmd === 'update') {
	const upd = await import(pathToFileURL(path.join(appDir(), 'lib', 'update.mjs')).href);
	try { const r = await upd.apply(); console.log(r.updated ? `Updated to ${r.version}. Restart dnaie Notes to use it.` : `Already up to date (${r.version}).`); process.exit(0); } catch (e) { console.error('Update failed:', e.message); process.exit(1); }
}
if (cmd) { console.error('Unknown command. Use: update | version | setup-link'); process.exit(2); }

let child = null, stopping = false, crashes = [];
function run() {
	const dir = appDir();
	child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(dir, 'server.mjs')], { cwd: dir, env, stdio: 'inherit' });
	child.on('exit', (code, sig) => {
		child = null;
		if (stopping) process.exit(0);
		if (code === 75) { console.log('dnaie Notes: restarting…'); return setTimeout(run, 500); }
		if (code === 0 || code === 3) process.exit(code);
		crashes = crashes.filter((t) => Date.now() - t < 60000); crashes.push(Date.now());
		if (crashes.length > 5) { console.error('dnaie Notes keeps stopping; giving up. See the messages above.'); process.exit(1); }
		console.error(`dnaie Notes stopped (${sig || code}); starting again in 3 s…`);
		setTimeout(run, 3000);
	});
}
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stopping = true; if (child) child.kill('SIGTERM'); else process.exit(0); });
run();
