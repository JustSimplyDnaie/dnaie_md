// SPDX-License-Identifier: Apache-2.0
// What the collector copies, what it only lists, what it locks, and secret redaction.
// Shared by the sync job and the server (imports are redacted too). Code by JustSimplyDnaie (https://dnaie.com).
import { config } from './config.mjs';

// Never walked into or listed at all (noise).
export const SKIP_NAMES = new Set(['node_modules', '.git', 'vendor', '__pycache__', '.venv', '.cache', '.npm',
	'.local', '.mozilla', 'snap', '.pki', '.vscode', '.gvfs', '.dbus', 'Trash', '.Trash', '.Trash-1000', '.thumbnails']);

// Folders shown as one LOCKED placeholder (name, size, file count, newest date), never entered.
const LOCKED_DIRS = new Set(['.ssh', '.config', '.gnupg', '.cloudflared', 'backups', 'backup-staging', '.aws',
	'.docker', '.kube', '.password-store', 'secrets', '.secrets', 'credentials', '.borg']);

// File and folder name patterns that are locked (case-insensitive).
const LOCKED_RE = [
	/\.pass/i, /-pass$/i, /^\.env/i, /secret/i, /token/i, /credential/i, /password/i, /passwd/i,
	/\.(pem|key|p12|pfx|kdbx|keystore|jks|ppk|asc|gpg)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /\.pw$/i,
	/^wp-config\.php$/i, /\.jsonl$/i, /^\.htpasswd$/i, /^\.netrc$/i, /^\.pgpass$/i, /^api-header$/i,
	/^authorized_keys$/i, /\.(sql|sql\.gz|wpress|dump|bak)$/i, /^\.bash_history$/i, /^\.claude\.json$/i,
];

export function isLockedName(name, isDir) {
	if (isDir && LOCKED_DIRS.has(name)) return true;
	return LOCKED_RE.some((r) => r.test(name));
}

// Text documents that are copied (and redacted). Everything else is listed only.
const TEXT_EXT = new Set(['md', 'markdown', 'mdx', 'txt', 'text', 'rst', 'adoc', 'asciidoc', 'org']);
const TEXT_NAMES = /^(readme|changelog|changes|license|licence|todo|notes|authors|contributing|copying)$/i;
export const MAX_TEXT = 1024 * 1024;

export function isTextDoc(name) {
	const i = name.lastIndexOf('.');
	if (i <= 0) return TEXT_NAMES.test(name);
	return TEXT_EXT.has(name.slice(i + 1).toLowerCase());
}
export function isMarkdown(name) { return /\.(md|markdown|mdx)$/i.test(name); }

// ---- Redaction of key-shaped strings ----
const R = (s) => `[REDACTED:${s}]`;
const PATTERNS = [
	['private-key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g],
	['aws-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
	['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
	['slack-token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g],
	['api-key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g],
	['stripe-key', /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b|\bwhsec_[A-Za-z0-9]{16,}\b/g],
	['google-key', /\bAIza[0-9A-Za-z_-]{35}\b|\bGOCSPX-[A-Za-z0-9_-]{20,}\b/g],
	['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
	['notes-token', /\bdnn_[A-Za-z0-9_-]{20,}\b/g],
];
// A deployment can add its own patterns in config redactPatterns: [["name", "regex"], ...]. A first
// capture group is kept (e.g. a host name before a secret path part).
let extraKey = '', extra = [];
function extraPatterns() {
	const list = config().redactPatterns || [];
	const key = JSON.stringify(list);
	if (key !== extraKey) {
		extraKey = key;
		extra = list.flatMap(([name, src]) => { try { return [[String(name), new RegExp(src, 'g'), true]]; } catch { return []; } });
	}
	return extra;
}
const BEARER = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/-]{20,}=*)/g;
const KV = /((?:pass(?:word|wd|phrase)?|pwd|secret|token|api[_-]?key|apikey|client[_-]?secret|private[_-]?key|auth[_-]?key|access[_-]?key|secret[_-]?key)["']?\s*(?:[:=]|=>)\s*["']?)([^\s"'`<>,;)]{6,})/gi;
const WPDEF = /(define\(\s*['"][A-Z_]*(?:KEY|SALT|PASSWORD|SECRET|TOKEN)['"]\s*,\s*['"])([^'"]{4,})(['"])/g;
const LONG = /(?<![A-Za-z0-9_+/=.-])[A-Za-z0-9_+/=.-]{32,}(?![A-Za-z0-9_+/=.-])/g;

function entropy(s) {
	const f = {};
	for (const c of s) f[c] = (f[c] || 0) + 1;
	let e = 0;
	for (const k in f) { const p = f[k] / s.length; e -= p * Math.log2(p); }
	return e;
}
function placeholderish(v) {
	return /^[~$<{(/.\\*]/.test(v) || /\.\.\.|…|xxxx|example|placeholder|your[_-]|changeme|^\[REDACTED/i.test(v)
		|| /^(true|false|null|none|required|optional|undefined|string|hidden|stdin)$/i.test(v);
}

/** Returns { text, count } with secret-shaped strings replaced by [REDACTED:type]. */
export function redact(text) {
	let count = 0;
	let t = String(text);
	for (const [name, re, keepFirst] of [...PATTERNS, ...extraPatterns()]) {
		t = t.replace(re, (m, p1) => { count++; return keepFirst && typeof p1 === 'string' ? p1 + R(name) : R(name); });
	}
	t = t.replace(BEARER, (m, kind) => { count++; return `${kind} ${R('credential')}`; });
	t = t.replace(WPDEF, (m, a, v, b) => { count++; return a + R('wp-secret') + b; });
	t = t.replace(KV, (m, k, v) => {
		if (placeholderish(v) || /^[a-z]+(?:[-_][a-z]+)*$/.test(v) && v.length < 24) return m; // a word, not a secret
		count++; return k + R('secret');
	});
	t = t.replace(LONG, (m) => {
		if (m.includes('REDACTED')) return m;
		// Paths and URLs: judge each segment on its own, so ordinary long file names survive.
		return m.split(/([\/.])/).map((seg) => {
			if (seg.length < 32 || /^[a-z0-9_-]+$/.test(seg) || /^[A-Z0-9_-]+$/.test(seg) || /^[0-9a-fA-F-]+$/.test(seg)) return seg;
			if (/[a-z]/.test(seg) && /[A-Z]/.test(seg) && /[0-9]/.test(seg) && entropy(seg) >= 4.0 && !/[a-z]{4,}[-_][a-z]{4,}/i.test(seg)) { count++; return R('key'); }
			return seg;
		}).join('');
	});
	return { text: t, count };
}
