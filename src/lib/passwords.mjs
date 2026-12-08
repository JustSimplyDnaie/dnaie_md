// SPDX-License-Identifier: Apache-2.0
// Local accounts (auth.mode 'local'): scrypt password hashes, kept in this install's database.
// Format: scrypt$N$r$p$salt$hash (base64url). Code by JustSimplyDnaie (https://dnaie.com).
import crypto from 'node:crypto';
import { open } from './db.mjs';

const N = 32768, R = 8, P = 1, LEN = 32;
const scrypt = (pw, salt, n, r, p) => new Promise((resolve, reject) => crypto.scrypt(String(pw).normalize('NFKC'), salt, LEN, { N: n, r, p, maxmem: 128 * n * r * 2 }, (e, k) => (e ? reject(e) : resolve(k))));

export async function hashPassword(pw) {
	const salt = crypto.randomBytes(16);
	return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${(await scrypt(pw, salt, N, R, P)).toString('base64url')}`;
}
export async function checkPassword(pw, stored) {
	const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/.exec(String(stored || ''));
	if (!m) { await scrypt(pw, 'x', N, R, P); return false; } // same work either way
	const k = await scrypt(pw, Buffer.from(m[4], 'base64url'), Number(m[1]), Number(m[2]), Number(m[3]));
	const want = Buffer.from(m[5], 'base64url');
	return k.length === want.length && crypto.timingSafeEqual(k, want);
}

export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/;
export function passwordProblem(pw, username = '') {
	pw = String(pw || '');
	if (pw.length < 10) return 'Use at least 10 characters.';
	if (pw.length > 200) return 'That password is too long.';
	if (username && pw.toLowerCase().includes(String(username).toLowerCase())) return 'The password must not contain the user name.';
	if (/^(.)\1+$/.test(pw) || /^(password|passw0rd|1234567890|qwertyuiop)/i.test(pw)) return 'Pick a less guessable password.';
	return '';
}
export const uidFor = (username) => 'local:' + String(username).toLowerCase();

export function getUser(username) {
	if (!USERNAME_RE.test(String(username || ''))) return null;
	return open().prepare('SELECT * FROM local_users WHERE uid = ?').get(uidFor(username)) || null;
}
export async function createUser(username, password) {
	if (!USERNAME_RE.test(String(username || ''))) throw Object.assign(new Error('User names are 2 to 32 letters, digits, dots, dashes or underscores.'), { status: 400 });
	const prob = passwordProblem(password, username);
	if (prob) throw Object.assign(new Error(prob), { status: 400 });
	if (getUser(username)) throw Object.assign(new Error('That user name is taken.'), { status: 409 });
	open().prepare('INSERT INTO local_users (uid, username, hash, created) VALUES (?,?,?,?)').run(uidFor(username), username, await hashPassword(password), Date.now());
	return uidFor(username);
}
export async function setPassword(uid, password) {
	const u = open().prepare('SELECT * FROM local_users WHERE uid = ?').get(uid);
	if (!u) throw Object.assign(new Error('No such account'), { status: 404 });
	const prob = passwordProblem(password, u.username);
	if (prob) throw Object.assign(new Error(prob), { status: 400 });
	open().prepare('UPDATE local_users SET hash = ? WHERE uid = ?').run(await hashPassword(password), uid);
}
/** Returns the user row when the name and password are right (and the account is enabled). */
export async function verify(username, password) {
	const u = getUser(username);
	const ok = await checkPassword(password, u?.hash);
	if (!u || !ok || u.disabled) return null;
	open().prepare('UPDATE local_users SET last_login = ? WHERE uid = ?').run(Date.now(), u.uid);
	return u;
}
export function removeUser(uid) { return Number(open().prepare('DELETE FROM local_users WHERE uid = ?').run(uid).changes); }
