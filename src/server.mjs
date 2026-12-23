// SPDX-License-Identifier: Apache-2.0
// dnaie_md server. Listens on config listen (127.0.0.1 by default); put your own HTTPS proxy or tunnel in
// front of it for a public address. Code by JustSimplyDnaie (https://dnaie.com).
import http from 'node:http';
import vm from 'node:vm';
import YAML from 'yaml';
import fs from 'node:fs';
import path from 'node:path';
import { config, VERSION, VAULT, DATA, APP_DIR, INSTALL, ensureDirs, ownZones, setupNeeded, configFile, secret, writeConfig, authMode, WORKSPACE, SOCKET } from './lib/config.mjs';
import { open } from './lib/db.mjs';
import * as idx from './lib/indexer.mjs';
import * as gitv from './lib/git.mjs';
import * as A from './lib/access.mjs';
import * as auth from './lib/auth.mjs';
import * as PR from './lib/props.mjs';
import * as BA from './lib/bases.mjs';
import * as CL from './lib/clip.mjs';
import { renderMarkdown, renderPlain, splitFrontMatter, renderBody, anchorFor, extractSection, wordCount, taskLines, stripComments, codeMask, fmAliases, WIKI_RE } from './lib/markdown.mjs';
import { redact, isMarkdown } from './lib/rules.mjs';
import { send, json, redirect, readJson, readBody, readRaw, cleanPath, vaultFile, esc, clientIp, rateLimit, httpError, sha256, cookies, slugify, cookie, isLoopback, rand } from './lib/util.mjs';
import * as quota from './lib/quota.mjs';
import * as chatimport from './lib/chatimport.mjs';
import * as chats from './lib/chats.mjs';
import * as pw from './lib/passwords.mjs';
import { zipWriter } from './lib/zip.mjs';
import { isTextDoc } from './lib/rules.mjs';
import * as setup from './lib/setup.mjs';
import * as upd from './lib/update.mjs';
import { lockup, mark } from './lib/brand.mjs';
import * as Q from './lib/query.mjs';
import * as D from './lib/dates.mjs';
import * as TK from './lib/tasks.mjs';

ensureDirs();
open();

const PUBLIC_DIR = path.join(APP_DIR, 'public');
const SHELL = fs.readFileSync(path.join(PUBLIC_DIR, 'shell.html'), 'utf8');
// Asset URLs carry a hash of the files, so a redeploy of the same version never serves stale cached code;
// the "updated" pop-up compares the same string.
const BUILD = sha256(['shell.html', 'app.js', 'chats.js', 'app.css', 'dnaie-theme.css', 'icons.svg', 'md-favicon.svg', 'manifest.webmanifest'].map((f) => fs.readFileSync(path.join(PUBLIC_DIR, f), 'utf8')).join('\0')).slice(0, 10);
const UI_VERSION = `${VERSION}+${BUILD}`;

