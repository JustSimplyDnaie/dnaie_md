// SPDX-License-Identifier: Apache-2.0
// HTTP helpers, safe paths, rate limits. Code by JustSimplyDnaie (https://dnaie.com).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { VAULT, config } from './config.mjs';

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');
export const b64url = (b) => Buffer.from(b).toString('base64url');

export function esc(s) {
	return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Normalise a vault-relative path from a request. Returns '' for the root, null if unsafe.
 * No absolute paths, no "..", no NUL/backslashes/control characters, no .git internals.
 */
export function cleanPath(p) {
	if (typeof p !== 'string') return null;
	p = p.replace(/^\/+/, '').replace(/\/+$/, '');
	if (p === '') return '';
	if (p.length > 1024 || /[\0\\\x01-\x1f\x7f]/.test(p)) return null;
	const parts = p.split('/');
	for (const s of parts) {
		if (s === '' || s === '.' || s === '..') return null;
		if (s === '.git' || s === '.notes') return null;
	}
	if (parts[parts.length - 1] === '.manifest.json') return null;
	return parts.join('/');
}

/** Absolute path inside the vault for a clean relative path, refusing symlinks anywhere on the way. */
export function vaultFile(rel) {
	const abs = path.resolve(VAULT, rel);
	if (abs !== VAULT && !abs.startsWith(VAULT + path.sep)) return null;
	let cur = VAULT;
	for (const s of rel.split('/')) {
		cur = path.join(cur, s);
		try { if (fs.lstatSync(cur).isSymbolicLink()) return null; } catch { break; }
	}
	return abs;
}

export function send(res, status, body, headers = {}) {
	const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''));
	res.writeHead(status, { 'Content-Length': buf.length, ...headers });
	res.end(res.req?.method === 'HEAD' ? undefined : buf);
}
export function json(res, status, obj, headers = {}) {
	send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
}
export function redirect(res, to, status = 302, headers = {}) {
	res.writeHead(status, { Location: to, 'Cache-Control': 'no-store', 'Content-Length': 0, ...headers });
	res.end();
}

export function readBody(req, limit = 4 * 1024 * 1024) {
	return new Promise((resolve, reject) => {
		let n = 0; const chunks = [];
		req.on('data', (c) => {
			n += c.length;
			if (n > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
			chunks.push(c);
		});
		req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		req.on('error', reject);
	});
}
/** The body as a Buffer (for uploads). */
export function readRaw(req, limit) {
	return new Promise((resolve, reject) => {
		const len = Number(req.headers['content-length'] || 0);
		if (len > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.resume(); return; }
		let n = 0; const chunks = [];
		req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; } chunks.push(c); });
		req.on('end', () => resolve(Buffer.concat(chunks)));
		req.on('error', reject);
	});
}
export async function readJson(req, limit) {
	const ct = String(req.headers['content-type'] || '');
	if (!ct.startsWith('application/json')) throw Object.assign(new Error('JSON body expected'), { status: 415 });
	try { return JSON.parse(await readBody(req, limit) || '{}'); } catch (e) { if (e.status) throw e; throw Object.assign(new Error('bad JSON'), { status: 400 }); }
}

export function cookies(req) {
	const out = {};
	for (const part of String(req.headers.cookie || '').split(';')) {
		const i = part.indexOf('=');
		if (i > 0) { const k = part.slice(0, i).trim(); if (!(k in out)) { try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* skip */ } } }
	}
	return out;
}
export function cookie(name, value, { maxAge, path: p = '/', sameSite = 'Lax', httpOnly = true, secure = true } = {}) {
	let c = `${name}=${encodeURIComponent(value)}; Path=${p}${secure ? '; Secure' : ''}; SameSite=${sameSite}`;
	if (httpOnly) c += '; HttpOnly';
	if (maxAge !== undefined) c += `; Max-Age=${maxAge}`;
	return c;
}

// Proxy headers are only believed when config trustProxy says the proxy is the only way in.
export function clientIp(req) {
	if (config().trustProxy) {
		const fwd = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
		if (fwd) return String(fwd);
	}
	return String(req.socket.remoteAddress || '?');
}
/** Did the request come from this computer (and not through a proxy)? */
export function isLoopback(req) {
	const a = String(req.socket.remoteAddress || '');
	const local = a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
	return local && !req.headers['cf-connecting-ip'] && !req.headers['x-forwarded-for'];
}

// Token buckets: key -> { tokens, at }.
const buckets = new Map();
export function rateLimit(key, perMinute, burst = perMinute) {
	const now = Date.now();
	let b = buckets.get(key);
	if (!b) { b = { tokens: burst, at: now }; buckets.set(key, b); }
	b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 60000) * perMinute);
	b.at = now;
	if (b.tokens < 1) return false;
	b.tokens -= 1;
	return true;
}
setInterval(() => { const cut = Date.now() - 10 * 60000; for (const [k, b] of buckets) if (b.at < cut) buckets.delete(k); }, 60000).unref();

export function httpError(status, message) { return Object.assign(new Error(message), { status }); }

export function slugify(s) {
	return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'note';
}