const csp = () => {
	const c = config();
	const hub = authMode() === 'oidc' && c.oidc.issuer ? ' ' + new URL(c.oidc.issuer).origin : '';
	// media-src 'self': audio and video attachments. img-src blob: Mermaid diagrams (SVG made in a sandboxed frame, shown
	// as an image). frame-src 'self': that frame and the desktop PDF viewer (only our own pages may frame us back).
	return ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data: blob:", "media-src 'self' blob:", "font-src 'self'", "connect-src 'self'", "frame-src 'self'",
		"manifest-src 'self'", `form-action 'self'${hub}`, "frame-ancestors 'none'", "base-uri 'none'"].join('; ');
};
function baseHeaders(res, { indexable = false } = {}) {
	res.setHeader('Content-Security-Policy', csp());
	if (config().baseUrl.startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Referrer-Policy', 'same-origin');
	res.setHeader('X-Frame-Options', 'DENY');
	// allow-popups: windows opened from here can answer (Continue in dnAI-e); pages that open this one still get no handle.
	res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
	res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
	res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()'); // microphone: the editor's audio recorder (2026.12.17)
	if (!indexable) res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
}

// ---- Visibility helpers ----
let cache = new Map();
function viewerKey(v) { return `${v.kind}|${v.uid}|${v.tokenId || ''}|${v.editor}|${v.team}|${v.ruleSets?.length ? JSON.stringify(v.ruleSets) : ''}`; }
let accessGen = 0;
export function bumpAccess() { accessGen++; cache = new Map(); }
chatimport.onAccessChange(bumpAccess);
/** All entries the viewer can at least see the name of: [{ e, L }]. Cached per index generation. */
function visible(v) {
	const key = `${idx.gen()}|${accessGen}|${viewerKey(v)}`;
	let r = cache.get(key);
	if (r) return r;
	r = [];
	for (const e of idx.all().values()) { const L = A.level(e, v); if (L >= A.NAME) r.push({ e, L }); }
	if (cache.size > 30) cache = new Map();
	cache.set(key, r);
	return r;
}
function levelOf(p, v) { return A.level(idx.get(p), v); }
/** Access to an attachment (image, audio, video, PDF). Its folder decides; in a shared workspace an attachment that a
 *  note hidden from the viewer refers to is hidden too, whoever else refers to it (so it can't be reached by linking it). */
function attachmentLevel(p, v) {
	const L = A.level({ path: p, kind: 'file', is_dir: false, fm: {} }, v);
	if (L < A.READ || !A.restricted(v)) return L;
	for (const src of idx.attachmentRefs(p)) if (levelOf(src, v) < A.READ) return A.NONE;
	return L;
}
/** Hidden from the viewer by a folder rule or access setting, outside Personal zones: such targets look exactly like
 *  links to notes that don't exist (no title, no stub). Personal zones keep their own stub/hidden choice. */
const looksMissing = (p) => !A.zoneOf(p);
/** Filters for link resolution: notes/attachments that would look missing to the viewer are treated as absent, so a
 *  link picks a visible namesake instead of resolving to the hidden one (which would show a hidden namesake exists). */
const keepNote = (v) => (p) => A.level(idx.get(p), v) >= A.TITLE || !looksMissing(p);
const keepFile = (v) => (p) => attachmentLevel(p, v) >= A.READ || !looksMissing(p);

function entryOut(e, L) {
	const o = { path: e.path, title: e.title, kind: e.kind, size: e.size, mtime: e.mtime };
	if (e.is_dir) o.isDir = true;
	if (e.kind === 'locked') { o.locked = true; if (e.meta?.count) o.count = e.meta.count; }
	if (e.origin) o.origin = e.origin;
	if (L >= A.READ && e.tags?.length) o.tags = e.tags;
	if (L === A.TITLE) o.titleOnly = true;
	return o;
}

/** Single newlines as line breaks? Per person (Settings), else the vault's .obsidian/app.json, else strict. */
function softBreaksFor(v) {
	const pref = v.uid ? A.getPrefs(v.uid).lineBreaks : '';
	if (pref) return pref === 'soft';
	try { return JSON.parse(fs.readFileSync(path.join(VAULT, '.obsidian', 'app.json'), 'utf8')).strictLineBreaks === false; } catch { return false; }
}
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

// ---- Bases (.base, read-only): rows are only ever notes the viewer can READ; links in cells only to notes they can see ----
function noteCtx(e, v) {
	const kn = keepNote(v);
	const linkTo = (p) => ({ link: mdExt(p.split('/').pop()), path: p, text: idx.get(p)?.title || mdExt(p.split('/').pop()) });
	const file = { name: e.path.split('/').pop(), basename: e.path.split('/').pop().replace(/\.[^.]+$/, ''), path: e.path, folder: e.path.split('/').slice(0, -1).join('/'),
		ext: (/\.([^./]+)$/.exec(e.path) || [, ''])[1].toLowerCase(), size: e.size, mtime: e.mtime, ctime: e.mtime, tags: e.tags || [] };
	Object.defineProperty(file, 'links', { enumerable: false, get: () => idx.outlinkRows(e.path).filter((p) => A.level(idx.get(p), v) >= A.TITLE).map(linkTo) });
	Object.defineProperty(file, 'backlinks', { enumerable: false, get: () => idx.backlinkRows(e.path).filter((p) => A.level(idx.get(p), v) >= A.TITLE).map(linkTo) });
	return { note: e.fm || {}, file, resolveLink: (t) => idx.resolveWiki(String(t).replace(/^\[\[|\]\]$/g, '').split('|')[0].split('#')[0], e.path, kn) };
}
function baseRun(text, v, { view = '', thisPath = '', basePath = '' } = {}) {
	const parsed = BA.readBase(text);
	if (parsed.error) return { error: parsed.error };
	const notes = visible(v).filter(({ e, L }) => L >= A.READ && e.kind === 'note').slice(0, 20000).map(({ e }) => ({ title: e.title, ctx: noteCtx(e, v) }));
	const te = thisPath && idx.get(thisPath);
	const thisCtx = te && A.level(te, v) >= A.READ ? noteCtx(te, v) : basePath ? { note: {}, file: { name: basePath.split('/').pop(), basename: basePath.split('/').pop().replace(/\.base$/i, ''), path: basePath, folder: basePath.split('/').slice(0, -1).join('/'), ext: 'base' } } : null;
	return BA.runView(parsed, view, notes, { thisCtx });
}
function cellHtml(c, v, from) {
	if (c.unsupported) return `<span class="muted base-ns" title="${esc(c.unsupported)}">not supported here</span>`;
	if (c.error) return `<span class="err base-err" title="${esc(c.error)}">error</span>`;
	const one = (x) => {
		if (x === null || x === undefined) return '';
		if (typeof x === 'boolean') return `<input type="checkbox" disabled ${x ? 'checked' : ''} aria-label="${x ? 'yes' : 'no'}">`;
		if (x && typeof x === 'object' && 'link' in x) {
			const p = x.path || idx.resolveWiki(x.link, from, keepNote(v));
			return p && A.level(idx.get(p), v) >= A.TITLE ? `<a href="/n/${esc(encPath(p))}" data-path="${esc(p)}">${esc(x.text || x.link)}</a>` : esc(x.text || x.link);
		}
		if (Array.isArray(x)) return x.map((y) => `<span class="chip">${one(y)}</span>`).join(' ');
		return esc(BA.toText(x));
	};
	return one(c.v);
}
function baseHtml(out, v, { path: bp = '', embed = false } = {}) {
	if (out.error) return `<div class="base base-error"><p class="err">${esc(out.error)}</p></div>`;
	const tabs = out.views.length > 1 ? `<div class="base-tabs" role="tablist">${out.views.map((x) => `<a role="tab" class="base-tab${x.name === out.view.name ? ' on' : ''}" aria-selected="${x.name === out.view.name}" ${bp ? `href="/n/${esc(encPath(bp))}?view=${encodeURIComponent(x.name)}"` : ''} data-view="${esc(x.name)}">${esc(x.name)}${x.supported ? '' : ' <small>(not supported here)</small>'}</a>`).join('')}</div>` : '';
	const head = `<div class="base-head">${tabs}<span class="base-count muted">${out.total ?? 0} note${out.total === 1 ? '' : 's'}${out.limited ? ' (limited)' : ''}</span>${bp && !embed && !out.unsupportedView ? `<a class="btn small" href="/api/v1/base?path=${encodeURIComponent(bp)}&view=${encodeURIComponent(out.view.name)}&format=csv" download>CSV</a>` : ''}</div>`;
	if (out.unsupportedView) return `<div class="base">${head}<p class="muted">${esc(out.unsupportedView)}.</p></div>`;
	const errs = out.errors.length ? `<p class="err">${out.errors.map(esc).join('<br>')}</p>` : '';
	const nameLink = (r) => `<a href="/n/${esc(encPath(r.path))}" data-path="${esc(r.path)}">${esc(r.title)}</a>`;
	const cells = (r) => r.cells.map((c, i) => (out.columns[i].id === 'file.name' ? nameLink(r) : cellHtml(c, v, r.path)));
	const groups = out.groups || [{ label: null, rows: out.rows }];
	let body = '';
	for (const g of groups) {
		if (g.label !== null) body += `<h3 class="base-group">${esc(out.groupBy)}: ${g.label === '' ? '<span class="muted">(empty)</span>' : esc(g.label)} <small class="muted">${g.rows.length}</small></h3>`;
		if (out.view.type === 'table') {
			body += `<div class="table-wrap base-table"><table><thead><tr>${out.columns.map((c) => `<th scope="col">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${g.rows.map((r) => `<tr>${cells(r).map((h) => `<td>${h}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${out.columns.length}" class="muted">No notes match.</td></tr>`}</tbody>${out.summaries && g === groups[groups.length - 1] ? `<tfoot><tr>${out.summaries.map((s2) => `<td>${s2 ? (s2.unsupported ? `<span class="muted base-ns" title="${esc(s2.unsupported)}">not supported here</span>` : `<small class="muted">${esc(s2.label)}</small> ${esc(BA.toText(s2.v))}`) : ''}</td>`).join('')}</tr></tfoot>` : ''}</table></div>`;
		} else if (out.view.type === 'cards') {
			body += `<div class="base-cards">${g.rows.map((r) => {
				const img = r.image && r.image.v ? (() => { const x = r.image.v; const t = typeof x === 'object' && x && 'link' in x ? x.link : String(x); const im = idx.resolveImage(t.replace(/^\[\[|\]\]$/g, ''), r.path, true, undefined, keepFile(v)); return im && attachmentLevel(im, v) >= A.READ ? `<img src="/file/${esc(encPath(im))}" alt="" loading="lazy">` : ''; })() : '';
				return `<div class="base-card">${img}<div class="base-card-b"><b>${nameLink(r)}</b>${r.cells.map((c, i) => (out.columns[i].id === 'file.name' ? '' : `<div class="base-kv"><small class="muted">${esc(out.columns[i].label)}</small> ${cellHtml(c, v, r.path)}</div>`)).join('')}</div></div>`;
			}).join('') || '<p class="muted">No notes match.</p>'}</div>`;
		} else {
			body += `<ul class="base-list">${g.rows.map((r) => `<li>${nameLink(r)}${r.cells.map((c, i) => (out.columns[i].id === 'file.name' ? '' : ` <span class="muted">·</span> ${cellHtml(c, v, r.path)}`)).join('')}</li>`).join('') || '<li class="muted">No notes match.</li>'}</ul>`;
		}
	}
	return `<div class="base base-v-${esc(out.view.type)}"${bp ? ` data-base="${esc(bp)}"` : ''}>${head}${errs}${body}</div>`;
}
function baseCsv(out) {
	const q = (x) => { const s2 = String(x ?? ''); return /[",\n\r]/.test(s2) || /^[=+\-@\t]/.test(s2) ? '"' + (/^[=+\-@\t]/.test(s2) ? "'" : '') + s2.replace(/"/g, '""') + '"' : s2; };
	const lines = [out.columns.map((c) => q(c.label)).join(',')];
	for (const r of out.rows) lines.push(r.cells.map((c, i) => q(out.columns[i].id === 'file.name' ? r.title : c.unsupported ? 'not supported here' : c.error ? 'error' : BA.toText(c.v))).join(','));
	return lines.join('\r\n') + '\r\n';
}

// ---- JSON Canvas 1.0 (.canvas), read-only board. Text nodes are rendered with the viewer's links; file nodes show the
// note or image only when the viewer may read it (otherwise exactly like a missing file); link nodes are https cards. ----
const CANVAS_COLOR = (c) => (/^[1-6]$/.test(String(c ?? '')) ? String(c) : /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(c ?? '')) ? String(c).toLowerCase() : '');
function canvasModel(text, p, v) {
	let j; try { j = JSON.parse(text || '{}'); } catch { return { error: 'This canvas file is not valid JSON' }; }
	const num = (x, d = 0) => (Number.isFinite(Number(x)) ? Math.max(-1e6, Math.min(1e6, Math.round(Number(x)))) : d);
	const nodes = [], ids = new Set();
	for (const n of (Array.isArray(j.nodes) ? j.nodes : []).slice(0, 2000)) {
		if (!n || typeof n !== 'object' || typeof n.id !== 'string' || ids.has(n.id)) continue;
		ids.add(n.id);
		const o = { id: n.id.slice(0, 80), type: ['text', 'file', 'link', 'group'].includes(n.type) ? n.type : 'text', x: num(n.x), y: num(n.y), w: Math.max(20, num(n.width, 250)), h: Math.max(20, num(n.height, 60)), color: CANVAS_COLOR(n.color) };
		if (o.type === 'text') o.html = renderBody(stripComments(String(n.text || '')).slice(0, 100000), { ...linkEnv(v, p), embedStack: [p] }).html;
		else if (o.type === 'group') { o.label = String(n.label || '').slice(0, 200); }
		else if (o.type === 'link') { const u = String(n.url || ''); o.url = /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : ''; o.label = u.slice(0, 300); }
		else {
			const f = String(n.file || ''), sub = typeof n.subpath === 'string' && n.subpath.startsWith('#') ? n.subpath.slice(1) : '';
			const im = idx.resolveImage(f, p, true, undefined, keepFile(v));
			if (im && attachmentLevel(im, v) >= A.READ) o.img = '/file/' + encPath(im);
			else {
				const html = embedNote(v, f, sub, { fromPath: p, embedStack: [p], softBreaks: softBreaksFor(v) });
				if (html) o.html = html; else o.missing = f.split('/').pop().slice(0, 120);
			}
		}
		nodes.push(o);
	}
	const SIDES = ['top', 'right', 'bottom', 'left'];
	const edges = (Array.isArray(j.edges) ? j.edges : []).slice(0, 4000).filter((e) => e && ids.has(e.fromNode) && ids.has(e.toNode)).map((e) => ({
		from: String(e.fromNode).slice(0, 80), to: String(e.toNode).slice(0, 80), fromSide: SIDES.includes(e.fromSide) ? e.fromSide : '', toSide: SIDES.includes(e.toSide) ? e.toSide : '',
		fromEnd: e.fromEnd === 'arrow' ? 'arrow' : 'none', toEnd: e.toEnd === 'none' ? 'none' : 'arrow', color: CANVAS_COLOR(e.color), label: String(e.label || '').slice(0, 200) }));
	return { nodes, edges };
}

// ![[Note]], ![[Note#Heading]], ![[Note#^block]]: rendered here, at most 3 deep, with a loop guard. Every embedded
// note goes through A.level: title-only notes show their title, hidden ones a stub (or nothing), never their text.
function embedNote(v, target, heading, envIn) {
	const p = idx.resolveWiki(target, envIn.fromPath, keepNote(v));
	if (!p) return null;
	const e = idx.get(p);
	if (!e || !['note', 'text', 'base', 'canvas'].includes(e.kind)) return null;
	const L = A.level(e, v);
	if (e.kind === 'canvas') {
		if (L < A.READ) return looksMissing(p) ? null : '';
		return `<a class="canvas-card" href="/n/${esc(encPath(p))}" data-path="${esc(p)}"><span class="pdf-ic" aria-hidden="true">${'\u25A6'}</span><span><b>${esc(e.title)}</b><small>Canvas · Open the board</small></span></a>`;
	}
	if (e.kind === 'base') {
		if (L < A.READ) return looksMissing(p) ? null : '';
		let text; try { text = readVault(p); } catch { return null; }
		// this = the note doing the embedding (the top of the embed chain).
		const top = (envIn.embedStack || [envIn.fromPath])[0];
		return baseHtml(baseRun(text, v, { view: String(heading || '').replace(/^#/, ''), thisPath: top, basePath: p }), v, { path: p, embed: true });
	}
	const part = String(heading || '').split('#').map((x) => x.trim()).filter(Boolean);
	if (L < A.TITLE) return looksMissing(p) ? null : A.personalLinkMode(p) === 'stub' ? '<div class="embed embed-stub" role="note">A private note is embedded here.</div>' : '';
	const head = `<a class="embed-head" href="/n/${esc(encPath(p))}${part.length && anchorFor(heading) ? '#' + esc(anchorFor(heading)) : ''}" data-path="${esc(p)}">${esc(e.title)}${part.length ? ' › ' + esc(part.join(' › ')) : ''}</a>`;
	if (L === A.TITLE) return `<div class="embed embed-stub">${head}<p class="muted">Only the title is shared.</p></div>`;
	const stack = envIn.embedStack || [envIn.fromPath];
	if (stack.includes(p) || stack.length > 3) return `<div class="embed embed-loop" role="note">${head}<p class="muted">${stack.includes(p) ? 'Not shown again: this would embed itself in a loop.' : 'Embeds go at most three deep.'}</p></div>`;
	let text; try { text = readVault(p); } catch { return null; }
	if (e.kind === 'text') return `<div class="embed" data-path="${esc(p)}">${head}<div class="embed-body">${renderPlain(text)}</div></div>`;
	const body = splitFrontMatter(text).body;
	const sec = part.length ? extractSection(body, heading) : body;
	if (sec === null) return `<div class="embed embed-missing">${head}<p class="muted">That part of the note was not found.</p></div>`;
	const r = renderBody(sec, { ...linkEnv(v, p), softBreaks: envIn.softBreaks, embedStack: [...stack, p], docId: sha256(p + stack.length).slice(0, 6) });
	return `<div class="embed" data-path="${esc(p)}">${head}<div class="embed-body prose-embed">${r.html}</div></div>`;
}

// ![[a.m4a]] / ![[v.mp4]] -> player; ![[doc.pdf#page=2]] -> an "Open PDF" card (no frames: the CSP has no frame-src).
const AUDIO = /\.(mp3|m4a|ogg|oga|wav|flac)$/i, VIDEO = /\.(webm|mp4|m4v|mov|ogv)$/i;
function mediaEmbed(v, target, heading, fromPath) {
	const p = idx.resolveMedia(target, fromPath, keepFile(v));
	if (!p) return null;
	if (attachmentLevel(p, v) < A.READ) return looksMissing(p) ? null : '<span class="img-ph">Attachment: private</span>';
	const src = '/file/' + esc(encPath(p)), name = esc(p.split('/').pop());
	if (AUDIO.test(p)) return `<audio class="vault-media" controls preload="metadata" src="${src}" aria-label="${name}"></audio>`;
	if (VIDEO.test(p)) return `<video class="vault-media" controls preload="metadata" playsinline src="${src}" aria-label="${name}"></video>`;
	const page = /(?:^|&)page=(\d{1,5})/.exec(String(heading || ''))?.[1];
	const height = /(?:^|&)height=(\d{2,4})/.exec(String(heading || ''))?.[1];
	// Desktop browsers show it inline (the page swaps the card for a same-origin frame); phones keep the card.
	return `<div class="pdf-embed" data-src="${src}${page ? '#page=' + page : ''}"${height ? ` data-height="${Math.min(2000, Number(height))}"` : ''}><a class="pdf-card" href="${src}${page ? '#page=' + page : ''}" target="_blank" rel="noopener"><span class="pdf-ic" aria-hidden="true">PDF</span><span><b>${name}</b><small>${page ? 'Page ' + page + ' · ' : ''}Open PDF</small></span></a></div>`;
}

function linkEnv(v, fromPath) {
	const view = (p) => {
		const L = levelOf(p, v);
		if (L >= A.TITLE) return { path: p };
		if (A.zoneOf(p)) return { hidden: true, mode: A.personalLinkMode(p) };
		return null;
	};
	return {
		fromPath,
		resolve: (t, from) => { const p = idx.resolveWiki(t, from, keepNote(v)); return p ? view(p) : null; },
		resolveRel: (h, from) => { const p = idx.resolveRel(h, from); if (!p) return null; const r = view(p); const hash = h.includes('#') ? h.split('#')[1] : ''; return { ...r, hash }; },
		image: (t, from, embed) => {
			const p = idx.resolveImage(t, from, embed, undefined, keepFile(v));
			if (!p) return null;
			if (attachmentLevel(p, v) >= A.READ) return { src: '/file/' + p.split('/').map(encodeURIComponent).join('/') };
			return looksMissing(p) ? null : { hidden: true };
		},
		embed: (t, heading, env) => embedNote(v, t, heading, env),
		media: (t, heading) => mediaEmbed(v, t, heading, fromPath),
		baseBlock: (yamlText, env) => baseHtml(baseRun(yamlText, v, { thisPath: (env.embedStack || [fromPath])[0] }), v, { embed: true }),
		softBreaks: softBreaksFor(v),
	};
}

// ---- Rename: rewrite links to the moved note ----
const mdExt = (p) => p.replace(/\.(md|markdown|mdx)$/i, '');
/** The [[link]] text for path p from now on: the bare name when it is unique in the vault, else the path. */
function wikiNameFor(p, from) {
	const base = mdExt(p.split('/').pop()).toLowerCase();
	let n = 0; for (const e of idx.all().values()) if ((e.kind === 'note' || e.kind === 'text') && e.path !== from && mdExt(e.path.split('/').pop()).toLowerCase() === base) n++;
	return n ? mdExt(p) : mdExt(p.split('/').pop());
}
const relHref = (fromFile, toFile) => { let r = path.posix.relative(path.posix.dirname(fromFile), toFile); return r.split('/').map((x) => encodeURIComponent(x)).join('/'); };
/** Would writing a link to `to` into note src show a member something they can't see? */
function leaksTo(src, to) {
	for (const m of A.restrictedMembers()) if (levelOf(src, m) >= A.TITLE && A.folderCap(m, to) === A.NONE) return true;
	return false;
}
function rewriteLinks(text, src, srcNew, from, to, newName, wikiOnly = false) {
	const lines = text.split('\n'); const code = codeMask(lines); let n = 0;
	const out = lines.map((line, i) => {
		if (code[i]) return line;
		let l = line.replace(/(!?)\[\[([^\[\]\n|#]*)((?:#[^\[\]\n|]*)?)((?:\|[^\[\]\n]*)?)\]\]/g, (all, bang, target, hash, alias) => {
			if (!target.trim() || idx.resolveWiki(target.trim(), src) !== from) return all;
			n++; return `${bang}[[${newName}${hash}${alias}]]`;
		});
		if (!wikiOnly) l = l.replace(/(?<!!)(\[[^\]\n]*\]\()(<?)([^)\s>]+)(>?)((?:\s+"[^"]*")?\))/g, (all, pre, lt, href, gt, post) => {
			if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('/')) return all;
			const [h, frag] = href.split('#');
			if (idx.resolveRel(h, src) === from) { n++; return pre + lt + relHref(srcNew, to) + (frag !== undefined ? '#' + frag : '') + gt + post; }
			// The moved note's own relative links: keep them pointing at the same files from the new folder.
			if (src === from) { const tgt = idx.resolveRel(h, src); if (tgt) { n++; return pre + lt + relHref(srcNew, tgt) + (frag !== undefined ? '#' + frag : '') + gt + post; } }
			return all;
		});
		return l;
	});
	return { text: out.join('\n'), n };
}
function planLinkRewrites(from, to, v) {
	// A member with folder rules always gets the path form: choosing the bare name only when it is unique would
	// show whether a hidden note of the same name exists.
	const newName = A.restricted(v) ? mdExt(to) : wikiNameFor(to, from);
	const writes = [], updated = [], notUpdated = []; let hidden = 0;
	const srcs = new Set(idx.backlinkRows(from)); srcs.add(from);
	for (const src of srcs) {
		const e = idx.get(src); if (!e || (e.kind !== 'note' && e.kind !== 'canvas')) continue;
		const L = A.level(e, v);
		let text; try { text = readVault(src); } catch { continue; }
		if (e.kind === 'canvas') {
			// JSON Canvas: file nodes hold the full path; text nodes are markdown. Never write a path some readers can't see.
			if (src === from || leaksTo(src, to)) continue;
			let j; try { j = JSON.parse(text); } catch { continue; }
			let n = 0;
			for (const node of Array.isArray(j?.nodes) ? j.nodes : []) {
				if (node?.type === 'file' && node.file === from) { node.file = to; n++; }
				else if (node?.type === 'text' && typeof node.text === 'string') { const r = rewriteLinks(node.text, src, src, from, to, newName); if (r.n) { node.text = r.text; n += r.n; } }
			}
			if (!n) continue;
			if (L < A.WRITE) { if (L >= A.TITLE) notUpdated.push({ path: src, title: e.title, reason: A.isReadOnlyArea(src) ? 'read-only copy' : 'you cannot edit it' }); continue; }
			writes.push({ path: src, text: JSON.stringify(j, null, '\t') + '\n' }); updated.push(src);
			continue;
		}
		// Into a folder some readers of src can't see: keep the bare name (never the hidden path) and leave relative links alone.
		const hiddenTarget = src !== from && leaksTo(src, to);
		const r = hiddenTarget ? rewriteLinks(text, src, src, from, to, mdExt(to.split('/').pop()), true) : rewriteLinks(text, src, src === from ? to : src, from, to, newName);
		if (!r.n) continue;
		// Notes hidden from the mover are neither changed nor counted (a count would show that they exist), except Personal-zone stubs.
		if (L < A.WRITE) { if (L >= A.TITLE) notUpdated.push({ path: src, title: e.title, reason: A.isReadOnlyArea(src) ? 'read-only copy' : 'you cannot edit it' }); else if (A.zoneOf(src) && A.personalLinkMode(src) === 'stub') hidden++; continue; }
		writes.push({ path: src, text: r.text });
		if (src !== from) updated.push(src);
	}
	return { writes, updated, notUpdated, hidden };
}

// ---- Daily notes and templates (Obsidian's .obsidian/daily-notes.json and templates.json are honoured) ----
function obsJson(name) { try { const j = JSON.parse(fs.readFileSync(path.join(VAULT, '.obsidian', name), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; } }
/** Property types from .obsidian/types.json ({ "types": { name: type } }); read only, never written. */
function propTypes() { const t = obsJson('types.json').types; const out = {}; if (t && typeof t === 'object') for (const [k, x] of Object.entries(t)) if (PR.PROP_TYPES.includes(x)) out[k] = x; return out; }
function dailyConf() {
	const c = obsJson('daily-notes.json');
	return { folder: cleanPath(String(c.folder ?? 'Daily').replace(/^\/+|\/+$/g, '')) ?? 'Daily', format: String(c.format || 'YYYY-MM-DD').slice(0, 60), template: String(c.template || '') };
}
function templatesConf() {
	const c = obsJson('templates.json');
	return { folder: cleanPath(String(c.folder ?? 'Templates').replace(/^\/+|\/+$/g, '')) ?? 'Templates', dateFormat: String(c.dateFormat || 'YYYY-MM-DD'), timeFormat: String(c.timeFormat || 'HH:mm') };
}
function dailyPath(t) { const c = dailyConf(); const rel = cleanPath((c.folder ? c.folder + '/' : '') + D.format(t, c.format) + '.md'); return rel && !rel.split('/').some((x) => x.startsWith('.')) ? rel : null; }
function dailyDateOf(p) {
	const c = dailyConf();
	if (c.folder && !p.startsWith(c.folder + '/')) return null;
	return D.parse(mdExt(c.folder ? p.slice(c.folder.length + 1) : p), c.format);
}
/** A template's text, if the viewer may read it ("Templates/Daily" or "Templates/Daily.md"). */
function templateText(name, v) {
	let p = cleanPath(String(name || '').replace(/^\/+/, ''));
	if (!p) return null;
	if (!/\.md$/i.test(p)) p += '.md';
	const e = idx.get(p);
	if (!e || e.kind !== 'note' || A.level(e, v) < A.READ) return null;
	try { return readVault(p); } catch { return null; }
}
/** Merge a filled template into note text: front-matter keys the note lacks are added (order and comments kept),
 *  the body goes in at offset at. Returns { content, at }. */
function mergeTemplate(content, tpl, at) {
	const t = splitFrontMatter(tpl), n = splitFrontMatter(content);
	let head = '', body = n.body, pos = Math.max(0, Math.min(Number(at) || 0, content.length));
	if (t.fmRaw) {
		const doc = YAML.parseDocument(n.fmRaw || '');
		const add = YAML.parse(t.fmRaw) || {};
		for (const [k, val] of Object.entries(add)) {
			if (!doc.has(k)) doc.set(k, val);
			else if (Array.isArray(val) && YAML.isSeq(doc.get(k))) { const seq = doc.get(k); for (const x of val) if (!seq.items.some((it) => String(it.value ?? it) === String(x))) seq.add(x); }
		}
		head = '---\n' + String(doc).replace(/\n$/, '') + '\n---\n';
	} else if (n.fmRaw) head = content.slice(0, content.length - n.body.length);
	const oldHead = content.length - n.body.length;
	const rel = Math.max(0, pos - oldHead);
	const ins = t.body.replace(/^\n+/, '');
	const newBody = body.slice(0, rel) + ins + body.slice(rel);
	return { content: head + newBody, at: head.length + rel + ins.length };
}
function nowFrom(b) {
	const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(String(b.now || ''));
	if (m) return { y: +m[1], m: +m[2], d: +m[3], hh: +(m[4] || 0), mm: +(m[5] || 0), ss: 0 };
	const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), hh: d.getHours(), mm: d.getMinutes(), ss: 0 };
}

// The line around each link from src to target (for backlinks with context). Comments are left out and
// secret-looking text is redacted; callers only ask for sources the viewer can read.
function linkContext(src, target) {
	let text; try { text = readVault(src); } catch { return ''; }
	const lines = stripComments(splitFrontMatter(text).body).split('\n'); const code = codeMask(lines);
	for (let i = 0; i < lines.length; i++) {
		if (code[i] || !lines[i].includes(']')) continue;
		let hit = null;
		for (const m of lines[i].matchAll(WIKI_RE)) if (m[1].trim() && idx.resolveWiki(m[1].trim(), src) === target) { hit = m; break; }
		if (!hit) for (const m of lines[i].matchAll(/(?<!!)\[[^\]\n]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) if (idx.resolveRel(m[1], src) === target) { hit = m; break; }
		if (!hit) continue;
		const line = redact(lines[i].replace(/^\s*(?:[-*+>]|\d+[.)])\s+(?:\[.\]\s+)?/u, '').trim()).text;
		const at = line.indexOf(hit[0]);
		if (at < 0) return esc(line.slice(0, 220));
		const before = line.slice(0, at), after = line.slice(at + hit[0].length);
		return (before.length > 90 ? '…' + esc(before.slice(-90)) : esc(before)) + '<mark>' + esc(hit[0]) + '</mark>' + (after.length > 110 ? esc(after.slice(0, 110)) + '…' : esc(after));
	}
	return '';
}

function backlinksFor(p, v) {
	const out = []; let privateCount = 0;
	for (const src of idx.backlinkRows(p)) {
		const e = idx.get(src);
		const L = A.level(e, v);
		if (L >= A.TITLE) out.push({ path: src, title: e.title, titleOnly: L === A.TITLE || undefined, context: L >= A.READ && out.length < 60 ? linkContext(src, p) || undefined : undefined });
		else if (A.zoneOf(src) && A.personalLinkMode(src) === 'stub') privateCount++;
	}
	out.sort((a, b) => a.title.localeCompare(b.title));
	return { items: out, privateCount };
}

function ftsQuery(q) {
	const terms = String(q).match(/"[^"]+"|[^\s"]+/g) || [];
	const parts = [];
	for (let t of terms.slice(0, 12)) {
		const phrase = t.startsWith('"');
		t = t.replace(/"/g, '').trim();
		if (!t) continue;
		const clean = t.replace(/[^\p{L}\p{N}_\s.\/-]/gu, ' ').trim();
		if (!clean) continue;
		parts.push(phrase ? `"${clean}"` : clean.split(/[\s.\/-]+/).filter(Boolean).map((w) => `"${w}"*`).join(' '));
	}
	return parts.join(' AND ');
}

const SORTS = {
	modified: (a, b) => b.e.mtime - a.e.mtime, 'modified-old': (a, b) => a.e.mtime - b.e.mtime,
	name: (a, b) => a.e.title.localeCompare(b.e.title, 'en', { numeric: true }), 'name-desc': (a, b) => b.e.title.localeCompare(a.e.title, 'en', { numeric: true }),
};
// Search with operators (Obsidian syntax, lib/query.mjs). Only notes the viewer can read are searched by content;
// title-only entries match on their name and path alone. Matching runs in a vm with a time limit, so a runaway
// /regex/ stops with an error instead of blocking the workspace.
function advancedSearch(q, v, { limit, offset, prefix, sort }) {
	let tree;
	try { tree = Q.parse(q); Q.regexes(tree); } catch (e) { return { q, total: 0, results: [], error: String(e.message || 'Could not read that search').slice(0, 200) }; }
	const cands = visible(v).filter(({ e, L }) => L >= A.TITLE && !e.is_dir && (!prefix || e.path === prefix || e.path.startsWith(prefix + '/')));
	const need = new Set(cands.filter(({ e, L }) => L >= A.READ && (e.kind === 'note' || e.kind === 'text')).map(({ e }) => e.path));
	const bodies = new Map();
	if (need.size) for (const r of open().prepare('SELECT path, body FROM fts').iterate()) if (need.has(r.path)) bodies.set(r.path, r.body);
	const docs = cands.map((c) => ({ c, d: Q.doc({ name: c.e.path.split('/').pop().replace(/\.(md|markdown|mdx)$/i, ''), path: c.e.path, body: need.has(c.e.path) ? stripComments(bodies.get(c.e.path) || '') : '', tags: c.L >= A.READ ? c.e.tags || [] : [], fm: c.L >= A.READ ? c.e.fm || {} : {} }) }));
	let hits;
	try { hits = vm.runInNewContext('run()', { run: () => docs.filter(({ d }) => Q.matches(tree, d)) }, { timeout: 1500 }); }
	catch (e) { return { q, total: 0, results: [], error: /timed out/i.test(e.message) ? 'That search took too long (check the /pattern/)' : 'Could not read that search' }; }
	const words = Q.highlightWords(tree).filter((w) => w.length > 1).slice(0, 8);
	const lw = words.map((w) => w.toLowerCase());
	for (const h of hits) {
		const b = h.d.body.toLowerCase(), n = h.d.name.toLowerCase();
		h.score = lw.reduce((s2, w) => s2 + (n.includes(w) ? 5 : 0) + Math.min(10, b.split(w).length - 1), 0);
	}
	hits.sort(SORTS[sort] ? (a, b) => SORTS[sort](a.c, b.c) : (a, b) => b.score - a.score || b.c.e.mtime - a.c.e.mtime);
	const snip = (d) => {
		if (!d.body) return '';
		const line = d.lines.find((l) => lw.some((w) => l.toLowerCase().includes(w))) || '';
		if (!line) return '';
		let out = esc(redact(line.trim()).text.slice(0, 240));
		for (const w of words) out = out.replace(new RegExp(esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => '\x01' + m + '\x02');
		return out.replace(/\x01/g, '<mark>').replace(/\x02/g, '</mark>');
	};
	return { q, total: hits.length, advanced: true, results: hits.slice(offset, offset + limit).map(({ c, d }) => { const o = entryOut(c.e, c.L); const sn = c.L >= A.READ ? snip(d) : ''; if (sn) o.snippet = sn; return o; }) };
}

function search(q, v, { limit = 20, offset = 0, prefix = '', sort = '' } = {}) {
	if (Q.isAdvanced(q)) return advancedSearch(q, v, { limit, offset, prefix, sort });
	const fq = ftsQuery(q);
	if (!fq) return { q, total: 0, results: [] };
	let rows;
	try {
		rows = open().prepare(`SELECT path, snippet(fts, 2, char(1), char(2), '…', 14) AS snip, bm25(fts, 0, 8, 1, 3) AS score FROM fts WHERE fts MATCH ? ORDER BY score LIMIT 600`).all(fq);
	} catch { return { q, total: 0, results: [], error: 'Could not read that search' }; }
	const res = [];
	for (const r of rows) {
		if (prefix && !r.path.startsWith(prefix)) continue;
		const e = idx.get(r.path); if (!e) continue;
		const L = A.level(e, v);
		if (L < A.TITLE) continue;
		const o = entryOut(e, L);
		if (L >= A.READ && r.snip && e.kind !== 'locked' && e.kind !== 'file') o.snippet = esc(r.snip).replace(/\x01/g, '<mark>').replace(/\x02/g, '</mark>');
		res.push(o);
	}
	if (SORTS[sort]) res.sort((a, b) => SORTS[sort]({ e: { ...a, title: a.title } }, { e: { ...b, title: b.title } }));
	return { q, total: res.length, results: res.slice(offset, offset + limit) };
}

// ---- Lookups for agents: front-matter filters, aliases, projects (every answer goes through A.level) ----
const lc = (x) => String(x ?? '').trim().toLowerCase();
const fmList = (x) => (Array.isArray(x) ? x : x == null || x === '' ? [] : [x]).map(lc);
const slugEq = (a, b) => lc(a).replace(/[\s_]+/g, '-') === lc(b).replace(/[\s_]+/g, '-');
function metaFilters(q) {
	const f = {}; let any = false;
	for (const k of ['project', 'area', 'status', 'tag']) { const x = lc(q.get(k)); if (x) { f[k] = x; any = true; } }
	return any ? f : null;
}
/** Does a readable entry match the front-matter filters? (tag also matches nested tags: client matches client/kedi) */
function fmMatch(e, f) {
	if (!f) return true;
	for (const k of ['project', 'area', 'status']) if (f[k] && !fmList(e.fm?.[k]).some((x) => slugEq(x, f[k]))) return false;
	if (f.tag) { const t = f.tag.replace(/^#/, ''); if (!(e.tags || []).some((x) => lc(x) === t || lc(x).startsWith(t + '/'))) return false; }
	return true;
}
/** One line about a note: front-matter description/summary, else its first paragraph (no headings, no "Source:" line). */
function describe(e) {
	const d = e.fm?.description || e.fm?.summary;
	if (typeof d === 'string' && d.trim()) return redact(d.trim().slice(0, 240)).text;
	let text; try { text = readVault(e.path); } catch { return ''; }
	const lines = stripComments(splitFrontMatter(text).body).split('\n'); const code = codeMask(lines);
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i].trim();
		if (code[i] || !l || /^(#|---|\||>\s*\[!|!\[|source:|sources:)/i.test(l)) continue;
		const plain = l.replace(/^[-*+]\s+|^\d+[.)]\s+/, '').replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2').replace(/!?\[\[([^\]]*)\]\]/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]{1,3}/g, '');
		return redact(plain.length > 220 ? plain.slice(0, 219) + '…' : plain).text;
	}
	return '';
}
function metaOut(e, L, extra = {}) {
	const o = entryOut(e, L);
	if (L >= A.READ) {
		for (const k of ['project', 'area', 'status']) if (e.fm?.[k] != null && e.fm[k] !== '') o[k] = Array.isArray(e.fm[k]) ? e.fm[k].map(String) : String(e.fm[k]);
		const up = e.fm?.updated; if (up) o.updated = up instanceof Date ? up.toISOString().slice(0, 10) : String(up).slice(0, 25);
		const al = fmAliases(e.fm); if (al.length) o.aliases = al.slice(0, 12);
		o.description = describe(e);
	}
	return { ...o, ...extra };
}
/** Notes whose alias, title or file name is q (exact first, then starting with q). */
function findNotes(q, v, { limit = 10, filters = null } = {}) {
	const s = lc(q); if (!s) return [];
	const out = [];
	for (const { e, L } of visible(v)) {
		if (L < A.TITLE || e.is_dir || (e.kind !== 'note' && e.kind !== 'text')) continue;
		if (filters && (L < A.READ || !fmMatch(e, filters))) continue;
		const name = lc(mdExt(e.path.split('/').pop())), title = lc(e.title);
		let score = 0, how = '', alias = '';
		if (title === s || name === s) { score = 100; how = 'title'; }
		if (L >= A.READ) for (const a of fmAliases(e.fm)) { const la = lc(a); if (la === s && score < 95) { score = 95; how = 'alias'; alias = a; } else if (la.startsWith(s) && score < 40) { score = 40; how = 'alias'; alias = a; } }
		if (!score && (title.startsWith(s) || name.startsWith(s))) { score = 30; how = 'title'; }
		if (!score && L >= A.READ && fmList(e.fm?.project).some((x) => slugEq(x, s))) { score = 20; how = 'project'; }
		if (!score) continue;
		if (/(^|\/)_index\.md$/i.test(e.path)) score += 5;
		out.push({ score, e, L, how, alias });
	}
	return out.sort((a, b) => b.score - a.score || a.e.path.length - b.e.path.length).slice(0, limit).map(({ e, L, how, alias }) => metaOut(e, L, { match: how, ...(alias ? { alias } : {}) }));
}
function metaSearch(q, v, f, { limit, offset, prefix, sort }) {
	let rows;
	if (String(q).trim()) {
		const r = search(q, v, { limit: 1000, offset: 0, prefix, sort });
		if (r.error) return r;
		rows = r.results.map((o) => ({ o, e: idx.get(o.path) })).filter(({ e }) => e && (!f || (A.level(e, v) >= A.READ && fmMatch(e, f))));
	} else {
		rows = visible(v).filter(({ e, L }) => L >= A.READ && e.kind === 'note' && (!prefix || e.path.startsWith(prefix + '/')) && fmMatch(e, f))
			.sort((a, b) => (SORTS[sort] || SORTS.modified)(a, b)).map(({ e, L }) => ({ o: entryOut(e, L), e }));
	}
	const results = rows.slice(offset, offset + limit).map(({ o, e }) => { const m = metaOut(e, A.level(e, v)); if (o.snippet) m.snippet = o.snippet; return m; });
	return { q, total: rows.length, filters: f || undefined, results, matches: String(q).trim() ? findNotes(q, v, { limit: 5, filters: f }) : [] };
}
/** A project: its _index note and the notes in its folder, found by folder name or path, project: value or alias. */
function projectLookup(name, v) {
	const indexes = visible(v).filter(({ e, L }) => L >= A.READ && e.kind === 'note' && /(^|\/)_index\.md$/i.test(e.path));
	const list = () => indexes.map(({ e, L }) => metaOut(e, L)).sort((a, b) => a.path.localeCompare(b.path));
	const s = lc(name).replace(/\/+$/, '');
	if (!s) return { projects: list() };
	const dirOf = (p) => p.split('/').slice(0, -1).join('/');
	const score = ({ e }) => {
		const d = lc(dirOf(e.path));
		if (d === s) return 100;
		if (d.split('/').pop() === s) return 90;
		if (fmList(e.fm?.project).some((x) => slugEq(x, s))) return 80;
		if (fmAliases(e.fm).some((a) => lc(a) === s)) return 70;
		if (lc(e.title) === s) return 60;
		if (d.split('/').pop().startsWith(s)) return 20;
		return 0;
	};
	const hit = indexes.map((x) => ({ x, sc: score(x) })).filter((y) => y.sc).sort((a, b) => b.sc - a.sc || a.x.e.path.length - b.x.e.path.length)[0];
	if (!hit) return { error: `No project called "${name}"`, projects: list() };
	const ie = hit.x.e, dir = dirOf(ie.path);
	const notes = [], folders = new Set();
	for (const { e, L } of visible(v)) {
		if (e.path === ie.path || !(dir ? e.path.startsWith(dir + '/') : true) || L < A.TITLE || e.is_dir) continue;
		const rest = dir ? e.path.slice(dir.length + 1) : e.path;
		if (rest.includes('/')) { folders.add(rest.split('/')[0]); if (!/(^|\/)_index\.md$/i.test(rest) || rest.split('/').length > 2) continue; }
		if (e.kind === 'note' || e.kind === 'text') notes.push(metaOut(e, L));
	}
	let markdown = ''; try { markdown = readVault(ie.path); } catch { /* gone */ }
	return { project: metaOut(ie, A.level(ie, v)), folder: dir, markdown, notes: notes.sort((a, b) => a.path.localeCompare(b.path)), folders: [...folders].sort() };
}

function switcher(q, v, limit = 30) {
	const s = String(q || '').toLowerCase().trim();
	const items = visible(v).filter(({ L }) => L >= A.TITLE);
	if (!s) {
		return items.filter(({ e }) => e.kind === 'note').sort((a, b) => b.e.mtime - a.e.mtime).slice(0, limit).map(({ e, L }) => entryOut(e, L));
	}
	const words = s.split(/\s+/);
	const scored = [];
	const match = (t, p) => {
		let score = 0;
		for (const w of words) { if (t.startsWith(w)) score += 10; else if (t.includes(w)) score += 6; else if (p.includes(w)) score += 2; else return -1; }
		return score;
	};
	for (const { e, L } of items) {
		const t = e.title.toLowerCase(), p = e.path.toLowerCase();
		let score = match(t, p), alias = '';
		// Aliases are front-matter, so only for notes the viewer can read.
		if (L >= A.READ) for (const a of fmAliases(e.fm)) { const sa = match(a.toLowerCase(), p); if (sa > score) { score = sa; alias = a; } }
		if (score < 0) continue;
		if (alias) { scored.push({ score: score + (e.kind === 'note' ? 2 : 0) - p.length / 200, e, L, alias }); continue; }
		if (e.kind === 'note') score += 2;
		if (e.kind === 'locked' || e.kind === 'file') score -= 3;
		score -= p.length / 200;
		scored.push({ score, e, L });
	}
	return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(({ e, L, alias }) => ({ ...entryOut(e, L), ...(alias ? { alias } : {}) }));
}

function tree(dir, v) {
	const pre = dir ? dir + '/' : '';
	const kids = new Map();
	const zoneRootOf = (p) => { const z = A.zoneOf(p); return z ? z.root : null; };
	for (const { e, L } of visible(v)) {
		if (pre && !e.path.startsWith(pre)) continue;
		const rest = e.path.slice(pre.length);
		const slash = rest.indexOf('/');
		const name = slash < 0 ? rest : rest.slice(0, slash);
		const childPath = pre + name;
		if (L === A.NAME) {
			// Only section names: reveal the zone root and its section folders, nothing inside.
			const z = A.zoneOf(e.path);
			if (!z || !z.section) continue;
			if (childPath !== z.root && childPath !== z.root + '/' + z.section) continue;
			if (slash < 0) continue;
			// The zone root opens (to list section names); a name-only section does not.
			const k = kids.get(name) || (childPath === z.root ? { name, path: childPath, type: 'dir', count: 0, namesOnly: true } : { name, path: childPath, type: 'section', count: 0, hiddenInside: true });
			kids.set(name, k);
			continue;
		}
		if (slash < 0) {
			kids.set(name, { ...entryOut(e, L), name, type: e.kind });
		} else {
			const k = kids.get(name) || { name, path: childPath, type: 'dir', count: 0 };
			if (k.type === 'dir' || k.type === 'section') { k.count++; k.mtime = Math.max(k.mtime || 0, e.mtime); }
			if (zoneRootOf(childPath) && A.zoneOf(childPath, true)?.section) k.type = 'section';
			delete k.hiddenInside; delete k.namesOnly;
			kids.set(name, k);
		}
	}
	const order = { dir: 0, section: 0, note: 1, text: 1, file: 2, locked: 2 };
	return [...kids.values()].sort((a, b) => (order[a.type] - order[b.type]) || a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }));
}

// ---- Tasks (2026.12.20) ----
let taskCache = new Map();
function tasksOf(e) {
	const c = taskCache.get(e.path);
	if (c && c.hash === e.hash) return c.items;
	let text; try { text = readVault(e.path); } catch { return []; }
	if (!/\[[^\]\n]\]/.test(text)) { taskCache.set(e.path, { hash: e.hash, items: [] }); return []; }
	const body = splitFrontMatter(text).body; const lines = body.split('\n');
	const items = taskLines(body).map((ln, i) => (ln >= 0 ? TK.parseTask(lines[ln], i, ln) : null)).filter(Boolean);
	if (taskCache.size > 5000) taskCache = new Map();
	taskCache.set(e.path, { hash: e.hash, items });
	return items;
}

// ---- Bookmarks (2026.12.20): per person (prefs); shown only when the target is still visible to them ----
function bookmarksOut(list, v) {
	return list.map((b, i) => {
		const o = { i, type: b.type, group: b.group || '' };
		if (b.type === 'search') return { ...o, q: b.q, title: b.title || b.q };
		if (b.type === 'folder') {
			const ok = visible(v).some(({ e }) => e.path.startsWith(b.path + '/'));
			return ok ? { ...o, path: b.path, title: b.title || b.path.split('/').pop() } : { ...o, missing: true, title: 'Missing folder' };
		}
		const e = idx.get(b.path); const L = e ? A.level(e, v) : idx.isAttachment(b.path) ? attachmentLevel(b.path, v) : A.NONE;
		if (L < A.TITLE) return { ...o, missing: true, title: 'Missing note' };
		return { ...o, path: b.path, sub: b.sub || '', title: b.title || (e ? e.title : b.path.split('/').pop()) + (b.sub ? ' › ' + b.sub : '') };
	});
}
/** Obsidian's own bookmarks file is the vault owner's: only they may import it (it can name anything). */
const obsBookmarksAllowed = (v) => (v.kind === 'local' || (v.owner && !A.restricted(v))) && fs.existsSync(path.join(VAULT, '.obsidian', 'bookmarks.json'));
function obsBookmarks() {
	const out = [];
	const walk = (items, group) => { for (const it of items || []) {
		if (out.length >= 300) return;
		if (it.type === 'group') walk(it.items, String(it.title || group || '').slice(0, 80));
		else if (it.type === 'file' && typeof it.path === 'string') out.push({ type: 'note', path: it.path, sub: typeof it.subpath === 'string' ? it.subpath.replace(/^#\^?/, '') : '', title: it.title || '', group });
		else if (it.type === 'folder' && typeof it.path === 'string') out.push({ type: 'folder', path: it.path, title: it.title || '', group });
		else if (it.type === 'search' && typeof it.query === 'string') out.push({ type: 'search', q: it.query, title: it.title || '', group });
	} };
	walk(obsJson('bookmarks.json').items, '');
	return out;
}

/** The whole map leaves imported chats out (hundreds of notes that only link to their lists). chatsToo adds them as one dot
 *  per topic. A map around one note always shows what that note links to. */
function graph(v, center, depth = 1, orphans = false, chatsToo = false) {
	if (center) return graphOf(v, center, depth, orphans, null);
	const topics = new Map(), from = new Set(); const spot = (e) => { if (!chats.isImported(e)) return null; if (!chatsToo || !chats.isTranscript(e)) return ''; const g = chats.groupOf(e); return g === 'Private' ? '' : 'chats:' + g; };
	const r = graphOf(v, center, depth, orphans, spot);
	r.hidden = 0; for (const { e, L } of visible(v)) if (L >= A.TITLE && chats.isTranscript(e)) { r.hidden++; const g = chats.groupOf(e); if (chatsToo && g !== 'Private') { from.add(chats.sourceOf(e)); if (!topics.has(g)) topics.set(g, new Set()); topics.get(g).add(String(e.fm.chat_id)); } }
	if (topics.size) {
		const name = from.size > 1 ? 'Chats' : [...from][0]; r.nodes.push({ id: 'chats:', title: name, group: name, url: '/chats', big: 1 });
		for (const [g, s] of topics) { if (!g) continue; r.nodes.push({ id: 'chats:' + g, title: `${g} (${s.size})`, group: name, url: '/chats?topic=' + encodeURIComponent(g), size: s.size }); r.links.push({ s: 'chats:', t: 'chats:' + g }); }
	}
	return r;
}
function graphOf(v, center, depth, orphans, spot) {
	const nodes = new Map(); const links = [];
	const ok = (p) => { const e = idx.get(p); return e && A.level(e, v) >= A.TITLE ? e : null; };
	let all = idx.allLinks();
	const extra = [];
	if (spot) {
		const at = new Map(); const where = (p) => { if (!at.has(p)) { const e = idx.get(p); at.set(p, e ? spot(e) : null); } return at.get(p); };
		const seen = new Set();
		all = all.filter((l) => {
			const a = where(l.src), b = where(l.dst); if (a === null && b === null) return true;
			// A note of the person's own that links to a chat keeps its line, to the chat's topic.
			if (a === null && b && ok(l.src) && ok(l.dst)) { const k = l.src + '\0' + b; if (!seen.has(k)) { seen.add(k); extra.push([l.src, b]); } }
			return false;
		});
		for (const [p] of extra) nodes.set(p, idx.get(p));
	}
	if (center) {
		const seen = new Set([center]); let frontier = [center];
		// Walk only through notes the viewer can see: a hidden note in between would otherwise bring in notes that are
		// linked to each other only through it (showing that it exists and what it links).
		for (let d = 0; d < Math.min(3, depth); d++) {
			const next = [];
			for (const l of all) {
				if (frontier.includes(l.src) && !seen.has(l.dst)) { seen.add(l.dst); if (ok(l.dst)) next.push(l.dst); }
				if (frontier.includes(l.dst) && !seen.has(l.src)) { seen.add(l.src); if (ok(l.src)) next.push(l.src); }
			}
			frontier = next;
		}
		for (const p of seen) { const e = ok(p); if (e) nodes.set(p, e); }
	} else {
		for (const l of all) { for (const p of [l.src, l.dst]) { if (!nodes.has(p)) { const e = ok(p); if (e) nodes.set(p, e); } } }
		// 2026.12.20: notes without links too (the graph's "orphans" switch), only ones the viewer can see.
		if (orphans) for (const { e } of visible(v)) if (!nodes.has(e.path) && !e.is_dir && (!spot || spot(e) === null) && ['note', 'base', 'canvas'].includes(e.kind) && A.level(e, v) >= A.TITLE) nodes.set(e.path, e);
	}
	for (const l of all) if (nodes.has(l.src) && nodes.has(l.dst)) links.push({ s: l.src, t: l.dst });
	for (const [s, t] of extra) links.push({ s, t });
	const group = (p) => { const s = p.split('/'); return A.isReadOnlyArea(p) ? s.slice(0, 2).join('/') : s[0]; };
	// Tags only for notes the viewer can read (group queries like tag:#x colour by them).
	return { nodes: [...nodes.values()].slice(0, 3000).map((e) => ({ id: e.path, title: e.title, group: group(e.path), ...(e.tags?.length && A.level(e, v) >= A.READ ? { tags: e.tags } : {}) })), links };
}

function unlinked(p, v) {
	const e = idx.get(p); if (!e) return [];
	const names = [...new Set([e.title, e.path.split('/').pop().replace(/\.(md|markdown|mdx)$/i, ''), ...fmAliases(e.fm)])].filter((n) => n.length >= 4 && !/^(claude|readme|index|notes?)$/i.test(n));
	const linked = new Set(idx.backlinkRows(p));
	const out = new Map();
	for (const n of names) {
		const q = `"${n.replace(/[^\p{L}\p{N}_\s-]/gu, ' ').trim()}"`;
		if (q.length < 6) continue;
		let rows = [];
		try { rows = open().prepare(`SELECT path, snippet(fts, 2, char(1), char(2), '…', 12) AS snip FROM fts WHERE fts MATCH ? LIMIT 60`).all('body:' + q); } catch { continue; }
		for (const r of rows) {
			if (r.path === p || linked.has(r.path) || out.has(r.path)) continue;
			const s = idx.get(r.path); if (!s || A.level(s, v) < A.READ) continue;
			out.set(r.path, { path: r.path, title: s.title, snippet: esc(r.snip).replace(/\x01/g, '<mark>').replace(/\x02/g, '</mark>'), writable: A.level(s, v) === A.WRITE || undefined });
		}
	}
	return [...out.values()].slice(0, 30);
}

/** Remove folders left empty after a delete or move (never the top-level folders). */
function pruneEmpty(rel) {
	const parts = String(rel).split('/'); parts.pop();
	while (parts.length > 1) {
		const d = vaultFile(parts.join('/'));
		try { if (!d || fs.readdirSync(d).length) return; fs.rmdirSync(d); } catch { return; }
		parts.pop();
	}
}

function readVault(p) { const f = vaultFile(p); if (!f) throw httpError(400, 'bad path'); return fs.readFileSync(f, 'utf8'); }

function sourcesStatus() {
	let st = {};
	try { st = JSON.parse(fs.readFileSync(path.join(DATA, 'sync-status.json'), 'utf8')); } catch { /* not run yet */ }
	return Object.entries(st).map(([id, m]) => ({ id, host: m.host, scannedAt: m.scannedAt, ok: m.ok, error: m.error || '', copied: m.copied || 0, listed: m.listed || 0, locked: m.locked || 0, redactions: m.redactions || 0, lastOk: m.lastOk || '' }));
}

function noteJson(p, v, opts = {}) {
	const { render = true } = opts;
	const e = idx.get(p);
	const L = A.level(e, v);
	if (L < A.TITLE) return null;
	const base = { ...entryOut(e, L), level: L, editable: L === A.WRITE };
	if (L === A.TITLE || e.kind === 'locked' || e.kind === 'file') return base;
	const text = readVault(p);
	const out = { ...base, hash: e.hash, markdown: text, visibility: A.zoneOf(p) ? 'personal' : A.visibilityOf(e), readOnly: A.isReadOnlyArea(p) };
	if (e.kind === 'canvas') { if (render) out.canvas = canvasModel(text, p, v); return out; }
	if (e.kind === 'base') { if (render) { const r = baseRun(text, v, { view: opts.view || '', basePath: p }); out.html = baseHtml(r, v, { path: p }); out.views = r.views; out.view = r.view?.name; } return out; }
	if (render) {
		if (e.kind === 'note') {
			const r = renderMarkdown(text, { ...linkEnv(v, p), tasks: L === A.WRITE });
			out.html = r.html; out.outline = r.outline; out.fm = r.fm;
			if (r.cssclasses.length) out.cssclasses = r.cssclasses;
			out.count = wordCount(splitFrontMatter(text).body);
			const pr = PR.readProps(text, propTypes()); if (pr.rows.length) out.props = pr.rows;
			const dd = dailyDateOf(p);
			if (dd) out.daily = { date: D.iso(dd), prev: D.iso(D.addDays(dd, -1)), next: D.iso(D.addDays(dd, 1)) };
		}
		else out.html = renderPlain(text);
		out.backlinks = backlinksFor(p, v);
		const z = A.zoneOf(p); if (z) out.personal = { root: z.root, section: z.section, mode: A.sectionMode(z.owner, z.section) };
	}
	return out;
}

function llmsTxt(v) {
	const c = config();
	const items = visible(v).filter(({ L, e }) => L >= A.READ && (e.kind === 'note' || e.kind === 'text')).map(({ e }) => e).sort((a, b) => a.path.localeCompare(b.path));
	const groups = new Map();
	for (const e of items) { const s = e.path.split('/'); const g = A.isReadOnlyArea(e.path) ? s.slice(0, 2).join('/') : (s.length > 1 ? s[0] : '(top level)'); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(e); }
	const u = c.baseUrl;
	let t = `# ${c.siteName}\n\n> ${String(c.description).replace(/\n/g, ' ')}\n\n`;
	t += `Authenticate with \`Authorization: Bearer <token>\`. Everything is read-only JSON or raw markdown.\n\n## API\n\n`;
	t += `- [List](${u}/api/v1/notes?limit=200): notes and documents (path, title, tags, size, mtime); page with \`cursor\` from \`next\`; filter with \`prefix=\` and \`kind=note|text|file|locked\`\n`;
	t += `- [Search](${u}/api/v1/search?q=term): full-text search with snippets; \`limit\`, \`offset\`, \`prefix\`\n`;
	t += `- [Note](${u}/api/v1/note?path=PATH): JSON with markdown, front-matter, backlinks and outline (\`render=0\` skips HTML)\n`;
	t += `- [Raw](${u}/api/v1/raw?path=PATH): the markdown file itself\n`;
	t += `- [File](${u}/api/v1/file?path=PATH): a picture, sound, video or PDF, as it is\n`;
	t += `- [Tags](${u}/api/v1/tags), [Recent](${u}/api/v1/recent), [Graph](${u}/api/v1/graph), [Backlinks](${u}/api/v1/backlinks?path=PATH) (with the linking line as \`context\`), [Outgoing links](${u}/api/v1/outgoing?path=PATH) (unresolved ones marked \`missing\`), [Random note](${u}/api/v1/random), [Properties](${u}/api/v1/properties) (every front-matter property with its type and count), [Base view](${u}/api/v1/base?path=PATH.base&view=NAME) (an Obsidian Bases view as rows; \`format=csv\`), [Tasks](${u}/api/v1/tasks?status=open) (\`- [ ]\` lines by note; \`status=open|done|all\`, \`before=YYYY-MM-DD\`, \`q\`), [Calendar](${u}/api/v1/calendar?month=YYYY-MM) (daily notes and tasks due), [Bookmarks](${u}/api/v1/bookmarks), [Trash](${u}/api/v1/trash) (deleted in the last 30 days; POST /api/v1/trash/restore {path} with write access), [AI preferences](${u}/api/v1/ai-preferences) (how the person likes AI agents to work and respond: a guide; read it first), graph \`?orphans=1\` or \`?path=PATH&depth=1-3\`\n\n`;
	for (const [g, list] of groups) {
		t += `## ${g} (${list.length})\n\n`;
		for (const e of list.slice(0, 400)) t += `- [${e.title.replace(/[\[\]]/g, '')}](${u}/api/v1/raw?path=${encodeURIComponent(e.path)}): ${e.path}\n`;
		if (list.length > 400) t += `- … ${list.length - 400} more: ${u}/api/v1/notes?prefix=${encodeURIComponent(g)}\n`;
		t += '\n';
	}
	return t;
}

// ---- Writing ----
function checkWritablePath(p, v) {
	if (!p || !/\.(md|base|canvas)$/i.test(p)) throw httpError(400, 'Notes are .md files');
	checkWritableAny(p, v);
}
/** May the viewer create or change the file at p (any kind)? */
function checkWritableAny(p, v) {
	if (!p) throw httpError(400, 'path required');
	if (A.isReadOnlyArea(p)) throw httpError(403, 'This folder holds copies from elsewhere; edit them at their source');
	const parts = p.split('/');
	if (parts.some((s) => s.startsWith('.') || s.length > 120)) throw httpError(400, 'Folder and file names cannot start with a dot');
	// Folder rules come first and never look at what exists, so a refusal says nothing about hidden notes.
	const cap = A.folderCap(v, p);
	if (cap === A.NONE) throw httpError(403, 'You cannot create notes here');
	if (cap < A.WRITE) throw httpError(403, idx.get(p) && A.level(idx.get(p), v) >= A.TITLE ? 'You cannot edit this note' : 'You cannot create notes here');
	// An existing note the viewer can't see is answered exactly like a missing one (no "cannot edit this note").
	const e0 = idx.get(p), e = e0 && A.level(e0, v) >= A.TITLE ? e0 : null;
	if (e) { if (A.level(e, v) < A.WRITE) throw httpError(403, 'You cannot edit this note'); return; }
	const refuse = () => httpError(403, v.kind === 'token' ? 'This token cannot write there' : 'You cannot create notes here');
	if (v.kind === 'token') { if (!A.tokenCanWrite(v, p) || e0) throw refuse(); return; }
	// New note: editors anywhere outside Personal zones; a zone only by its owner.
	const z = A.zoneOf(p);
	if (z ? !(v.kind === 'local' || (v.kind === 'person' && v.uid === z.owner && v.allowed)) : !v.editor) throw refuse();
	if (e0) throw refuse();
}

/** The list is only refreshed now and then, so a note put or changed on the disk by something else can be missing from it.
 *  Before a save, look at the file itself; if it isn't the version we know, take it in and keep it in the history first.
 *  (2026-12-23: adding a line to such a note replaced the whole note.) */
async function freshen(p) {
	const f = p && vaultFile(p); let now = null;
	try { if (f && fs.statSync(f).isFile()) now = sha256(readVault(p)).slice(0, 16); } catch { /* no such file */ }
	if (now === (idx.get(p)?.hash ?? null)) return;
	idx.update();
	await gitv.commitOutside();
}

async function saveNote(p, content, v, { baseHash, message, allowRedact, autosave = false }) {
	await freshen(p);
	checkWritablePath(p, v);
	if (typeof content !== 'string' || content.length > 2 * 1024 * 1024) throw httpError(400, 'Content missing or too large');
	const e = idx.get(p);
	if (e && baseHash !== undefined && baseHash !== e.hash) {
		const cur = readVault(p);
		if (sha256(cur).slice(0, 16) !== baseHash) throw Object.assign(httpError(409, 'This note changed since you opened it'), { extra: { conflict: true, hash: e.hash } });
	}
	if (!e && baseHash) throw Object.assign(httpError(409, 'This note was deleted or moved since you opened it'), { extra: { conflict: true } });
	// Obsidian formats must stay readable by Obsidian: refuse a .base that isn't YAML or a .canvas that isn't JSON.
	if (/\.base$/i.test(p)) { try { const y = YAML.parse(content); if (y !== null && (typeof y !== 'object' || Array.isArray(y))) throw new Error('x'); } catch { throw httpError(422, 'A .base file must be valid YAML (a map of settings)'); } }
	if (/\.canvas$/i.test(p)) { try { const j = JSON.parse(content || '{}'); if (typeof j !== 'object' || Array.isArray(j) || j === null) throw new Error('x'); } catch { throw httpError(422, 'A .canvas file must be valid JSON Canvas'); } }
	const r = redact(content);
	if (r.count && !allowRedact) throw Object.assign(httpError(422, 'Secret-looking text found'), { extra: { secrets: r.count } });
	const text = r.count ? r.text : content;
	const f = vaultFile(p); if (!f) throw httpError(400, 'bad path');
	await quota.serial(() => {
		const bytes = Buffer.byteLength(text);
		quota.checkRoom(bytes);
		fs.mkdirSync(path.dirname(f), { recursive: true });
		const tmp = f + '.tmp-' + process.pid;
		fs.writeFileSync(tmp, text);
		fs.renameSync(tmp, f);
		quota.added(bytes);
	});
	// Autosaves while typing: one history version per editing session (the same person's saves of this note within
	// 10 minutes are folded into the last version, if nothing else was saved in between).
	const rev = await gitv.commit([p], message || `${e ? 'Edit' : 'Create'} ${p}`, v, autosave && e ? { foldWithinMs: 10 * 60000, foldSubject: `Edit ${p}` } : {});
	idx.update();
	return { path: p, hash: idx.get(p)?.hash, rev, redacted: r.count || 0 };
}

// ---- Trash (recently deleted): built from the history, so nothing extra is stored. Kept 30 days in this list;
// the history itself keeps old versions until "Clear history". Every item is checked with the viewer's rights on the
// deleted note as it was (front-matter visibility included); hidden items look exactly like items that never existed. ----
const TRASH_DAYS = 30;
async function trashList(v) {
	const out = [];
	for (const it of await gitv.deleted(TRASH_DAYS)) {
		if (out.length >= 200) break;
		const p = it.path;
		if (!p || p.split('/').some((x) => x.startsWith('.')) || idx.get(p) || fs.existsSync(vaultFile(p) || '/nonexistent-x')) continue;
		const note = /\.(md|base|canvas)$/i.test(p);
		if (!note && !(idx.IMAGE_EXT.test(p) || idx.MEDIA_EXT.test(p))) continue;
		let L, title = p.split('/').pop().replace(/\.(md|markdown|base|canvas)$/i, '');
		if (note) {
			let text = ''; try { text = (await gitv.before(p, it.rev)).toString('utf8'); } catch { continue; }
			const fm = /\.md$/i.test(p) ? splitFrontMatter(text).fm : {};
			L = A.level({ path: p, kind: /\.base$/i.test(p) ? 'base' : /\.canvas$/i.test(p) ? 'canvas' : 'note', is_dir: false, fm }, v);
			if (typeof fm.title === 'string' && fm.title.trim()) title = fm.title.trim().slice(0, 200);
		} else L = attachmentLevel(p, v);
		if (L < A.READ) continue;
		let canRestore = true; try { if (note) checkWritablePath(p, v); else { if (v.kind === 'token') throw new Error('x'); checkWritableAny(p, v); } } catch { canRestore = false; }
		out.push({ path: p, title, kind: note ? 'note' : 'file', deletedAt: it.at, by: it.author, rev: it.rev, canRestore });
	}
	return out;
}
async function trashRestore(p, v) {
	const it = (await trashList(v)).find((x) => x.path === p);
	if (!it) throw httpError(404, 'Not in the trash');
	if (!it.canRestore) throw httpError(403, v.kind === 'token' ? 'This token cannot write there' : 'You cannot restore this here');
	const buf = await gitv.before(p, it.rev);
	if (it.kind === 'note') return { ...(await saveNote(p, buf.toString('utf8'), v, { message: `Restore ${p}`, allowRedact: true })), restored: true };
	const f = vaultFile(p); if (!f) throw httpError(400, 'bad path');
	await quota.serial(() => { quota.checkRoom(buf.length); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); quota.added(buf.length); });
	const rev = await gitv.commit([p], `Restore ${p}`, v);
	idx.update();
	return { path: p, rev, restored: true };
}

// ---- dnAI-e (and other) imports ----
const IMPORT_KINDS = new Set(['note', 'memory', 'chat', 'document']);
async function importItems(body, v) {
	const src = String(body.source || 'dnai-e').toLowerCase();
	if (!/^[a-z0-9-]{2,30}$/.test(src) || !(v.scopes?.import || []).includes(src)) throw httpError(403, 'This token cannot import from that source');
	const items = Array.isArray(body.items) ? body.items : [];
	const deleted = Array.isArray(body.deleted) ? body.deleted : [];
	if (items.length > 200 || deleted.length > 500) throw httpError(413, 'At most 200 items (and 500 deletions) per request');
	const incoming = items.reduce((n, it) => n + (typeof it?.markdown === 'string' ? Buffer.byteLength(it.markdown) : 0), 0);
	quota.checkRoom(incoming);
	quota.added(incoming);
	const mapFile = path.join(VAULT, '.notes', `import-${src}.json`);
	fs.mkdirSync(path.dirname(mapFile), { recursive: true });
	let map = {};
	try { map = JSON.parse(fs.readFileSync(mapFile, 'utf8')); } catch { /* new */ }
	const label = src === 'dnai-e' ? 'dnAI-e' : src;
	const personalRoot = ownZones(v.uid)[0] || 'Personal';
	const touched = new Set(); const results = []; let redactions = 0;
	for (const it of items) {
		const id = String(it.id || '').slice(0, 120);
		if (!/^[A-Za-z0-9._:-]{1,120}$/.test(id)) { results.push({ id, error: 'bad id' }); continue; }
		const kind = IMPORT_KINDS.has(it.kind) ? it.kind : 'note';
		const area = it.area === 'business' ? 'business' : 'personal'; // default to the private side
		const title = String(it.title || id).replace(/[\r\n]+/g, ' ').slice(0, 160);
		let md = typeof it.markdown === 'string' ? it.markdown : '';
		if (md.length > 2 * 1024 * 1024) { results.push({ id, error: 'too large' }); continue; }
		const r = redact(md); md = r.text; redactions += r.count;
		const project = it.project ? slugify(it.project) : '';
		const folder = area === 'personal'
			? `${personalRoot}/${label}/${kind === 'memory' ? 'Memory' : kind === 'chat' ? 'Chats' : kind === 'document' ? 'Documents' : 'Notes'}`
			: `${(config().readOnlyFolders || [])[0] || 'Imports'}/${label}/${project || (kind === 'document' ? 'documents' : kind + 's')}`;
		const name = `${slugify(title).slice(0, 60)}--${slugify(id).slice(0, 24)}.md`;
		const rel = `${folder}/${name}`;
		if (map[id] && map[id] !== rel) { const old = vaultFile(map[id]); if (old && fs.existsSync(old)) { fs.unlinkSync(old); pruneEmpty(map[id]); touched.add(map[id]); } }
		const fm = { title, source: label, kind, id, area, ...(it.project ? { project: String(it.project).slice(0, 80) } : {}),
			...(it.created ? { created: String(it.created).slice(0, 40) } : {}), ...(it.updated ? { updated: String(it.updated).slice(0, 40) } : {}),
			...(Array.isArray(it.tags) ? { tags: it.tags.map((t) => String(t).replace(/[^\p{L}\p{N}_\/-]/gu, '-').slice(0, 40)).slice(0, 20) } : {}) };
		const yaml = Object.entries(fm).map(([k, val]) => `${k}: ${Array.isArray(val) ? '[' + val.map((x) => JSON.stringify(x)).join(', ') + ']' : JSON.stringify(val)}`).join('\n');
		const f = vaultFile(rel); if (!f) { results.push({ id, error: 'bad path' }); continue; }
		fs.mkdirSync(path.dirname(f), { recursive: true });
		fs.writeFileSync(f, `---\n${yaml}\n---\n\n${md.trim()}\n`);
		map[id] = rel; touched.add(rel);
		results.push({ id, path: rel, redacted: r.count || undefined });
	}
	for (const idv of deleted) {
		const rel = map[String(idv)];
		if (!rel) continue;
		const f = vaultFile(rel); if (f && fs.existsSync(f)) { fs.unlinkSync(f); pruneEmpty(rel); }
		delete map[String(idv)]; touched.add(rel);
	}
	fs.writeFileSync(mapFile, JSON.stringify(map, null, 1));
	touched.add(`.notes/import-${src}.json`);
	if (touched.size) await gitv.commit([...touched], `import: ${label} ${items.length} item(s)${deleted.length ? `, ${deleted.length} removed` : ''}`, { name: label + ' import', uid: 'import' });
	idx.update();
	return { ok: true, imported: results.filter((r) => r.path).length, redactions, results };
}

// ---- HTTP ----
function themeAttr(req) {
	const t = cookies(req).dnaie_theme || '';
	return t === 'light' ? 'light' : 'dark'; // dark unless chosen otherwise (app.js honours "Follow this device")
}
function shell(req, res, v, status = 200) {
	const html = SHELL.replaceAll('{{VERSION}}', UI_VERSION).replaceAll('{{BUILD}}', BUILD).replace('{{THEME}}', themeAttr(req)).replaceAll('{{SITE}}', esc(config().siteName)).replace('{{LOCKUP}}', lockup(26)).replace('{{MARK}}', mark(28))
		.replace('{{MODE}}', v.allowed ? 'app' : 'public').replace('{{COOKIE_DOMAIN}}', esc(config().themeCookieDomain || ''));
	baseHeaders(res);
	send(res, status, html, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
}
function page(res, status, title, bodyHtml) {
	baseHeaders(res);
	const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><meta name="robots" content="noindex,nofollow"><link rel="stylesheet" href="/static/app.css?v=${BUILD}"><link rel="stylesheet" href="/static/dnaie-theme.css?v=${BUILD}"><link rel="icon" href="/static/md-favicon.svg?v=${BUILD}" type="image/svg+xml"><link rel="icon" href="/static/md-favicon-32.png?v=${BUILD}" sizes="32x32" type="image/png"></head><body class="plainpage"><main class="card-page"><a class="brand" href="/" aria-label="dnaie_md home">${lockup(26)}</a>${bodyHtml}</main></body></html>`;
	send(res, status, html, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
}

const STATIC_TYPES = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
function serveStatic(req, res, rel) {
	const p = cleanPath(rel);
	if (!p || p === 'shell.html') return send(res, 404, 'Not found');
	const f = path.join(PUBLIC_DIR, p);
	if (!f.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send(res, 404, 'Not found');
	baseHeaders(res);
	const ct = STATIC_TYPES[path.extname(f)] || 'application/octet-stream';
	if (p.startsWith('frames/') || p.startsWith('vendor/mermaid@')) {
		// The Mermaid frame: our page frames it sandboxed (opaque origin), so it and its scripts are loaded cross-origin.
		res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
		if (p.endsWith('.html')) {
			res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'");
			res.setHeader('X-Frame-Options', 'SAMEORIGIN');
			return send(res, 200, fs.readFileSync(f), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
		}
	}
	send(res, 200, fs.readFileSync(f), { 'Content-Type': ct, 'Cache-Control': 'public, max-age=31536000, immutable' });
}

const APP_ROUTES = /^\/(?:$|n\/|f\/|search$|tags(?:\/|$)|graph$|recent$|settings$|edit\/|new$|history\/|random$|today$|daily\/|clip$|tasks$|calendar$|trash$|bookmarks$|chats(?:\/[\w-]{8,80})?$)/;

// ---- Public static folders (config mounts), e.g. a download page ----
const MOUNT_TYPES = { ...STATIC_TYPES, '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.sh': 'text/plain; charset=utf-8', '.ps1': 'text/plain; charset=utf-8',
	'.gz': 'application/gzip', '.zip': 'application/zip', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.xml': 'application/xml', '.sig': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8' };
function serveMount(req, res, prefix, dir, rest) {
	if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
	if (rest === '') return redirect(res, prefix + '/', 301);
	let rel = rest.replace(/^\//, '');
	try { rel = decodeURIComponent(rel); } catch { return send(res, 400, 'Bad path'); }
	if (rel === '' || rel.endsWith('/')) rel += 'index.html';
	const clean = cleanPath(rel);
	if (!clean || clean.split('/').some((x) => x.startsWith('.'))) return send(res, 404, 'Not found');
	const root = path.resolve(dir);
	let f = path.join(root, clean);
	if (!f.startsWith(root + path.sep)) return send(res, 404, 'Not found');
	if (fs.existsSync(f) && fs.statSync(f).isDirectory()) return redirect(res, prefix + '/' + clean + '/', 301);
	if (!fs.existsSync(f) && fs.existsSync(f + '.html')) f += '.html';
	if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { baseHeaders(res, { indexable: true }); return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' }); }
	baseHeaders(res, { indexable: true });
	res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
	const ext = path.extname(f).toLowerCase();
	const ct = MOUNT_TYPES[ext] || 'application/octet-stream';
	const cache = ext === '.html' || ext === '.json' || ext === '.sh' || ext === '.ps1' ? 'public, max-age=300, no-transform' : /\d{4}\.\d+\.\d+/.test(clean) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
	const extra = ['.gz', '.zip'].includes(ext) ? { 'Content-Disposition': `attachment; filename="${path.basename(f)}"` } : {};
	return send(res, 200, fs.readFileSync(f), { 'Content-Type': ct, 'Cache-Control': cache, ...extra });
}

// ---- Images in the vault (shown in notes; the viewer must be able to read the note's folder) ----
const IMG_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
	'.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac',
	'.webm': 'video/webm', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.ogv': 'video/ogg', '.pdf': 'application/pdf' };
/** Attachments in the vault (images, audio, video, PDF). The viewer must be able to read that path. Range requests
 *  (206) let audio and video seek. */
function serveVaultImage(req, res, v, rel) {
	let p; try { p = cleanPath(decodeURIComponent(rel)); } catch { p = null; }
	if (!p || !idx.isAttachment(p) || attachmentLevel(p, v) < A.READ) { baseHeaders(res); return send(res, 404, 'Not found'); }
	const f = vaultFile(p);
	let st; try { st = f && fs.statSync(f); } catch { st = null; }
	if (!st || !st.isFile() || st.size > 200 * 1024 * 1024) { baseHeaders(res); return send(res, 404, 'Not found'); }
	baseHeaders(res);
	const type = IMG_TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream';
	const h = { 'Content-Type': type, 'Cache-Control': 'private, max-age=300', 'Accept-Ranges': 'bytes' };
	if (type === 'image/svg+xml') {
		// SVG can carry script: opened directly it runs in a sandbox with no script, no fetches and no framing (2026.12.19).
		res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox; frame-ancestors 'none'");
		h['Content-Disposition'] = `inline; filename="${p.split('/').pop().replace(/[^\w. -]/g, '_')}"`;
	}
	if (type === 'application/pdf') {
		h['Content-Disposition'] = `inline; filename="${p.split('/').pop().replace(/[^\w. -]/g, '_')}"`;
		// Our own pages may show it in a frame (desktop PDF viewer); nobody else may.
		res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'");
		res.setHeader('X-Frame-Options', 'SAMEORIGIN');
	}
	const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
	if (m && (m[1] || m[2])) {
		let start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]));
		let end = m[1] && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
		if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
		res.writeHead(206, { ...h, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
		if (req.method === 'HEAD') return res.end();
		return fs.createReadStream(f, { start, end }).pipe(res);
	}
	if (st.size > 25 * 1024 * 1024) { res.writeHead(200, { ...h, 'Content-Length': st.size }); return req.method === 'HEAD' ? res.end() : fs.createReadStream(f).pipe(res); }
	return send(res, 200, fs.readFileSync(f), h);
}

function checkCsrf(req, session) {
	const origin = req.headers.origin;
	if (origin && origin !== config().baseUrl) throw httpError(403, 'Cross-site request refused');
	if (!origin && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') throw httpError(403, 'Cross-site request refused');
	const t = String(req.headers['x-csrf-token'] || '');
	if (!session || t.length !== session.csrf.length || t !== session.csrf) throw httpError(403, 'Security check failed; reload the page');
}

async function api(req, res, url, ctx) {
	const { viewer: v, session, token } = ctx;
	const p0 = url.pathname;
	const q = url.searchParams;
	const method = req.method;
	if (ctx.badToken) return json(res, 401, { error: 'invalid or revoked token' });
	if (p0 === '/api/ui-version') return json(res, 200, { version: UI_VERSION });
	const mode = authMode();
	// A hosted workspace has exactly one person (its owner); people and install settings belong to the service.
	if (mode === 'hosted' && /^\/api\/v1\/(people|install)(\/|$)/.test(p0)) return json(res, 404, { error: 'Not found' });
	const publicMode = !v.allowed && v.kind === 'anon' && config().public.enabled;
	if (!v.allowed && !publicMode) return json(res, session ? 403 : 401, { error: session ? 'Your account does not have access yet' : 'Sign in first', login: '/auth/login' });
	// Tokens may write only through these, and only with a write scope (checked per path in saveNote).
	const tokenWrite = !!token && ['/api/v1/note', '/api/v1/notes/batch', '/api/v1/note/append', '/api/v1/daily', '/api/v1/ai-preferences', '/api/v1/trash/restore'].includes(p0) && (token.scopes.write || []).length > 0;
	if (token && method !== 'GET' && method !== 'HEAD' && p0 !== '/api/v1/import' && !tokenWrite) return json(res, 405, { error: 'This token is read-only' });
	const write = method !== 'GET' && method !== 'HEAD';
	if (write && p0 !== '/api/v1/import') {
		if (token) { if (!rateLimit('tw:' + token.id, 60, 30)) throw httpError(429, 'Too many changes; wait a minute'); }
		else {
			if (!session) throw httpError(401, 'Sign in first');
			checkCsrf(req, session);
			// Upload pieces have their own pace: a large export is hundreds of them.
			if (p0 === '/api/v1/chat-import/chunk' ? !rateLimit('ci:' + session.id, 240, 60) : !rateLimit('w:' + session.id, 60, 30)) throw httpError(429, 'Too many changes; wait a minute');
		}
	}
	const path_ = () => { const p = cleanPath(q.get('path') || ''); if (!p) throw httpError(400, 'path required'); return p; };
	const notFound = () => json(res, 404, { error: 'Not found' });

	switch (`${method} ${p0}`) {
	case 'GET /api/v1/me': {
		const c = config();
		const oidc = mode === 'oidc';
		const lim = A.restricted(v) ? 0 : quota.limit();
		return json(res, 200, { kind: v.kind, uid: v.uid, name: v.name || '', editor: v.editor, team: v.team, csrf: session?.csrf, version: VERSION, personalRoots: ownZones(v.uid), owner: !!v.owner || v.kind === 'local',
			mode, hosted: mode === 'hosted', workspace: WORKSPACE, people: (mode === 'local' || oidc) && !!v.owner, quota: lim, used: lim ? quota.usage() : 0, restricted: A.restricted(v), readOnlyRules: A.readOnlyRuleFolders(v),
			exposed: mode === 'none' && (!!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) || (!isLoopback(req) && INSTALL !== 'docker')), uploads: true, chats: !!session && visible(v).some(({ e, L }) => L >= A.READ && chats.isTranscript(e)), export: !!session && v.editor, editorMode: v.uid ? A.getPrefs(v.uid).editor || '' : '', gettingStarted: v.uid ? A.getPrefs(v.uid).gettingStarted || '' : '',
			privateFolders: (v.owner || v.kind === 'local') && !A.restricted(v) ? A.privateFolders() : [],
			publicEnabled: !!c.public.enabled, issuer: oidc ? c.oidc.issuer : '', siteName: c.siteName, description: c.description, history: gitv.enabled(), hubSync: oidc && !!c.hubSync && !auth.isPublicClient(),
			hubLogout: oidc && !auth.isPublicClient(), cookieDomain: c.themeCookieDomain || '', appsUrl: oidc && auth.isPublicClient() ? `${c.oidc.issuer}/wp-login.php?action=dnaie_account&tab=apps` : '', readOnlyFolders: c.readOnlyFolders || [] });
	}
	case 'GET /api/v1/usage': if (A.restricted(v)) return notFound(); return json(res, 200, { quota: quota.limit(), used: quota.usage(true) });
	case 'POST /api/v1/upload': {
		if (token || !session) throw httpError(403, 'Uploads need a signed-in person');
		const cu = config().uploads || {};
		const max = Math.max(1, Number(cu.maxBytes) || 10485760);
		const m = /^(.{1,80}?)\.(png|jpe?g|gif|webp|avif|svg|ico|mp3|m4a|ogg|wav|flac|webm|mp4|mov|pdf)$/i.exec(String(q.get('name') || '').trim());
		if (!m) throw httpError(415, 'Only images, audio, video or PDF files can be uploaded');
		const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase();
		// Folder: ?dir=, else Obsidian's attachmentFolderPath (./x = next to the note), else uploads.folder.
		let obs = '';
		try { obs = String(JSON.parse(fs.readFileSync(path.join(VAULT, '.obsidian', 'app.json'), 'utf8')).attachmentFolderPath || ''); } catch { /* none */ }
		const noteDir = path.posix.dirname(cleanPath(String(q.get('note') || '')) || 'x');
		if (obs === '/' ) obs = '';
		else if (obs.startsWith('./')) obs = path.posix.normalize((noteDir === '.' ? '' : noteDir + '/') + obs.slice(2)).replace(/^\.$/, '');
		// Shared workspaces: attachments go into the note's own top folder (Projects/Attachments), so a picture in a
		// folder some members can't see never lands in a folder they can.
		const top = noteDir !== '.' ? noteDir.split('/')[0] : '';
		const fallback = top && A.restrictedMembers().length ? top + '/' + (cu.folder || 'Attachments') : (cu.folder || 'Attachments');
		const dir = cleanPath(String(q.get('dir') ?? (obs || fallback)));
		if (dir === null || dir.split('/').some((s) => s.startsWith('.') || s.length > 120)) throw httpError(400, 'bad folder');
		if (A.folderCap(v, (dir ? dir + '/' : '') + 'file.' + ext) < A.WRITE) throw httpError(403, 'You cannot create notes here');
		const body = await readRaw(req, max);
		if (!body.length) throw httpError(400, 'The file is empty');
		const MAGIC = { png: (b) => b.length > 8 && b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG', jpg: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
			gif: (b) => /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)), webp: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
			avif: (b) => b.toString('latin1', 4, 8) === 'ftyp' && /^avi[fs]$/.test(b.toString('latin1', 8, 12)),
			mp3: (b) => b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0), m4a: (b) => b.toString('latin1', 4, 8) === 'ftyp',
			mp4: (b) => b.toString('latin1', 4, 8) === 'ftyp', mov: (b) => b.toString('latin1', 4, 8) === 'ftyp' || b.toString('latin1', 4, 8) === 'moov',
			ogg: (b) => b.toString('latin1', 0, 4) === 'OggS', wav: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE',
			flac: (b) => b.toString('latin1', 0, 4) === 'fLaC', webm: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
			pdf: (b) => b.toString('latin1', 0, 5) === '%PDF-',
			// SVG: text whose first element is <svg> (served sandboxed, see serveVaultImage); ICO: the icon header.
			svg: (b) => /^(\uFEFF)?\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(b.toString('utf8', 0, 4096)),
			ico: (b) => b.length > 6 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0 };
		if (!MAGIC[ext](body)) throw httpError(415, `That file is not a ${ext.toUpperCase()} file`);
		// Keep readable names ("Pasted image 20261208221500.png", as Obsidian names them); no path or link characters.
		const base = m[1].normalize('NFC').replace(/[^\p{L}\p{N} _().-]+/gu, '-').replace(/\s+/g, ' ').replace(/^[\s.-]+|[\s.-]+$/g, '').slice(0, 60) || 'file';
		let rel = '', f = null;
		for (let i = 1; i < 500; i++) {
			rel = (dir ? dir + '/' : '') + base + (i > 1 ? '-' + i : '') + '.' + ext;
			f = vaultFile(rel);
			if (!f) throw httpError(400, 'bad path');
			if (!fs.existsSync(f)) break;
		}
		checkWritableAny(rel, v);
		await quota.serial(() => {
			quota.checkRoom(body.length);
			fs.mkdirSync(path.dirname(f), { recursive: true });
			fs.writeFileSync(f, body, { flag: 'wx' });
			quota.added(body.length);
		});
		await gitv.commit([rel], `Upload ${rel}`, v);
		idx.update();
		const bn = rel.split('/').pop();
		const unique = !A.restricted(v) && idx.attachmentPaths().filter((x) => x.split('/').pop().toLowerCase() === bn.toLowerCase()).length === 1;
		return json(res, 200, { path: rel, embed: `![[${unique ? bn : rel}]]` });
	}
	case 'GET /api/v1/export': {
		if (!session || !v.editor) return notFound();
		if (!rateLimit('export:' + (session.id || v.uid), 4, 3)) throw httpError(429, 'Wait a minute before exporting again');
		const files = [];
		(function walk(abs, rel) {
			let list; try { list = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
			for (const d of list) {
				if (d.name.startsWith('.') || d.isSymbolicLink()) continue;
				const r = rel ? rel + '/' + d.name : d.name;
				if (d.isDirectory()) walk(path.join(abs, d.name), r);
				else if (d.isFile() && !/\.tmp-\d+$/.test(d.name)) files.push(r);
			}
		})(VAULT, '');
		const stamp = new Date().toISOString().slice(0, 10);
		res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="dnaie_md-${stamp}.zip"`, 'Cache-Control': 'no-store' });
		const z = zipWriter((b) => res.write(b));
		for (const r of files.sort()) {
			const e = idx.get(r) || { path: r, kind: isMarkdown(r) ? 'note' : isTextDoc(r.split('/').pop()) ? 'text' : 'file', is_dir: false, fm: {} };
			if (idx.isAttachment(r) ? attachmentLevel(r, v) < A.READ : A.level(e, v) < A.READ) continue;
			const f = vaultFile(r); if (!f) continue;
			try { const st = fs.statSync(f); z.add(r, fs.readFileSync(f), st.mtimeMs); } catch { /* changed meanwhile */ }
		}
		z.end();
		return res.end();
	}
	case 'POST /api/v1/history/clear': {
		if (!(v.owner || v.kind === 'local') || !session) throw httpError(403, 'Only the owner can do that');
		if (!gitv.enabled()) throw httpError(400, 'History is off here');
		const rev = await gitv.reset(v);
		quota.recount();
		return json(res, 200, { ok: true, rev, used: quota.usage(true) });
	}
	case 'POST /api/v1/account/password': {
		if (mode !== 'local' || !session || v.kind !== 'person') return notFound();
		if (!rateLimit('pw:' + v.uid, 5, 5)) throw httpError(429, 'Too many tries; wait a minute');
		const b = await readJson(req);
		const row = open().prepare('SELECT username FROM local_users WHERE uid = ?').get(v.uid);
		if (!row || !(await pw.verify(row.username, String(b.current || '')))) throw httpError(403, 'The current password is not right');
		await pw.setPassword(v.uid, String(b.next || ''));
		auth.endSessionsOf(v.uid);
		const s = auth.createSession({ uid: v.uid, name: row.username });
		return json(res, 200, { ok: true }, { 'Set-Cookie': s.setCookie });
	}
	case 'GET /api/v1/tree': {
		const d = cleanPath(q.get('dir') || '');
		if (d === null) throw httpError(400, 'bad dir');
		return json(res, 200, { dir: d, items: tree(d, v) });
	}
	case 'GET /api/v1/notes': {
		const prefix = cleanPath(q.get('prefix') || '') ?? '';
		const kind = q.get('kind') || '';
		const limit = Math.max(1, Math.min(500, Number(q.get('limit')) || 100));
		const cursor = q.get('cursor') || '';
		const list = visible(v).filter(({ e, L }) => L >= A.TITLE && (!prefix || e.path === prefix || e.path.startsWith(prefix + '/')) && (!kind || e.kind === kind) && (!cursor || e.path > cursor))
			.sort((a, b) => (a.e.path < b.e.path ? -1 : 1));
		const page_ = list.slice(0, limit).map(({ e, L }) => entryOut(e, L));
		return json(res, 200, { items: page_, next: list.length > limit ? page_[page_.length - 1].path : null, total: list.length });
	}
	case 'GET /api/v1/note': {
		const p = path_();
		// ?chat=1: a transcript is shown as its conversation, so the note itself needn't be rendered or sent.
		const te = q.get('chat') === '1' && session ? idx.get(p) : null;
		if (te && chats.isTranscript(te) && A.level(te, v) >= A.READ) return json(res, 200, { ...entryOut(te, A.READ), chat: String(te.fm.chat_id), editable: A.level(te, v) === A.WRITE });
		const n = noteJson(p, v, { render: q.get('render') !== '0', view: q.get('view') || '' });
		return n ? json(res, 200, n) : notFound();
	}
	case 'GET /api/v1/raw': {
		const p = path_(); const e = idx.get(p);
		if (!e || A.level(e, v) < A.READ || !['note', 'text', 'base', 'canvas'].includes(e.kind)) return notFound();
		return send(res, 200, readVault(p), { 'Content-Type': (e.kind === 'note' ? 'text/markdown' : e.kind === 'canvas' ? 'application/json' : 'text/plain') + '; charset=utf-8', 'Cache-Control': 'no-store' });
	}
	case 'GET /api/v1/file': {
		// A picture, sound, video or PDF, for tokens too (a session uses /file/ in the page). A token must also be able to
		// read every note that uses the file: a picture in a shared folder that belongs to a private note stays private.
		const p = path_();
		if (token && p && idx.isAttachment(p)) for (const src of idx.attachmentRefs(p)) if (levelOf(src, v) < A.READ) return notFound();
		return serveVaultImage(req, res, v, encodeURIComponent(p || ''));
	}
	case 'GET /api/v1/search': {
		const pre = cleanPath(q.get('prefix') || '') ?? '';
		const opts = { limit: Math.min(100, Number(q.get('limit')) || 20), offset: Math.max(0, Number(q.get('offset')) || 0), prefix: pre, sort: String(q.get('sort') || '') };
		const f = metaFilters(q);
		// With project/area/status/tag filters (or meta=1): front-matter, description and alias matches too, for agents.
		if (f || q.get('meta') === '1') return json(res, 200, metaSearch(q.get('q') || '', v, f, opts));
		return json(res, 200, search(q.get('q') || '', v, opts));
	}
	case 'GET /api/v1/workspaces': return json(res, 200, { workspaces: [{ id: WORKSPACE || 'local', name: config().siteName, home: true }] });
	case 'GET /api/v1/find': return json(res, 200, { q: q.get('q') || '', items: findNotes(q.get('q') || '', v, { limit: Math.min(50, Number(q.get('limit')) || 10), filters: metaFilters(q) }) });
	case 'GET /api/v1/project': return json(res, 200, projectLookup(q.get('name') || '', v));
	case 'GET /api/v1/daily': {
		const t = D.fromIso(q.get('date')) || (() => { const n = nowFrom({}); return { y: n.y, m: n.m, d: n.d }; })();
		const p = dailyPath(t);
		if (!p) throw httpError(400, 'The daily-notes folder or format is not usable');
		const e = idx.get(p); const L = e ? A.level(e, v) : A.NONE;
		const nav = { date: D.iso(t), prev: D.iso(D.addDays(t, -1)), next: D.iso(D.addDays(t, 1)) };
		return json(res, 200, { path: p, exists: L >= A.TITLE, writable: L >= A.TITLE ? L === A.WRITE : A.folderCap(v, p) === A.WRITE, ...nav });
	}
	case 'GET /api/v1/switch': return json(res, 200, { items: switcher(q.get('q'), v) });
	case 'GET /api/v1/tags': {
		const counts = new Map();
		for (const { e, L } of visible(v)) if (L >= A.READ) for (const t of e.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
		return json(res, 200, { tags: [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)) });
	}
	case 'GET /api/v1/tag': {
		const t = String(q.get('name') || '').toLowerCase();
		const items = visible(v).filter(({ e, L }) => L >= A.READ && (e.tags || []).some((x) => x.toLowerCase() === t || x.toLowerCase().startsWith(t + '/'))).map(({ e, L }) => entryOut(e, L));
		return json(res, 200, { tag: t, items: items.sort((a, b) => b.mtime - a.mtime).slice(0, 500) });
	}
	case 'GET /api/v1/recent': {
		const lim = Math.min(200, Number(q.get('limit')) || 40);
		const items = visible(v).filter(({ e, L }) => L >= A.TITLE && (e.kind === 'note' || e.kind === 'text') && (token || !chats.isImported(e))).sort((a, b) => b.e.mtime - a.e.mtime).slice(0, lim).map(({ e, L }) => entryOut(e, L));
		return json(res, 200, { items });
	}
	case 'GET /api/v1/backlinks': { const p = path_(); if (levelOf(p, v) < A.TITLE) return notFound(); return json(res, 200, backlinksFor(p, v)); }
	case 'GET /api/v1/unlinked': { const p = path_(); if (levelOf(p, v) < A.READ) return notFound(); return json(res, 200, { items: unlinked(p, v) }); }
	case 'GET /api/v1/outgoing': {
		// Links from this note: resolved ones the viewer may see, plus unresolved [[targets]] (with a create link).
		const p = path_(); if (levelOf(p, v) < A.READ) return notFound();
		const items = []; const seen = new Set(); let privateCount = 0;
		const kn = keepNote(v), kf = keepFile(v);
		for (const r0 of idx.outlinkDetail(p)) {
			// A link stored as pointing at a hidden note goes to a visible namesake for this viewer, if there is one.
			const r = r0.dst && r0.kind === 'wiki' && !kn(r0.dst) ? { ...r0, dst: idx.resolveWiki(r0.raw, p, kn) } : r0;
			// Links into hidden notes are keyed like missing ones (by their text), so grouping can't show they share a target.
			const hid = r.dst && A.level(idx.get(r.dst), v) < A.TITLE && looksMissing(r.dst);
			const key = r.dst && !hid ? r.dst : 'raw:' + r.raw.toLowerCase();
			if (seen.has(key)) continue; seen.add(key);
			if (!r.dst) { if (r.kind === 'wiki' && !idx.resolveMedia(r.raw, p, kf) && !idx.resolveImage(r.raw, p, true, undefined, kf)) items.push({ raw: r.raw, missing: true }); continue; }
			if (r.dst === p) continue;
			const e = idx.get(r.dst); const L = A.level(e, v);
			if (L >= A.TITLE) items.push({ path: r.dst, title: e.title, raw: r.raw });
			else if (looksMissing(r.dst)) { if (r.kind === 'wiki') items.push({ raw: r.raw, missing: true }); }
			else if (A.personalLinkMode(r.dst) === 'stub') privateCount++;
		}
		return json(res, 200, { items, privateCount });
	}
	case 'POST /api/v1/daily': {
		// Open (or create from its template) the daily note for a date in the person's own time zone.
		const b = await readJson(req);
		const t = D.fromIso(b.date) || (() => { const n = nowFrom(b); return { y: n.y, m: n.m, d: n.d }; })();
		const p = dailyPath(t);
		if (!p) throw httpError(400, 'The daily-notes folder or format is not usable');
		if (A.folderCap(v, p) === A.NONE) throw httpError(403, 'You cannot create notes here');
		const e = idx.get(p);
		const nav = { date: D.iso(t), prev: D.iso(D.addDays(t, -1)), next: D.iso(D.addDays(t, 1)) };
		if (e) { if (A.level(e, v) < A.TITLE) { checkWritablePath(p, v); throw httpError(403, 'You cannot create notes here'); } return json(res, 200, { path: p, created: false, ...nav }); }
		if (b.create === false) return json(res, 200, { path: p, exists: false, ...nav });
		const c = dailyConf(), tc = templatesConf();
		const tpl = c.template ? templateText(c.template, v) : null;
		const now = { ...nowFrom(b), y: t.y, m: t.m, d: t.d };
		const title = mdExt(p.split('/').pop());
		const content = tpl !== null ? D.fillTemplate(tpl, { title, now, dateFormat: tc.dateFormat, timeFormat: tc.timeFormat }) : `# ${title}\n\n`;
		const r = await saveNote(p, content, v, { message: `Daily note ${title}` });
		return json(res, 200, { path: r.path, created: true, ...nav });
	}
	case 'GET /api/v1/templates': {
		const tc = templatesConf();
		const pre = tc.folder ? tc.folder + '/' : '';
		const items = visible(v).filter(({ e, L }) => L >= A.READ && e.kind === 'note' && (!pre || e.path.startsWith(pre))).map(({ e }) => ({ path: e.path, title: e.title })).sort((a, b) => a.path.localeCompare(b.path)).slice(0, 300);
		return json(res, 200, { folder: tc.folder, items, newNote: v.uid ? A.getPrefs(v.uid).newNoteTemplate || '' : '' });
	}
	case 'POST /api/v1/template/apply': {
		// Fill a template ({{title}}, {{date}}, {{time}}, {{date:FORMAT}}) and merge it into the given note text.
		const b = await readJson(req, 3 * 1024 * 1024);
		const tpl = templateText(b.template, v);
		if (tpl === null) return notFound();
		const tc = templatesConf();
		const filled = D.fillTemplate(tpl, { title: String(b.title || '').slice(0, 200), now: nowFrom(b), dateFormat: tc.dateFormat, timeFormat: tc.timeFormat });
		return json(res, 200, mergeTemplate(String(b.content ?? ''), filled, b.at));
	}
	case 'GET /api/v1/random': {
		const list = visible(v).filter(({ e, L }) => L >= A.READ && e.kind === 'note');
		if (!list.length) return notFound();
		return json(res, 200, { path: list[Math.floor(Math.random() * list.length)].e.path });
	}
	case 'POST /api/v1/note/task': {
		// Tick or untick one task. index = the checkbox number, line = its body line (both must still match).
		const b = await readJson(req); const p = cleanPath(String(b.path || ''));
		const e = p && idx.get(p);
		if (!e || e.kind !== 'note' || A.level(e, v) < A.WRITE) throw httpError(403, 'You cannot edit this note');
		const text = readVault(p);
		const conflict = () => Object.assign(httpError(409, 'This note changed since you opened it; reload to see the latest'), { extra: { conflict: true, hash: e.hash } });
		if (b.baseHash !== undefined && sha256(text).slice(0, 16) !== b.baseHash) throw conflict();
		const body = splitFrontMatter(text).body;
		const fmLines = text.slice(0, text.length - body.length).split('\n').length - 1;
		const lines = taskLines(body); const line = lines[Number(b.index)];
		if (line === undefined || line < 0 || (b.line !== undefined && Number(b.line) !== line)) throw conflict();
		const all = text.split('\n'); const n = fmLines + line;
		const m = /^(\s*(?:>\s?)*\s*(?:[-*+]|\d+[.)])\s+\[)([^\]\n])(\])/u.exec(all[n] || '');
		if (!m) throw conflict();
		const next = b.done === undefined ? (m[2] === ' ' ? 'x' : ' ') : (b.done ? 'x' : ' ');
		all[n] = m[1] + next + all[n].slice(m[1].length + m[2].length);
		const r = await saveNote(p, all.join('\n'), v, { baseHash: e.hash, message: `${next === 'x' ? 'Done' : 'Reopen'}: task in ${p}` });
		return json(res, 200, { ...r, status: next });
	}
	case 'POST /api/v1/note/link-mention': {
		// Turn the first plain-text mention of target (title, file name or alias) in path into a [[link]].
		const b = await readJson(req); const p = cleanPath(String(b.path || '')); const t = cleanPath(String(b.target || ''));
		const e = p && idx.get(p), te = t && idx.get(t);
		if (!e || e.kind !== 'note' || A.level(e, v) < A.WRITE) throw httpError(403, 'You cannot edit that note');
		if (!te || A.level(te, v) < A.READ) return notFound();
		const text = readVault(p);
		if (b.baseHash !== undefined && sha256(text).slice(0, 16) !== b.baseHash) throw Object.assign(httpError(409, 'That note changed; reload'), { extra: { conflict: true } });
		const base = t.split('/').pop().replace(/\.md$/i, '');
		const names = [...new Set([te.title, base, ...fmAliases(te.fm)])].filter((x) => x.length >= 2).sort((a, c) => c.length - a.length);
		const body = splitFrontMatter(text).body; const off = text.length - body.length;
		const lines = body.split('\n'); const code = codeMask(lines);
		let pos = 0, done = null;
		for (let i = 0; i < lines.length && !done; pos += lines[i].length + 1, i++) {
			if (code[i]) continue;
			// Blank out links, code spans and comments so a mention inside them is never rewritten.
			const masked = lines[i].replace(/!?\[\[[^\]]*\]\]|\[[^\]\n]*\]\([^)\n]*\)|`[^`\n]*`|%%.*?%%|https?:\/\/\S+/g, (x) => '\0'.repeat(x.length));
			for (const nm of names) {
				const re = new RegExp(`(^|[^\\p{L}\\p{N}_])(${nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=$|[^\\p{L}\\p{N}_])`, 'iu');
				const m = re.exec(masked);
				if (m) { done = { at: off + pos + m.index + m[1].length, text: lines[i].substr(m.index + m[1].length, m[2].length) }; break; }
			}
		}
		if (!done) throw httpError(404, 'No plain mention found');
		const link = done.text === base ? `[[${base}]]` : `[[${base}|${done.text}]]`;
		const next = text.slice(0, done.at) + link + text.slice(done.at + done.text.length);
		return json(res, 200, await saveNote(p, next, v, { baseHash: e.hash, message: `Link ${base} in ${p}` }));
	}
	case 'GET /api/v1/graph': {
		const c = q.get('path') ? cleanPath(q.get('path')) : '';
		if (c && levelOf(c, v) < A.TITLE) return notFound();
		return json(res, 200, graph(v, c, Number(q.get('depth')) || 1, q.get('orphans') === '1', q.get('chats') === '1'));
	}
	// Imported chats as conversations (the Chats view). For a person signed in; the same access rules as the notes.
	case 'GET /api/v1/chats': {
		if (token || !session) return notFound();
		const rows = chats.chatRows(visible(v).filter(({ e, L }) => L >= A.READ && chats.isTranscript(e)).map(({ e }) => e));
		// ?q=: ids of the chats whose text matches (the page has the titles). Otherwise a slim list, sent on every visit.
		const words = String(q.get('q') || '').slice(0, 200);
		if (words) {
			const at = new Map(rows.flatMap((c) => c.files.map((f) => [f.path, c.id])));
			const ids = search(words, v, { limit: 600 }).results.map((r) => at.get(r.path)).filter(Boolean);
			return json(res, 200, { ids: [...new Set(ids)].slice(0, 200) });
		}
		const names = new Set(rows.map((c) => c.title));
		return json(res, 200, { chats: rows.map((c) => ({ id: c.id, title: chats.showTitle(c.title, names), updated: c.updated, ...(c.source === 'Claude' ? { source: c.source } : {}), ...(c.group ? { group: c.group } : {}) })) });
	}
	// Chats to take elsewhere: { ids, n? (one chat: the messages of the version shown), format: json | md }.
	case 'POST /api/v1/chats/export': {
		if (token || !session) return notFound();
		const b = await readJson(req, 512 * 1024); const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String))]; if (!ids.length || ids.length > 5000) throw httpError(400, 'Choose the chats first');
		const by = new Map(chats.chatRows(visible(v).filter(({ e, L }) => L >= A.READ && chats.isTranscript(e)).map(({ e }) => e)).map((r) => [r.id, r])); const rows = ids.map((i) => by.get(i)).filter(Boolean); if (!rows.length) return notFound();
		const one = (r) => chats.forExport(r, chats.parseChat(chats.ordered(r.files).map((e) => splitFrontMatter(readVault(e.path)).body)), rows.length === 1 && Array.isArray(b.n) ? b.n.slice(0, 20000).map(String) : null);
		const name = (r) => r.path.split('/').pop().replace(/\.md$/i, ''); const file = (n, type) => ({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${n.replace(/[^\w .,()-]/g, '_')}"`, 'Cache-Control': 'no-store' });
		if (b.format === 'md' && rows.length === 1) return send(res, 200, chats.asMarkdown(one(rows[0])), file(name(rows[0]) + '.md', 'text/markdown; charset=utf-8'));
		if (b.format === 'md') {
			res.writeHead(200, file(`chats-${rows.length}.zip`, 'application/zip')); const z = zipWriter((x) => res.write(x));
			for (const r of rows) z.add(name(r) + '.md', Buffer.from(chats.asMarkdown(one(r))), Date.now()); z.end(); return res.end();
		}
		// JSON is written chat by chat, so a large choice never sits in memory at once.
		res.writeHead(200, file(rows.length === 1 ? name(rows[0]) + '.json' : `chats-${rows.length}.json`, 'application/json; charset=utf-8')); res.write('{"chats":[');
		rows.forEach((r, i) => res.write((i ? ',\n' : '\n') + JSON.stringify(one(r)))); return res.end('\n]}\n');
	}
	case 'GET /api/v1/chat': {
		if (token || !session) return notFound();
		const id = String(q.get('id') || ''); const mine = visible(v).filter(({ e, L }) => L >= A.READ && chats.isTranscript(e) && String(e.fm.chat_id) === id).map(({ e }) => e);
		if (!mine.length) return notFound();
		const [row] = chats.chatRows(mine); const files = chats.ordered(mine); const c = chats.parseChat(files.map((e) => splitFrontMatter(readVault(e.path)).body));
		const want = String(q.get('n') || '').split(',').filter(Boolean).slice(0, 40);
		if (want.length) {
			const env = linkEnv(v, row.path); const html = (t) => renderMarkdown('\n' + t, env).html; const out = {};
			for (const n of want) { const m = c.msgs.get(n); if (!m) continue; const r = chats.forReading(m.text, chats.folded(m.who) && row.source === 'Claude' ? '' : row.source); out[n] = { html: r.text.trim() ? html(r.text) : '', text: r.text, sources: r.sources ? html(r.sources) : '', count: r.sources ? r.sources.split('\n- ').length : 0 }; }
			return json(res, 200, { messages: out });
		}
		const words = String(q.get('q') || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12); const hits = words.length ? [...c.msgs.values()].filter((m) => { const t = m.text.toLowerCase(); return words.every((w) => t.includes(w)); }).map((m) => m.n) : [];
		// ?path=: the note that was opened (a later part or the other versions): the message it starts with.
		const opened = q.get('path') ? files.find((e) => e.path === q.get('path')) : null; let start = '';
		if (opened && opened !== files[0]) start = chats.parseChat([splitFrontMatter(readVault(opened.path)).body]).msgs.keys().next().value || '';
		const hp = c.handover ? idx.resolveWiki(c.handover, row.path, keepNote(v)) : null;
		const names = new Set(visible(v).filter(({ e, L }) => L >= A.READ && chats.isTranscript(e)).map(({ e }) => String(e.fm.title || '')));
		return json(res, 200, { id, title: chats.showTitle(row.title, names), source: row.source, path: row.path, created: row.created, updated: row.updated, group: row.group, handover: hp && levelOf(hp, v) >= A.READ ? hp : '', paths: files.map((f) => f.path), start, segs: c.segs, msgs: [...c.msgs.values()].map(({ n, who, at }) => ({ n, who, at, fold: chats.folded(who) || undefined })), hits });
	}
	case 'GET /api/v1/tasks': {
		// Tasks from every note the viewer can read. ?status=open|done|all &before=YYYY-MM-DD &q=words &path=one note.
		const today = /^\d{4}-\d{2}-\d{2}$/.test(q.get('today') || '') ? q.get('today') : D.iso(nowFrom({}));
		const f = { status: ['open', 'done', 'all'].includes(q.get('status')) ? q.get('status') : 'open', before: /^\d{4}-\d{2}-\d{2}$/.test(q.get('before') || '') ? q.get('before') : '', q: String(q.get('q') || '').slice(0, 200) };
		const only = q.get('path') ? cleanPath(q.get('path')) : '';
		const groups = []; let total = 0;
		const limit = Math.min(2000, Number(q.get('limit')) || 500);
		for (const { e, L } of visible(v)) {
			if (L < A.READ || e.kind !== 'note' || (only && e.path !== only)) continue;
			const items = TK.sortTasks(tasksOf(e).filter((t) => TK.matchTask(t, f)), today);
			if (!items.length) continue;
			total += items.length;
			groups.push({ path: e.path, title: e.title, hash: e.hash, writable: L === A.WRITE && !token, items });
		}
		const rank = (g) => { const t = g.items[0]; return t.done ? 3 : t.due && t.due < today ? 0 : t.due ? 1 : 2; };
		groups.sort((a, b) => rank(a) - rank(b) || String(a.items[0].due || '9').localeCompare(String(b.items[0].due || '9')) || a.title.localeCompare(b.title));
		let n = 0; const out = [];
		for (const g of groups) { if (n >= limit) break; out.push(g); n += g.items.length; }
		return json(res, 200, { today, filters: f, total, groups: out });
	}
	case 'GET /api/v1/calendar': {
		// One month: daily notes (and weekly/monthly notes, Obsidian Periodic Notes names) the viewer can see, tasks due per day
		// from notes they can read. ?month=YYYY-MM.
		const m = /^(\d{4})-(\d{2})$/.exec(q.get('month') || '');
		const now = D.fromIso(q.get('today')) || nowFrom({}); const y = m ? +m[1] : now.y, mo = m ? +m[2] : now.m;
		if (mo < 1 || mo > 12 || y < 1900 || y > 2200) throw httpError(400, 'month is YYYY-MM');
		const seen = (p) => { const e = p && idx.get(p); return e && A.level(e, v) >= A.TITLE ? e : null; };
		const days = {};
		const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
		for (let d = 1; d <= last; d++) { const t = { y, m: mo, d }; const e = seen(dailyPath(t)); if (e) days[D.iso(t)] = { note: e.path }; }
		const from = D.iso({ y, m: mo, d: 1 }), to = D.iso({ y, m: mo, d: last });
		for (const { e, L } of visible(v)) {
			if (L < A.READ || e.kind !== 'note') continue;
			for (const t of tasksOf(e)) if (t.due && t.due >= from && t.due <= to && !t.done && !t.cancelled) { const k = t.due; (days[k] ||= {}).tasks = (days[k].tasks || 0) + 1; }
		}
		const c = dailyConf(); const per = (fmt, t) => { const p = cleanPath((c.folder ? c.folder + '/' : '') + D.format(t, fmt) + '.md'); return seen(p)?.path || ''; };
		const weeks = {};
		for (let d = 1; d <= last; d += 1) { const t = { y, m: mo, d }; const k = D.format(t, 'GGGG-[W]WW'); if (!(k in weeks)) weeks[k] = per('GGGG-[W]WW', t); }
		return json(res, 200, { month: `${y}-${String(mo).padStart(2, '0')}`, today: D.iso(now), days, weeks, monthNote: per('YYYY-MM', { y, m: mo, d: 1 }), canCreate: A.folderCap(v, dailyPath({ y, m: mo, d: 1 }) || '') === A.WRITE && !token });
	}
	case 'GET /api/v1/bookmarks': {
		if (!v.uid) return notFound();
		return json(res, 200, { items: bookmarksOut(A.getPrefs(v.uid).bookmarks || [], v), canImport: !!obsBookmarksAllowed(v) });
	}
	case 'POST /api/v1/bookmarks': {
		// Whole list replaced (the UI sends it after a star, drag or removal); each person has their own.
		if (!v.uid || token) throw httpError(403, 'Bookmarks belong to a signed-in person');
		const b = await readJson(req);
		let list = Array.isArray(b.items) ? b.items : A.getPrefs(v.uid).bookmarks || [];
		if (b.add) list = [...list.filter((x) => JSON.stringify(A.cleanBookmark(x)) !== JSON.stringify(A.cleanBookmark(b.add))), b.add];
		if (b.importObsidian) {
			if (!obsBookmarksAllowed(v)) throw httpError(403, 'Only the workspace owner can import Obsidian bookmarks');
			list = [...list, ...obsBookmarks()];
		}
		const cur = A.getPrefs(v.uid);
		const next = A.setPrefs(v.uid, { ...cur, bookmarks: list });
		return json(res, 200, { items: bookmarksOut(next.bookmarks || [], v) });
	}
	case 'GET /api/v1/ai-preferences': {
		// The person's AI preferences (theirs, or the token owner's): a guide for agents, not rules the server enforces.
		if (!v.uid) return notFound();
		const p = A.getPrefs(v.uid);
		return json(res, 200, { text: p.aiPrefs || '', updated: p.aiPrefsMeta?.at || 0, by: p.aiPrefsMeta?.by || '', max: 8000 });
	}
	case 'PUT /api/v1/ai-preferences': {
		// Set by the person in Settings, or by an agent token with write access (e.g. "remember that I prefer…").
		// mode "add" appends a line, "replace" (default) sets the whole text; empty clears it. Who changed it is kept.
		if (!v.uid) throw httpError(403, 'AI preferences belong to a signed-in person');
		const b = await readJson(req);
		const cur = A.getPrefs(v.uid);
		const add = String(b.text ?? '').replace(/\r\n?/g, '\n');
		const text = b.mode === 'add' ? [cur.aiPrefs || '', add.trim()].filter(Boolean).join('\n') : add;
		if (text.length > 8000) throw httpError(413, 'AI preferences can be at most 8000 characters');
		const next = A.setPrefs(v.uid, { ...cur, aiPrefs: text, aiPrefsMeta: { at: Date.now(), by: token ? `agent token "${token.name}"` : 'you, in Settings' } });
		return json(res, 200, { text: next.aiPrefs || '', updated: next.aiPrefsMeta?.at || 0, by: next.aiPrefsMeta?.by || '' });
	}
	case 'GET /api/v1/history': {
		const p = path_(); if (levelOf(p, v) < A.READ) return notFound();
		if (v.kind === 'local' || (v.owner && !A.restricted(v))) return json(res, 200, { items: await gitv.log(p, Number(q.get('limit')) || 50) });
		// Everyone else (members with folder rules, scoped tokens, people who can't read every Personal section): only
		// versions saved while the note was somewhere this viewer may read, and no messages that name folders they
		// can't read (a move from such a folder shows as "Created").
		const readable = (x) => x === p || A.level({ path: x, kind: 'note', is_dir: false, fm: {} }, v) >= A.READ;
		const hw = A.hiddenWords(v); const words = new Set(hw.words); let all = hw.all;
		if (!readable('x.md')) all = true;
		for (const e of idx.all().values()) { const top = e.path.split('/')[0]; if (e.path.includes('/') && !words.has(top) && !readable(top + '/x.md')) words.add(top); }
		const named = (s) => all || [...words].some((w) => s.toLowerCase().includes(w.toLowerCase()));
		const items = (await gitv.log(p, Number(q.get('limit')) || 50, { paths: true }))
			.filter((it) => it.path && readable(it.path))
			.map(({ path: at, from, status, ...it }) => {
				const fromOk = from && readable(from);
				const subject = !named(it.subject) && (status !== 'R' || fromOk) ? it.subject : status === 'A' || (status === 'R' && !fromOk) ? `Created ${at || p}` : status === 'R' ? `Moved ${from} to ${at}` : status === 'D' ? `Deleted ${at || p}` : `Edited ${at || p}`;
				return { ...it, subject };
			});
		return json(res, 200, { items });
	}
	case 'GET /api/v1/diff': { const p = path_(); if (levelOf(p, v) < A.READ) return notFound(); return send(res, 200, await gitv.diff(p, String(q.get('rev') || '')), { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); }
	case 'GET /api/v1/version': { const p = path_(); if (levelOf(p, v) < A.READ) return notFound(); return send(res, 200, await gitv.show(p, String(q.get('rev') || '')), { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' }); }
	case 'GET /api/v1/sources': if (!v.editor || A.restricted(v)) return notFound(); return json(res, 200, { sources: sourcesStatus() });
	case 'POST /api/v1/preview': {
		const b = await readJson(req, 3 * 1024 * 1024);
		const p = cleanPath(String(b.path || '')) || 'Notes/untitled.md';
		if (/\.base$/i.test(p)) return json(res, 200, { html: baseHtml(baseRun(String(b.content || ''), v, { basePath: p }), v, { embed: true }), outline: [], fm: {} });
		if (/\.canvas$/i.test(p)) return json(res, 200, { html: '<p class="muted">JSON Canvas: save to see the board.</p>', outline: [], fm: {} });
		const r = renderMarkdown(String(b.content || ''), linkEnv(v, p));
		return json(res, 200, { html: r.html, outline: r.outline, fm: r.fm, props: PR.readProps(String(b.content || ''), propTypes()) });
	}
	case 'POST /api/v1/props/set': {
		// Change one property in the given note text (not saved: the editor saves as usual). Only the changed bytes move.
		const b = await readJson(req, 3 * 1024 * 1024);
		const text = String(b.content ?? '');
		try {
			const out = b.remove ? PR.removeProp(text, String(b.key || '')) : PR.setProp(text, b.key, b.value, String(b.type || 'text'));
			return json(res, 200, { content: out, props: PR.readProps(out, propTypes()) });
		} catch (e) { throw httpError(422, String(e.message || 'Could not change that property').slice(0, 200)); }
	}
	case 'GET /api/v1/base': {
		// Run a base view: JSON rows (path, title, cells as text) or CSV. Only notes the caller can read.
		const p = path_(); const e = idx.get(p);
		if (!e || e.kind !== 'base' || A.level(e, v) < A.READ) return notFound();
		const out = baseRun(readVault(p), v, { view: q.get('view') || '', basePath: p });
		if (out.error) return json(res, 422, { error: out.error });
		if (q.get('format') === 'csv') return send(res, 200, baseCsv(out), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${(e.title + ' - ' + out.view.name).replace(/[^\w .-]/g, '_')}.csv"`, 'Cache-Control': 'no-store' });
		const txt = (c) => (c.unsupported ? { unsupported: true } : c.error ? { error: c.error } : BA.toText(c.v));
		return json(res, 200, { path: p, views: out.views, view: out.view, columns: out.columns, total: out.total, limited: !!out.limited, errors: out.errors, unsupportedView: out.unsupportedView,
			rows: out.rows.map((r) => ({ path: r.path, title: r.title, cells: r.cells.map(txt) })), groupBy: out.groupBy, groups: out.groups ? out.groups.map((g) => ({ label: g.label, paths: g.rows.map((r) => r.path) })) : undefined,
			summaries: out.summaries ? out.summaries.map((x) => (x ? { label: x.label, value: x.unsupported ? null : BA.toText(x.v), unsupported: !!x.unsupported || undefined } : null)) : undefined });
	}
	case 'POST /api/v1/props/type': {
		// Save a property's type for Obsidian in .obsidian/types.json (the owner only). Written when the file exists, or
		// when the owner turned on "Save property types for Obsidian" (then it is created). Other keys are kept.
		if (!(v.kind === 'local' || (v.owner && !A.restricted(v))) || !session) throw httpError(403, 'Only the owner can change property types for the vault');
		const b = await readJson(req);
		const key = String(b.key || '').trim(), type = String(b.type || '');
		if (!key || key.length > 120 || /[\r\n]/.test(key) || !PR.PROP_TYPES.includes(type)) throw httpError(400, 'bad property or type');
		const f = path.join(VAULT, '.obsidian', 'types.json');
		const exists = fs.existsSync(f);
		if (!exists && !A.getPrefs(v.uid).obsidianTypes) return json(res, 200, { written: false });
		let j = {};
		if (exists) { try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { throw httpError(422, '.obsidian/types.json is not valid JSON; fix it first'); } }
		if (!j || typeof j !== 'object' || Array.isArray(j)) j = {};
		if (!j.types || typeof j.types !== 'object') j.types = {};
		if (j.types[key] === type) return json(res, 200, { written: false, same: true });
		j.types[key] = type;
		await quota.serial(() => { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.tmp-' + process.pid; fs.writeFileSync(tmp, JSON.stringify(j, null, 2)); fs.renameSync(tmp, f); });
		await gitv.commit(['.obsidian/types.json'], `Property type: ${key} = ${type}`, v);
		return json(res, 200, { written: true });
	}
	case 'POST /api/v1/clip': {
		// Save a web page (share sheet, bookmarklet or the /clip form) as a note: the title, link and selected text, and on
		// request the page's article fetched by the server (lib/clip.mjs: https, public addresses only, size/time caps).
		if (token || !session) throw httpError(403, 'Clipping needs a signed-in person');
		const b = await readJson(req, 512 * 1024);
		const url = String(b.url || '').trim().slice(0, 2000), sel = String(b.text || '').trim().slice(0, 100000);
		if (!url && !sel) throw httpError(400, 'Nothing to clip');
		let got = null;
		if (b.fetch && url) {
			if (!rateLimit('clip:' + (session.id || v.uid), 10, 10)) throw httpError(429, 'Too many clips; wait a minute');
			try { got = await CL.clipUrl(url); } catch (e) { throw httpError(422, String(e.message || 'The page could not be clipped').slice(0, 200)); }
		}
		const title = String(b.title || got?.title || url || 'Clipping').replace(/[\r\n]+/g, ' ').trim().slice(0, 150) || 'Clipping';
		const folder = cleanPath(String(b.folder || 'Inbox').replace(/^\/+|\/+$/g, '')) || 'Inbox';
		const base = title.replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Clipping';
		let p = '';
		for (let i = 1; i < 200; i++) { p = `${folder}/${base}${i > 1 ? ' ' + i : ''}.md`; if (!idx.get(p) && !fs.existsSync(vaultFile(p) || '/nonexistent-x')) break; }
		const d = new Date(); const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
		const fm = ['---', ...(url ? [`source: ${JSON.stringify(got?.url || url)}`] : []), `clipped: ${day}`, ...(got?.byline ? [`author: ${JSON.stringify(got.byline)}`] : []), 'tags: [clipping]', '---'].join('\n');
		const body = [`# ${title}`, url ? `<${(got?.url || url).replace(/[<>\s]/g, encodeURIComponent)}>` : '', sel ? sel.split('\n').map((l) => '> ' + l).join('\n') : '', got?.markdown || ''].filter(Boolean).join('\n\n');
		const r = await saveNote(p, fm + '\n' + body + '\n', v, { message: `Clip ${url || title}`.slice(0, 200), allowRedact: true });
		return json(res, 200, { path: r.path, fetched: !!got, redacted: r.redacted });
	}
	case 'GET /api/v1/properties': {
		// Every property name in notes the viewer can read, with its type and how many notes use it.
		const types = propTypes(); const m = new Map();
		for (const { e, L } of visible(v)) {
			if (L < A.READ || e.kind !== 'note') continue;
			for (const [k, val] of Object.entries(e.fm || {})) { if (k === '_error') continue; const o = m.get(k) || { name: k, type: PR.typeOf(k, val, types), count: 0 }; o.count++; m.set(k, o); }
		}
		return json(res, 200, { properties: [...m.values()].sort((a, c) => c.count - a.count || a.name.localeCompare(c.name)).slice(0, 1000) });
	}
	case 'PUT /api/v1/note': {
		const b = await readJson(req, 3 * 1024 * 1024);
		const p = cleanPath(String(b.path || ''));
		if (!p) throw httpError(400, 'path required');
		return json(res, 200, await saveNote(p, b.content, v, { baseHash: b.baseHash, message: b.message, allowRedact: !!b.allowRedact, autosave: !!b.autosave }));
	}
	// Many notes in one request (agents writing a set of notes): the same checks as one note, one result each.
	case 'POST /api/v1/notes/batch': {
		if (!rateLimit('wb:' + (token ? token.id : session.id), 12, 6)) throw httpError(429, 'Too many changes; wait a minute');
		const b = await readJson(req, 6 * 1024 * 1024); const notes = Array.isArray(b.notes) ? b.notes : [];
		if (!notes.length || notes.length > 25) throw httpError(400, 'Send 1 to 25 notes');
		const results = [];
		for (const n of notes) {
			const p = cleanPath(String(n?.path || ''));
			try { if (!p) throw httpError(400, 'path required'); results.push({ ok: true, ...(await saveNote(p, n.content, v, { baseHash: n.baseHash, message: b.message, allowRedact: !!n.allowRedact })) }); } catch (e) {
				if (!e.status || e.status >= 500 && e.status !== 507) { console.error('batch:', e.stack || e.message); results.push({ ok: false, path: p || '', error: 'Something went wrong' }); } else results.push({ ok: false, path: p || '', error: e.message, ...(e.extra || {}) });
			}
		}
		return json(res, 200, { saved: results.filter((r) => r.ok).length, results });
	}
	case 'GET /api/v1/chat-import': case 'POST /api/v1/chat-import/start': case 'PUT /api/v1/chat-import/chunk': case 'POST /api/v1/chat-import/finish': case 'POST /api/v1/chat-import/cancel': {
		// The owner in person only: never a token, a member or a guest.
		if (token || !session || !(v.owner || v.kind === 'local') || A.restricted(v)) return notFound();
		const what = p0.split('/')[4] || 'status';
		if (what === 'status') return json(res, 200, chatimport.status());
		if (what === 'chunk') return json(res, 200, await chatimport.chunk(req, { id: String(q.get('id') || ''), at: q.get('at') }));
		const b = await readJson(req, 4096);
		if (what === 'start') return json(res, 200, chatimport.start(b));
		if (what === 'finish') return json(res, 200, chatimport.finish(String(b.id || ''), v));
		chatimport.clear(); return json(res, 200, chatimport.status());
	}
	case 'POST /api/v1/note/append': {
		const b = await readJson(req, 3 * 1024 * 1024);
		const p = cleanPath(String(b.path || ''));
		const text = String(b.text || '').trim();
		if (!p) throw httpError(400, 'path required');
		if (!text) throw httpError(400, 'text required');
		await freshen(p);
		const e = idx.get(p);
		const content = e ? readVault(p).replace(/\s*$/, '') + '\n\n' + text + '\n' : (b.title ? `# ${String(b.title).replace(/[\r\n]+/g, ' ').slice(0, 200)}\n\n` : '') + text + '\n';
		return json(res, 200, await saveNote(p, content, v, { baseHash: e?.hash, message: b.message || `${e ? 'Append to' : 'Create'} ${p}`, allowRedact: !!b.allowRedact }));
	}
	case 'GET /api/v1/token': {
		if (!token) return notFound();
		const { rules, ...shown } = token.scopes;
		return json(res, 200, { id: token.id, name: token.name, scopes: shown, canWrite: (token.scopes.write || []).length > 0, expires: token.expires || 0, site: config().siteName, version: VERSION,
			workspace: WORKSPACE, readOnly: A.readOnlyRuleFolders(v), limited: A.restricted(v) });
	}
	case 'GET /api/v1/attachments': {
		if (!v.editor) return notFound();
		const items = [];
		for (const p of idx.attachmentPaths()) {
			if (attachmentLevel(p, v) < A.READ) continue;
			try { const st = fs.statSync(vaultFile(p)); items.push({ path: p, size: st.size, mtime: st.mtimeMs, readOnly: A.isReadOnlyArea(p) }); } catch { /* gone */ }
		}
		return json(res, 200, { items: items.sort((a, b) => b.size - a.size).slice(0, 500) });
	}
	case 'POST /api/v1/note/delete': {
		const b = await readJson(req); const p = cleanPath(String(b.path || ''));
		if (p && !idx.get(p) && idx.isAttachment(p) && attachmentLevel(p, v) >= A.READ) {
			// An image: whoever may write there may delete it.
			if (token) throw httpError(403, 'Tokens cannot delete images');
			if (attachmentLevel(p, v) < A.READ) throw httpError(403, 'You cannot delete this note');
			checkWritableAny(p, v);
			fs.unlinkSync(vaultFile(p)); pruneEmpty(p); quota.recount();
			const rev = await gitv.commit([p], `Delete ${p}`, v);
			idx.update();
			return json(res, 200, { ok: true, rev });
		}
		const e = p && idx.get(p);
		if (!e || A.level(e, v) < A.WRITE) throw httpError(403, 'You cannot delete this note');
		fs.unlinkSync(vaultFile(p)); pruneEmpty(p); quota.recount();
		const rev = await gitv.commit([p], `Delete ${p}`, v);
		idx.update();
		return json(res, 200, { ok: true, rev });
	}
	case 'GET /api/v1/folders': {
		// Folders the viewer may create notes in (for the editor's folder picker): only from notes they can see, and only
		// where a new note would be allowed, so it says nothing about hidden folders.
		const dirs = new Set();
		for (const { e, L } of visible(v)) { if (L < A.TITLE) continue; const parts = e.path.split('/'); for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/')); }
		const out = [...dirs].filter((d) => { try { checkWritablePath(d + '/x-new-note.md', v); return true; } catch { return false; } }).sort((a, b) => a.localeCompare(b));
		return json(res, 200, { folders: out.slice(0, 2000) });
	}
	case 'GET /api/v1/private-folders': {
		// Only the owner (never a token) sees or sets which folders are "Only me".
		if (token || !(v.kind === 'local' || v.owner) || A.restricted(v)) return notFound();
		const tops = new Set(); for (const e of idx.all().values()) if (e.path.includes('/')) tops.add(e.path.split('/')[0]);
		return json(res, 200, { folders: A.privateFolders(), tops: [...tops].filter((x) => !x.startsWith('.')).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })), shared: open().prepare('SELECT COUNT(*) n FROM members').get().n > 0 });
	}
	case 'PUT /api/v1/private-folders': {
		if (token || !(v.kind === 'local' || v.owner) || A.restricted(v)) return notFound();
		const b = await readJson(req);
		const list = [...new Set((Array.isArray(b.folders) ? b.folders : []).map((f) => cleanPath(String(f || '').replace(/^\/+|\/+$/g, ''))).filter((f) => f && !f.split('/').some((x) => x.startsWith('.'))))].slice(0, 50);
		writeConfig({ privateFolders: list }); bumpAccess();
		return json(res, 200, { folders: A.privateFolders() });
	}
	case 'GET /api/v1/trash': if (!v.allowed) return notFound(); return json(res, 200, { days: TRASH_DAYS, history: gitv.enabled(), items: await trashList(v) });
	case 'POST /api/v1/trash/restore': {
		if (!v.allowed) return notFound();
		const b = await readJson(req); const p = cleanPath(String(b.path || ''));
		if (!p) throw httpError(400, 'path required');
		return json(res, 200, await trashRestore(p, v));
	}
	case 'POST /api/v1/note/rename': {
		const b = await readJson(req); const from = cleanPath(String(b.from || '')); const to = cleanPath(String(b.to || ''));
		const e = from && idx.get(from);
		if (!e || A.level(e, v) < A.WRITE) throw httpError(403, 'You cannot move this note');
		if (!to) throw httpError(400, 'path required');
		const extOf = (x) => (/\.(base|canvas)$/i.exec(x) || ['', 'md'])[1].toLowerCase();
		if (extOf(from) !== extOf(to)) throw httpError(400, 'Keep the file type when moving (.md, .base or .canvas)');
		if (A.folderCap(v, to) < A.WRITE) throw httpError(403, 'You cannot create notes here');
		// Permission first, so "already exists" is only ever said about a place the mover may write (and see).
		checkWritablePath(to, v);
		if (idx.get(to) || fs.existsSync(vaultFile(to) || '/nonexistent-x')) throw httpError(409, 'A note already exists there');
		// Work out every rewrite first (links resolve against the old name), then move and write, then one commit.
		const plan = b.updateLinks === false ? { writes: [], updated: [], notUpdated: [], hidden: 0 } : planLinkRewrites(from, to, v);
		fs.mkdirSync(path.dirname(vaultFile(to)), { recursive: true });
		fs.renameSync(vaultFile(from), vaultFile(to)); pruneEmpty(from);
		await quota.serial(() => {
			for (const w of plan.writes) {
				const f = vaultFile(w.path === from ? to : w.path); if (!f) continue;
				const tmp = f + '.tmp-' + process.pid; fs.writeFileSync(tmp, w.text); fs.renameSync(tmp, f);
			}
		});
		quota.recount();
		const changed = plan.writes.map((w) => (w.path === from ? to : w.path));
		const rev = await gitv.commit([...new Set([from, to, ...changed])], `Move ${from} to ${to}${plan.updated.length ? `; links updated in ${plan.updated.length} note(s)` : ''}`, v);
		idx.update();
		return json(res, 200, { ok: true, path: to, rev, updated: plan.updated, notUpdated: plan.notUpdated, hiddenNotUpdated: plan.hidden || undefined });
	}
	case 'GET /api/v1/prefs': {
		if (!session) return notFound();
		const own = ownZones(v.uid);
		const sections = [];
		for (const root of own) {
			const s = new Set(['']);
			for (const e of idx.all().values()) { const z = A.zoneOf(e.path, e.is_dir); if (z && z.root === root && z.section !== null) s.add(z.section); }
			for (const k of Object.keys(A.getPrefs(v.uid).sections)) s.add(k);
			for (const name of s) sections.push({ root, section: name, mode: A.sectionMode(v.uid, name) });
		}
		return json(res, 200, { prefs: A.getPrefs(v.uid), sections, modes: A.SECTION_MODES, publicEnabled: !!config().public.enabled });
	}
	case 'PUT /api/v1/prefs': {
		const b = await readJson(req);
		const cur = A.getPrefs(v.uid);
		const next = A.setPrefs(v.uid, { ...cur, ...b, sections: { ...(b.sections || cur.sections) } });
		bumpAccess();
		return json(res, 200, { prefs: next });
	}
	case 'POST /api/v1/theme': {
		const b = await readJson(req);
		const t = ['', 'light', 'dark'].includes(b.theme) ? b.theme : '';
		const ok = await auth.pushThemeToHub(v.uid, t);
		return json(res, 200, { ok, theme: t });
	}
	case 'GET /api/v1/tokens': if (!session || !v.editor) return notFound(); return json(res, 200, { tokens: auth.listTokens(v.uid) });
	case 'POST /api/v1/tokens': {
		if (!v.editor) throw httpError(403, 'Only editors can make tokens');
		const b = await readJson(req);
		const read = (Array.isArray(b.read) ? b.read : ['']).map((x) => (x === '' || x === '*' ? '' : cleanPath(String(x)))).filter((x) => x !== null).slice(0, 20);
		const own = ownZones(v.uid);
		const personal = (Array.isArray(b.personal) ? b.personal : []).filter((r) => own.includes(r));
		if (!rateLimit('mktoken:' + v.uid, 10, 10)) throw httpError(429, 'Too many new tokens; wait a minute');
		const write = (Array.isArray(b.write) ? b.write : []).map((x) => (x === '' || x === '*' ? '' : cleanPath(String(x)))).filter((x) => x !== null).slice(0, 20);
		const t = auth.createToken({ name: String(b.name || 'agent').slice(0, 80), owner: v.uid, read, personal, write, days: Math.max(0, Math.min(3650, Number(b.days) || 0)) });
		return json(res, 200, t);
	}
	case 'POST /api/v1/tokens/revoke': {
		const b = await readJson(req);
		return json(res, 200, { revoked: auth.revokeToken(String(b.id || ''), v.uid) });
	}
	// ---- People (owner): who else may sign in ----
	case 'GET /api/v1/people': {
		if (!v.owner || !session) return notFound();
		const db = open();
		const members = db.prepare('SELECT uid, name, role, added, seen FROM members ORDER BY added').all();
		const invites = db.prepare("SELECT id, role, note, created, expires FROM invites WHERE used_by = '' AND expires > ? ORDER BY created DESC").all(Date.now());
		const c = config();
		return json(res, 200, { owner: { uid: c.owner, name: v.name }, members, invites, configured: { editors: c.access.editors.uids.length + c.access.editors.roles.length, team: c.access.team.uids.length + c.access.team.roles.length } });
	}
	case 'POST /api/v1/people/invite': {
		if (!v.owner) throw httpError(403, 'Only the owner can invite people');
		const b = await readJson(req);
		const inv = auth.createInvite({ role: b.role, note: b.note || '', days: Number(b.days) || 7, by: v.uid });
		return json(res, 200, { id: inv.id, url: `${config().baseUrl}/invite/${inv.code}` });
	}
	case 'POST /api/v1/people/invite/revoke': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		const b = await readJson(req);
		return json(res, 200, { revoked: Number(open().prepare("DELETE FROM invites WHERE id = ? AND used_by = ''").run(String(b.id || '')).changes) });
	}
	case 'POST /api/v1/people/role': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		const b = await readJson(req);
		const role = b.role === 'editor' ? 'editor' : 'team';
		return json(res, 200, { changed: Number(open().prepare('UPDATE members SET role = ? WHERE uid = ?').run(role, String(b.uid || '')).changes) });
	}
	case 'POST /api/v1/people/remove': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		const b = await readJson(req);
		const uid = String(b.uid || '');
		if (uid === config().owner) throw httpError(400, 'The owner cannot be removed');
		const n = Number(open().prepare('DELETE FROM members WHERE uid = ?').run(uid).changes);
		if (mode === 'local') pw.removeUser(uid);
		auth.endSessionsOf(uid); bumpAccess();
		return json(res, 200, { removed: n });
	}
	// ---- This install (owner) ----
	case 'GET /api/v1/install': {
		if (!v.owner || !session) return notFound();
		const c = config();
		return json(res, 200, { version: VERSION, install: INSTALL, vault: VAULT, address: c.baseUrl, listen: c.listen, history: gitv.enabled(), historySetting: c.history, configFile: configFile(), mode,
			hub: c.oidc.issuer, clientId: c.oidc.clientId, registered: !!secret('registration-token'), update: upd.status() });
	}
	case 'POST /api/v1/install/check': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		return json(res, 200, await upd.check({ force: true }));
	}
	case 'POST /api/v1/install/update': {
		if (!v.owner) throw httpError(403, 'Only the owner can do that');
		const r = await upd.apply();
		if (r.updated) setTimeout(() => process.exit(75), 500);
		return json(res, 200, r);
	}
	case 'POST /api/v1/import': {
		if (!token) throw httpError(401, 'Import needs a token');
		if (!rateLimit('imp:' + token.id, 30, 10)) throw httpError(429, 'Too many imports; wait a minute');
		return json(res, 200, await importItems(await readJson(req, 25 * 1024 * 1024), v));
	}
	default: return notFound();
	}
}

function notAllowedPage(res, c, name) {
	const hub = authMode() === 'oidc' && c.oidc.issuer ? ` to ${esc(c.oidc.issuer.replace(/^https:\/\//, ''))}` : '';
	return page(res, 403, 'Not available to your account', `<h1>This ${esc(c.siteName)} isn't open to your account</h1><p>You're signed in${hub} as <strong>${esc(name || 'this account')}</strong>, but the owner of this install hasn't invited you. Ask them for an invite link.</p>`);
}

/**
 * DNS rebinding guard: a web page elsewhere must not reach this install through a host name it controls.
 * Allowed: the address in baseUrl, localhost, IP addresses, and config allowedHosts.
 */
function hostAllowed(req) {
	if (authMode() === 'hosted') return true;
	const h = String(req.headers.host || '').toLowerCase();
	const name = h.replace(/:\d+$/, '');
	const c = config();
	let base = ''; try { base = new URL(c.baseUrl).hostname.toLowerCase(); } catch { /* none */ }
	if (!h || name === base || name === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || /^\[[0-9a-f:.]+\]$/.test(name)) return true;
	return (c.allowedHosts || []).some((x) => String(x).toLowerCase() === name || String(x).toLowerCase() === h);
}

// ---- Local accounts (auth.mode 'local'): sign-in form, invite sign-up ----
const PRE = 'notes-pre';
function preToken(req, res) {
	let t = cookies(req)[PRE];
	if (!t || !/^[A-Za-z0-9_-]{20,64}$/.test(t)) { t = rand(18); res.setHeader('Set-Cookie', cookie(PRE, t, { maxAge: 3600, secure: config().baseUrl.startsWith('https://') })); }
	return t;
}
function preOk(req, form) {
	const o = req.headers.origin;
	if (o && o !== config().baseUrl) return false;
	const t = cookies(req)[PRE] || '', f = String(form.get('pre') || '');
	return t.length >= 20 && t === f;
}
function loginForm(req, res, { next = '/', error = '', user = '' } = {}) {
	const t = preToken(req, res);
	return page(res, error ? 400 : 200, 'Sign in', `<h1>Sign in</h1>${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
	<form method="post" action="/auth/login" class="setup-form"><input type="hidden" name="pre" value="${esc(t)}"><input type="hidden" name="next" value="${esc(auth.safeNext(next))}">
	<label for="u">User name</label><input id="u" name="username" value="${esc(user)}" autocomplete="username" required autofocus spellcheck="false" autocapitalize="none">
	<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
	<p><button class="btn primary" type="submit">Sign in</button></p></form><p class="help">Forgot it? Ask the owner of this install to invite you again.</p>`);
}
function inviteForm(req, res, code, inv, { error = '', user = '' } = {}) {
	const t = preToken(req, res);
	const c = config();
	return page(res, error ? 400 : 200, 'You are invited', `<h1>You're invited to ${esc(c.siteName)}</h1><p>${inv.role === 'editor' ? 'You will be able to read and edit the notes here.' : 'You will be able to read the notes that are shared with the team.'} Pick a user name and a password for this install.</p>
	${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
	<form method="post" action="/invite/${esc(code)}" class="setup-form"><input type="hidden" name="pre" value="${esc(t)}">
	<label for="u">User name</label><input id="u" name="username" value="${esc(user)}" autocomplete="username" required spellcheck="false" autocapitalize="none" pattern="[A-Za-z0-9][A-Za-z0-9._\-]{1,31}">
	<label for="p">Password (at least 10 characters)</label><input id="p" name="password" type="password" autocomplete="new-password" minlength="10" required>
	<label for="p2">The same password again</label><input id="p2" name="password2" type="password" autocomplete="new-password" minlength="10" required>
	<p><button class="btn primary" type="submit">Create my account</button></p></form><p class="help">The link works once and ends ${esc(new Date(inv.expires).toLocaleDateString('en-GB'))}.</p>`);
}
async function localAuth(req, res, url, ip) {
	const p = url.pathname;
	if (p === '/auth/login' && req.method === 'GET') return loginForm(req, res, { next: url.searchParams.get('next') || '/' });
	if (p === '/auth/login' && req.method === 'POST') {
		const f = new URLSearchParams(await readBody(req, 8192));
		const user = String(f.get('username') || '').trim(), next = f.get('next') || '/';
		if (!preOk(req, f)) return loginForm(req, res, { next, user, error: 'The form expired. Try again.' });
		if (!rateLimit('login:' + ip, 10, 5) || !rateLimit('login-u:' + user.toLowerCase(), 5, 5)) return loginForm(req, res, { next, user, error: 'Too many tries. Wait a minute.' });
		const u = await pw.verify(user, String(f.get('password') || ''));
		const v = u && A.personViewer(u.uid, [], u.username);
		if (!u || !v.allowed) { console.log('local sign-in refused'); return loginForm(req, res, { next, user, error: 'That user name and password do not match.' }); }
		const s = auth.createSession({ uid: u.uid, name: u.username });
		open().prepare('UPDATE members SET seen = ? WHERE uid = ?').run(Date.now(), u.uid);
		return redirect(res, auth.safeNext(next), 302, { 'Set-Cookie': [s.setCookie, cookie(PRE, '', { maxAge: 0, secure: config().baseUrl.startsWith('https://') })] });
	}
	return false;
}

async function handle(req, res) {
	const c = config();
	const url = new URL(req.url, c.baseUrl);
	const ip = clientIp(req);
	const p = url.pathname;

	if (p === '/healthz') return req.headers['cf-connecting-ip'] ? send(res, 404, 'Not found') : send(res, 200, 'ok');
	const mode = authMode();
	if (!hostAllowed(req)) { console.warn('refused a request for host', String(req.headers.host || '').slice(0, 80)); return send(res, 421, 'This address is not one this install answers to (see allowedHosts in config.json).', { 'Content-Type': 'text/plain' }); }
	if (mode === 'hosted' && p.startsWith('/internal/')) return internal(req, res);
	if (p.startsWith('/static/')) return serveStatic(req, res, p.slice(8));
	const moved = (c.redirects || {})[p];
	if (typeof moved === 'string' && /^(https:\/\/|\/)/.test(moved) && (req.method === 'GET' || req.method === 'HEAD')) {
		baseHeaders(res, { indexable: true });
		res.writeHead(301, { Location: moved, 'Cache-Control': 'public, max-age=3600', 'Content-Length': 0 });
		return res.end();
	}
	for (const [prefix, dir] of Object.entries(c.mounts || {})) {
		if (p === prefix || p.startsWith(prefix + '/')) return serveMount(req, res, prefix, dir, p.slice(prefix.length));
	}
	if (p === '/robots.txt') {
		baseHeaders(res);
		const allow = Object.keys(c.mounts || {}).map((m) => `Allow: ${m}/\n`).join('');
		return send(res, 200, `User-agent: *\n${allow}Disallow: /\n`, { 'Content-Type': 'text/plain' });
	}
	if (p === '/favicon.ico') return redirect(res, `/static/md-favicon-32.png?v=${BUILD}`, 302);

	if (!rateLimit('ip:' + ip, 600, 300)) { baseHeaders(res); return json(res, 429, { error: 'Too many requests' }); }

	// ---- First run: everything goes to setup until an owner has signed in ----
	if (setupNeeded() && !p.startsWith('/auth/')) {
		baseHeaders(res);
		if (!rateLimit('setup:' + ip, 30, 20)) return page(res, 429, 'Slow down', '<h1>Too many tries</h1><p>Wait a minute.</p>');
		if (p === '/setup' || p.startsWith('/setup/')) { if (await setup.handle(req, res, url, { send, redirect, build: BUILD, onDone: startVault })) return; }
		return redirect(res, '/setup');
	}
	if (p === '/setup' || p.startsWith('/setup/')) return redirect(res, '/');

	// ---- Sign-in ----
	if (p.startsWith('/auth/') && mode !== 'oidc') {
		baseHeaders(res);
		if (mode === 'hosted') return send(res, 404, 'Not found');
		if (p === '/auth/logout' && req.method === 'POST') {
			const s = mode === 'local' ? auth.sessionFrom(req) : null;
			if (s) { checkCsrf(req, s); auth.endSession(s.id); }
			return json(res, 200, { to: mode === 'local' ? '/signed-out' : '/' }, mode === 'local' ? { 'Set-Cookie': auth.clearSessionCookie() } : {});
		}
		if (mode === 'none') return redirect(res, '/');
		if (!rateLimit('auth:' + ip, 30, 15)) return page(res, 429, 'Slow down', '<h1>Too many sign-in attempts</h1><p>Wait a minute and try again.</p>');
		if (await localAuth(req, res, url, ip) !== false) return;
		return send(res, 404, 'Not found');
	}
	if (p.startsWith('/auth/')) {
		baseHeaders(res);
		if (!rateLimit('auth:' + ip, 20, 10)) return page(res, 429, 'Slow down', '<h1>Too many sign-in attempts</h1><p>Wait a minute and try again.</p>');
		const hubName = esc(c.oidc.issuer.replace(/^https:\/\//, ''));
		if (p === '/auth/login' && req.method === 'GET') {
			const purpose = url.searchParams.get('purpose') === 'setup' && setupNeeded() && setup.hasSetupCookie(req) ? 'setup' : '';
			if (setupNeeded() && !purpose) return redirect(res, '/setup');
			const invite = String(url.searchParams.get('invite') || '');
			try {
				const { url: to, setCookie } = await auth.startLogin(url.searchParams.get('next'), { invite: auth.inviteFor(invite) ? invite : '', purpose });
				return redirect(res, to, 302, { 'Set-Cookie': setCookie });
			} catch (e) {
				console.error('sign-in start failed:', e.message);
				return page(res, 503, 'Sign-in unavailable', `<h1>Can't reach ${hubName} right now</h1><p>${e.userError ? esc(e.message) : 'The sign-in service did not answer.'} Try again in a moment.</p><p><a class="btn" href="${esc(url.pathname + url.search)}">Try again</a></p>`);
			}
		}
		if (p === '/auth/callback' && req.method === 'GET') {
			let r;
			try { r = await auth.finishLogin(req, url.searchParams); } catch (e) {
				const again = `<p><a class="btn" href="/auth/login${setupNeeded() ? '?purpose=setup' : ''}">Try again</a></p>`;
				if (e.userError) return page(res, 400, 'Sign-in cancelled', `<h1>Sign-in didn't finish</h1><p>${esc(e.code === 'access_denied' ? 'The app was not allowed. You can try again and choose Allow.' : e.message)}</p>${again}`);
				console.error('sign-in failed:', e.message);
				return page(res, 400, 'Sign-in failed', `<h1>Sign-in failed</h1><p>${esc(e.message)}</p>${again}`);
			}
			const cl = r.claims;
			const name = cl.name || cl.preferred_username || '';
			if (r.purpose === 'setup' && setupNeeded()) {
				writeConfigOwner(r.uid);
				setup.finishSetup();
				await startVault();
				console.log('setup finished; owner signed in');
			}
			let invited = null;
			if (r.invite) invited = auth.useInvite(r.invite, r.uid, name);
			const v = A.personViewer(r.uid, Array.isArray(cl.roles) ? cl.roles : [], name);
			if (!v.allowed) {
				console.log('sign-in refused (not invited):', r.uid);
				return notAllowedPage(res, c, cl.preferred_username || name);
			}
			if (invited) bumpAccess();
			open().prepare('UPDATE members SET seen = ?, name = ? WHERE uid = ?').run(Date.now(), String(name).slice(0, 80), r.uid);
			const s = auth.createSession({ uid: r.uid, name, email: cl.email || '', roles: v.roles, hubSid: cl.sid || '' });
			const cookiesOut = [r.clearCookie, s.setCookie];
			if (c.themeCookieDomain && cl.prefs && typeof cl.prefs.theme === 'string') {
				const t = cl.prefs.theme === 'amoled' ? 'dark' : cl.prefs.theme;
				cookiesOut.push(`dnaie_theme=${encodeURIComponent(t)}; Domain=${c.themeCookieDomain}; Path=/; Max-Age=${t ? 31536000 : 0}; Secure; SameSite=Lax`);
			}
			res.setHeader('Set-Cookie', cookiesOut);
			console.log('signed in:', r.uid);
			return redirect(res, r.purpose === 'setup' ? '/?welcome=1' : r.next);
		}
		if (p === '/auth/logout' && req.method === 'POST') {
			const s = auth.sessionFrom(req);
			if (s) { checkCsrf(req, s); auth.endSession(s.id); }
			// Self-hosted installs only end their own session; a hand-registered app also signs out of the hub.
			const o = c.oidc;
			const to = auth.isPublicClient() ? '/signed-out' : `${o.issuer}/oauth/logout?client_id=${encodeURIComponent(o.clientId)}&post_logout_redirect_uri=${encodeURIComponent(c.baseUrl + '/signed-out')}`;
			return json(res, 200, { to }, { 'Set-Cookie': auth.clearSessionCookie() });
		}
		if (p === '/auth/backchannel' && req.method === 'POST') {
			try {
				const body = new URLSearchParams(await readBody(req, 64 * 1024));
				const n = await auth.backchannel(body.get('logout_token') || '');
				console.log('back-channel logout: ended', n, 'session(s)');
				return send(res, 200, '', { 'Cache-Control': 'no-store' });
			} catch (e) { console.warn('back-channel refused:', e.message); return json(res, 400, { error: 'invalid_request' }); }
		}
		return send(res, 404, 'Not found');
	}
	if (p === '/signed-out') return page(res, 200, 'Signed out', `<h1>You're signed out</h1><p><a class="btn" href="/auth/login">Sign in again</a></p>`);
	if (p.startsWith('/invite/') && mode !== 'hosted' && mode !== 'none') {
		const code = p.slice(8);
		const inv = auth.inviteFor(code);
		if (!rateLimit('invite:' + ip, 20, 10)) return page(res, 429, 'Slow down', '<h1>Too many tries</h1><p>Wait a minute.</p>');
		if (!inv) return page(res, 404, 'Invite not found', '<h1>This invite link has expired or was already used</h1><p>Ask the person who sent it for a new one.</p>');
		if (mode === 'local') {
			if (req.method !== 'POST') return inviteForm(req, res, code, inv);
			const f = new URLSearchParams(await readBody(req, 8192));
			const user = String(f.get('username') || '').trim();
			if (!preOk(req, f)) return inviteForm(req, res, code, inv, { user, error: 'The form expired. Try again.' });
			if (String(f.get('password')) !== String(f.get('password2'))) return inviteForm(req, res, code, inv, { user, error: 'The two passwords are not the same.' });
			let uid;
			try { uid = await pw.createUser(user, String(f.get('password') || '')); } catch (e) { return inviteForm(req, res, code, inv, { user, error: e.message }); }
			if (!auth.useInvite(code, uid, user)) { pw.removeUser(uid); return page(res, 404, 'Invite not found', '<h1>This invite link was just used</h1>'); }
			bumpAccess();
			const s = auth.createSession({ uid, name: user });
			return redirect(res, '/?welcome=1', 302, { 'Set-Cookie': s.setCookie });
		}
		return page(res, 200, 'You are invited', `<h1>You're invited to ${esc(c.siteName)}</h1><p>${inv.role === 'editor' ? 'You will be able to read and edit the notes here.' : 'You will be able to read the notes that are shared with the team.'}</p><p>Sign in with your Retesseo account (or make one) and approve <strong>${esc(c.siteName)}</strong> at <strong>${esc(c.baseUrl)}</strong>. It only gets your name, username and email, never your password.</p><p><a class="btn primary" href="/auth/login?invite=${encodeURIComponent(code)}">Sign in with Retesseo</a></p><p class="help">The link works once and ends ${esc(new Date(inv.expires).toLocaleDateString('en-GB'))}.</p>`);
	}

	// One-time token pickup (admin.mjs token create --pickup): no sign-in, the code is the credential.
	if (p === '/api/v1/pickup' && req.method === 'POST') {
		baseHeaders(res);
		if (!rateLimit('pickup:' + ip, 10, 5)) return json(res, 429, { error: 'Too many tries' });
		let b = {}; try { b = await readJson(req, 4096); } catch { /* bad body */ }
		const t = auth.redeemPickup(b.code);
		if (!t) return json(res, 404, { error: 'Unknown, used or expired pickup code' });
		console.log('token picked up');
		return json(res, 200, { token: t });
	}

	const ctx = auth.viewerFor(req);
	if (p.startsWith('/file/')) return serveVaultImage(req, res, ctx.viewer, p.slice(6));
	if (p.startsWith('/api/')) {
		baseHeaders(res);
		const key = ctx.token ? 'tok:' + ctx.token.id : ctx.session ? 'ses:' + ctx.session.id : 'ip:' + ip;
		if (!rateLimit('api:' + key, ctx.token ? 600 : 300, 120)) return json(res, 429, { error: 'Too many requests' });
		return api(req, res, url, ctx);
	}
	if (p === '/llms.txt') {
		baseHeaders(res);
		if (ctx.badToken || !ctx.viewer.allowed) return json(res, 401, { error: 'Sign in or send a token' });
		return send(res, 200, llmsTxt(ctx.viewer), { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
	}
	if (req.method === 'GET' && APP_ROUTES.test(p)) {
		if (ctx.viewer.allowed && (ctx.viewer.kind === 'person' || ctx.viewer.kind === 'local')) return shell(req, res, ctx.viewer);
		if (ctx.session) return notAllowedPage(res, c, ctx.session.name);
		if (c.public.enabled && p.startsWith('/n/')) return shell(req, res, ctx.viewer);
		baseHeaders(res);
		return redirect(res, '/auth/login?next=' + encodeURIComponent(p + url.search));
	}
	baseHeaders(res);
	return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
}

function writeConfigOwner(uid) {
	writeConfig({ owner: uid });
}

const server = http.createServer(async (req, res) => {
	const t0 = Date.now();
	try { await handle(req, res); } catch (e) {
		const status = e.status || 500;
		if (status >= 500) console.error(req.method, new URL(req.url, 'http://x').pathname, e.stack || e.message);
		if (!res.headersSent) json(res, status, { error: status >= 500 ? 'Something went wrong' : e.message, ...(e.extra || {}) });
		else res.end();
	}
	if (process.env.NOTES_ACCESS_LOG) console.log(req.method, new URL(req.url, 'http://x').pathname, res.statusCode, Date.now() - t0 + 'ms');
});
server.headersTimeout = 20000;
server.requestTimeout = 60000;
server.keepAliveTimeout = 30000;

// ---- Hosted service: calls from the router (signed; only over the workspace's own socket) ----
async function internal(req, res) {
	const o = auth.routerSigned(req, 'internal');
	if (!o || typeof o.op !== 'string') return json(res, 403, { error: 'forbidden' });
	const c = config();
	switch (o.op) {
	case 'recent': {
		// For the owner's own home screen (dnaie.com/home): the latest notes by title. Nothing from Personal, Only me or Private folders, no imported chats.
		const own = [...ownZones(c.owner), ...A.privateFolders()], hid = (x) => own.some((z) => x === z || x.startsWith(z + '/')) || x.split('/').some((d) => /^(private|\..*)$/i.test(d));
		const items = [...idx.all().values()].filter((e) => e.kind === 'note' && !hid(e.path) && !chats.isImported(e)).sort((x, y) => y.mtime - x.mtime).slice(0, 4);
		return json(res, 200, { items: items.map((e) => ({ title: String(e.title || '').slice(0, 120), path: e.path, at: Math.floor(e.mtime / 1000) })) });
	}
	case 'info': return json(res, 200, { owner: c.owner, quota: quota.limit(), used: quota.usage(true), entries: idx.all().size, personalRoots: ownZones(c.owner), history: gitv.enabled(), version: VERSION });
	case 'token': {
		if (!/^[A-Za-z0-9-]{8,60}$/.test(String(o.id || '')) || !/^[0-9a-f]{64}$/.test(String(o.hash || ''))) return json(res, 400, { error: 'bad token' });
		// An app approved by a member belongs to that member (and has their folder rules); Personal is the owner's only.
		const owner = o.owner && o.owner !== c.owner ? (A.memberRow(String(o.owner)) ? String(o.owner) : null) : c.owner;
		if (!owner) return json(res, 403, { error: 'not a member of this workspace' });
		const list = (x) => (Array.isArray(x) ? x : []).map((s) => (s === '' ? '' : cleanPath(String(s)))).filter((s) => s !== null).slice(0, 20);
		const personal = owner === c.owner ? list(o.personal).filter((r) => ownZones(c.owner).some((z) => r === z || r.startsWith(z + '/'))) : [];
		open().prepare('DELETE FROM tokens WHERE id = ?').run(o.id);
		const t = auth.createToken({ id: o.id, hash: o.hash, name: String(o.name || 'App').slice(0, 80), owner, read: list(o.read), personal, write: list(o.write), days: Math.min(400, Number(o.days) || 0) });
		return json(res, 200, { id: t.id, scopes: t.scopes });
	}
	case 'token-check': {
		// The router asks whether a token of this workspace is valid before sending it on to a workspace it is linked to.
		if (!/^[0-9a-f]{64}$/.test(String(o.hash || ''))) return json(res, 400, { error: 'bad token' });
		const t = open().prepare('SELECT * FROM tokens WHERE hash = ?').get(String(o.hash));
		if (!t || t.revoked || (t.expires && Date.now() > t.expires)) return json(res, 200, { ok: false });
		if (Date.now() - t.last_used > 60000) open().prepare('UPDATE tokens SET last_used = ? WHERE id = ?').run(Date.now(), t.id);
		return json(res, 200, { ok: true, id: t.id, owner: t.owner, name: t.name });
	}
	case 'members': {
		const tops = new Set();
		for (const e of idx.all().values()) if (e.path.includes('/')) tops.add(e.path.split('/')[0]);
		for (const p of idx.attachmentPaths()) if (p.includes('/')) tops.add(p.split('/')[0]);
		const members = open().prepare('SELECT uid, name, role, rules, added, seen FROM members ORDER BY added').all().map((m) => ({ ...m, rules: m.rules ? A.cleanRules(JSON.parse(m.rules)) : null }));
		for (const m of members) for (const k of Object.keys(m.rules?.rules || {})) tops.add(k.split('/')[0]);
		return json(res, 200, { owner: c.owner, members, folders: [...tops].filter((x) => !x.startsWith('.')).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })) });
	}
	case 'member-set': {
		const uid = String(o.uid || '');
		if (!/^https:\/\/[a-z0-9.-]+#[A-Za-z0-9-]+$/.test(uid) || uid === c.owner) return json(res, 400, { error: 'bad account' });
		const r = A.cleanRules(o.rules || {});
		open().prepare("INSERT INTO members (uid, name, role, added, added_by, rules) VALUES (?,?, 'editor', ?, ?, ?) ON CONFLICT(uid) DO UPDATE SET rules = excluded.rules, name = CASE WHEN excluded.name != '' THEN excluded.name ELSE members.name END")
			.run(uid, String(o.name || '').slice(0, 80), Date.now(), c.owner, JSON.stringify(r));
		bumpAccess();
		return json(res, 200, { ok: true, rules: r });
	}
	case 'member-remove': {
		const uid = String(o.uid || '');
		const n = Number(open().prepare('DELETE FROM members WHERE uid = ?').run(uid).changes);
		// Their tokens and apps here stop working with them.
		open().prepare('UPDATE tokens SET revoked = 1 WHERE owner = ? AND owner != ?').run(uid, c.owner);
		bumpAccess();
		return json(res, 200, { removed: n });
	}
	case 'member-seen': { open().prepare('UPDATE members SET seen = ?, name = CASE WHEN ? != \'\' THEN ? ELSE name END WHERE uid = ?').run(Date.now(), String(o.name || '').slice(0, 80), String(o.name || '').slice(0, 80), String(o.uid || '')); return json(res, 200, { ok: true }); }
	case 'revoke': return json(res, 200, { revoked: auth.revokeToken(String(o.id || '')) });
	case 'tokens': return json(res, 200, { tokens: auth.listTokens().map((t) => ({ id: t.id, name: t.name, revoked: t.revoked, last_used: t.last_used })) });
	default: return json(res, 400, { error: 'unknown op' });
	}
}

const { host, port } = config().listen;
const where = SOCKET || `${host}:${port}`;
server.on('error', (e) => { console.error(`cannot listen on ${where}: ${e.message}`); process.exit(e.code === 'EADDRINUSE' ? 3 : 1); });
if (SOCKET) { try { fs.unlinkSync(SOCKET); } catch { /* none */ } }
const listening = () => {
	if (SOCKET) { try { fs.chmodSync(SOCKET, 0o600); } catch { /* ignore */ } console.log(`workspace ${WORKSPACE} ready on ${SOCKET}, ${idx.all().size} entries`); return; }
	if (authMode() === 'none' && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
		console.warn(`\n  WARNING: dnaie_md has no sign-in (auth.mode "none") and listens on ${host}:${port}.\n  Anyone who can reach this port can read and change your notes. Use "Only this computer" in setup,\n  or switch to local accounts (auth.mode "local") before opening it to a network.\n`);
	}
	if (setupNeeded()) {
		console.log(`dnaie_md ${VERSION} is waiting to be set up.\n\n  Open this link to set it up: ${setup.setupUrl()}\n`);
	} else console.log(`dnaie_md ${VERSION} on http://${host}:${port} (${config().baseUrl}), vault ${VAULT}, ${idx.all().size} entries, sign-in: ${authMode()}`);
};
if (SOCKET) server.listen(SOCKET, listening); else server.listen(port, host, listening);

// ---- Keeping the index in step with the folder ----
let rescanTimer = null, outsideTimer = null;
function rescanSoon(ms = 1200) {
	clearTimeout(rescanTimer);
	rescanTimer = setTimeout(() => {
		try { const n = idx.update(); if (n) console.log('reindexed', n, 'entries'); if (n && config().commitExternal) commitOutsideSoon(); } catch (e) { console.warn('rescan failed:', e.message); }
	}, ms);
}
function commitOutsideSoon() {
	clearTimeout(outsideTimer);
	outsideTimer = setTimeout(() => gitv.commitOutside().catch((e) => console.warn('history:', e.message)), 3 * 60000);
}
// The vault side starts once the install is set up (at start, or the moment setup finishes).
let vaultStarted = false;
async function startVault() {
	if (vaultStarted) return;
	vaultStarted = true;
	ensureDirs();
	await gitv.ensureRepo();
	idx.update();
	try { auth.pruneTokens(); } catch { /* next listing */ }
	if (config().watch) {
		try {
			fs.watch(VAULT, { recursive: true }, (ev, name) => {
				const n = String(name || '');
				if (n.startsWith('.git') || n.startsWith('.notes') || /(^|[\\/])\.git([\\/]|$)/.test(n) || /\.tmp-\d+$/.test(n)) return;
				rescanSoon();
			}).on('error', (e) => console.warn('watching the folder stopped:', e.message));
		} catch (e) { console.warn('cannot watch the folder (', e.message, '); rescanning every', config().scanSeconds, 's'); }
	}
	setInterval(() => rescanSoon(0), Math.max(15, Number(config().scanSeconds) || 60) * 1000).unref();
	// Other writers that commit to the vault (sync jobs) are picked up quickly.
	let lastHead = await gitv.head();
	setInterval(async () => { const h = await gitv.head(); if (h !== lastHead) { lastHead = h; rescanSoon(0); } }, 15000).unref();
	// If the address changed since this install registered, tell the hub (same app, same people).
	if (authMode() === 'oidc') auth.syncRegistration().then((d) => d && console.log('updated the sign-in address at', config().oidc.issuer)).catch((e) => console.warn('could not update the sign-in address:', e.message));
}
if (!setupNeeded()) await startVault();
setInterval(() => { try { open().prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now()); } catch { /* ignore */ } }, 3600000).unref();
if (authMode() !== 'hosted') {
	setTimeout(() => upd.check().catch(() => {}), 30000).unref();
	setInterval(() => upd.check().catch(() => {}), 6 * 3600000).unref();
}

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); process.exit(0); });
