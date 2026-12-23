// SPDX-License-Identifier: Apache-2.0
// dnaie_md client. No build step, no third-party code. Code by JustSimplyDnaie (https://dnaie.com).
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const noteUrl = (p) => '/n/' + enc(p);
const folderUrl = (p) => (p ? '/f/' + enc(p) : '/');
const store = {
	get(k, d = null) { try { const v = localStorage.getItem('notes:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
	set(k, v) { try { localStorage.setItem('notes:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
	del(k) { try { localStorage.removeItem('notes:' + k); } catch { /* ignore */ } },
};
const VERSION = document.querySelector('meta[name="ui-version"]')?.content || '';
const BUILD = VERSION.split('+')[1] || '';
const icon = (n, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="/static/icons.svg?v=${BUILD}#${n}"/></svg>`;
const main = $('#main');
let me = null;
let editorApi = null; // set while the editor is open (for the palette, hotkeys and the slash menu)
let current = { path: '' };

// Times: when the content last changed (the server keeps that even if a sync only touched the file). Rendered as
// <time> elements that refresh every 30 s, so "5 min ago" never goes stale on an open page; hover = exact time.
function relText(ms, now = Date.now()) {
	const d = new Date(ms), diff = (now - ms) / 1000;
	const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
	if (diff < -60) return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
	if (diff < 60) return 'just now';
	if (diff < 3600) return Math.floor(diff / 60) + ' min ago';
	const day = (t) => { const x = new Date(t); return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
	const days = Math.round((day(now) - day(ms)) / 86400000);
	if (days === 0) return 'today ' + hm;
	if (days === 1) return 'yesterday ' + hm;
	if (days < 7) return d.toLocaleDateString('en-GB', { weekday: 'short' }) + ' ' + hm;
	return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
}
function fmtDate(ms) {
	if (!ms || !Number.isFinite(+ms)) return '';
	const d = new Date(+ms);
	return `<time datetime="${d.toISOString()}" data-ts="${+ms}" title="${d.toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short' })}">${relText(+ms)}</time>`;
}
setInterval(() => { for (const t of document.querySelectorAll('time[data-ts]')) { const x = relText(+t.dataset.ts); if (t.textContent !== x) t.textContent = x; } }, 30000);
function fmtSize(n) {
	if (n == null) return '';
	if (n < 1024) return n + ' B';
	if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
	if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
	return (n / 1073741824).toFixed(1) + ' GB';
}
function toast(msg, ms = 2600) {
	const t = $('#toast');
	t.textContent = msg; t.classList.add('show');
	clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), ms);
}
/** A toast with one button (e.g. Undo), shown a little longer. */
function toastAction(msg, label, fn, ms = 7000) {
	toast(msg, ms);
	const b = document.createElement('button'); b.type = 'button'; b.className = 'toast-btn'; b.textContent = label;
	b.addEventListener('click', () => { $('#toast').classList.remove('show'); fn(); }, { once: true });
	$('#toast').append(' ', b);
}

// ---- API ----
async function api(path, { method = 'GET', body, raw = false } = {}) {
	const headers = { Accept: raw ? 'text/plain' : 'application/json' };
	if (method !== 'GET') { headers['Content-Type'] = 'application/json'; if (me?.csrf) headers['X-CSRF-Token'] = me.csrf; }
	const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' });
	if (r.status === 401 && !path.startsWith('/api/ui-version')) { location.href = '/auth/login?next=' + encodeURIComponent(location.pathname + location.search); throw new Error('Signed out'); }
	if (raw) { if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status }); return r.text(); }
	let j = {};
	try { j = await r.json(); } catch { /* empty */ }
	if (!r.ok) throw Object.assign(new Error(j.error || 'HTTP ' + r.status), { status: r.status, data: j });
	return j;
}

// ---- Modals (focus-trapped) ----
function openModal(html, { cls = '', label = '', role = 'dialog', onClose } = {}) {
	const root = $('#modalRoot');
	const back = document.createElement('div');
	back.className = 'modal-back';
	back.innerHTML = `<div class="modal ${cls}" role="${role}" aria-modal="true" aria-label="${esc(label)}">${html}</div>`;
	root.appendChild(back);
	const box = back.firstElementChild;
	const prev = document.activeElement;
	const close = (why) => { back.remove(); document.removeEventListener('keydown', key, true); if (prev && prev.focus) prev.focus(); onClose?.(why); };
	const key = (e) => {
		if (e.key === 'Escape') { e.preventDefault(); close('esc'); }
		if (e.key === 'Tab') {
			const f = $$('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])', box).filter((x) => x.offsetParent !== null);
			if (!f.length) return;
			if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
			else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
		}
	};
	document.addEventListener('keydown', key, true);
	back.addEventListener('mousedown', (e) => { if (e.target === back) close('backdrop'); });
	return { box, close };
}
function confirmDialog(title, text, buttons) {
	return new Promise((resolve) => {
		const m = openModal(`<h2 id="dlgT">${esc(title)}</h2><p>${esc(text)}</p><div class="actions">${buttons.map((b, i) => `<button class="btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div>`,
			{ cls: 'dialog', label: title, role: 'alertdialog', onClose: (why) => { if (why !== 'chosen') resolve(null); } });
		$$('button', m.box).forEach((b) => b.addEventListener('click', () => { m.close('chosen'); resolve(buttons[Number(b.dataset.i)].value); }));
		$('button.primary', m.box)?.focus() || $('button', m.box)?.focus();
	});
}

// ---- Theme ----
// Dark unless the person chose otherwise (as dnaie.com does): the server renders data-theme="dark" when there is no
// dnaie_theme cookie; "Follow this device" is remembered in this browser.
const themeCookie = () => (/(?:^|;\s*)dnaie_theme=(light|dark|amoled)/.exec(document.cookie) || [])[1] || '';
const followsDevice = () => { try { return localStorage.getItem('md-theme-follow') === '1'; } catch { return false; } };
if (!themeCookie() && followsDevice()) delete document.documentElement.dataset.theme;
else if (!themeCookie() && !document.documentElement.dataset.theme) document.documentElement.dataset.theme = 'dark';
function effectiveDark() {
	const t = document.documentElement.dataset.theme;
	return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
}
function setTheme(t) {
	if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
	try { if (t) localStorage.removeItem('md-theme-follow'); else localStorage.setItem('md-theme-follow', '1'); } catch { /* private window */ }
	const dom = document.documentElement.dataset.cookieDomain;
	document.cookie = `dnaie_theme=${t};${dom ? ` domain=${dom};` : ''} path=/; ${t ? 'max-age=31536000' : 'max-age=0'};${location.protocol === 'https:' ? ' secure;' : ''} samesite=lax`;
	api('/api/v1/theme', { method: 'POST', body: { theme: t } }).catch(() => {});
	window.dispatchEvent(new Event('themechange'));
}
$('#themeBtn').addEventListener('click', () => { setTheme(effectiveDark() ? 'light' : 'dark'); toast(effectiveDark() ? 'Dark' : 'Light'); });

// ---- Sidebar / drawer ----
const sidebar = $('#sidebar'), scrim = $('#scrim'), navBtn = $('#navBtn');
function drawer(open) {
	sidebar.classList.toggle('open', open);
	scrim.hidden = !open;
	navBtn.setAttribute('aria-expanded', String(open));
	if (open) $('.side-tabs button[aria-selected="true"]', sidebar)?.focus();
}
navBtn.addEventListener('click', () => drawer(!sidebar.classList.contains('open')));
scrim.addEventListener('click', () => drawer(false));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sidebar.classList.contains('open')) drawer(false); });
const narrow = () => matchMedia('(max-width: 900px)').matches;

let sideTab = store.get('tab', 'files');
const expanded = new Set(store.get('expanded', ['Notes']));
$$('.side-tabs button').forEach((b) => b.addEventListener('click', () => { sideTab = b.dataset.tab; store.set('tab', sideTab); renderSide(); }));

const typeIcon = (t) => ({ dir: 'folder', section: 'section', note: 'note', text: 'note', file: 'file', locked: 'lock', base: 'base', canvas: 'canvas' }[t] || 'file');
async function treeHtml(dir) {
	const { items } = await api('/api/v1/tree?dir=' + encodeURIComponent(dir));
	if (!items.length) return '<li class="t-more">Empty</li>';
	const LIMIT = 400;
	const rows = await Promise.all(items.slice(0, LIMIT).map(async (it) => {
		const name = esc(it.type === 'note' ? it.name.replace(/\.md$/i, '') : it.name);
		if (it.type === 'dir' || it.type === 'section') {
			const open = expanded.has(it.path) && !it.hiddenInside;
			const kids = open ? `<ul>${await treeHtml(it.path)}</ul>` : '';
			const count = it.hiddenInside ? '<span class="count" title="Only the section name is shared">private</span>' : it.namesOnly ? '' : `<span class="count">${it.count}</span>`;
			const mine = (me?.privateFolders || []).includes(it.path) ? `<span class="only-me" title="Only you can see this folder">${icon('lock')}</span>` : '';
			return `<li><button class="t-row" data-dir="${esc(it.path)}" aria-expanded="${open}" ${it.hiddenInside ? 'disabled' : ''}>${icon('chev', 'chev')}${icon(typeIcon(it.type), 'ico')}<span class="name">${name}</span>${mine}${count}</button>${kids}</li>`;
		}
		const cls = it.type === 'locked' ? 'locked' : it.type === 'file' ? 'file' : '';
		const title = it.type === 'locked' ? 'Locked: metadata only' : it.type === 'file' ? 'Listed only (not copied)' : it.title;
		return `<li><a class="t-row ${cls}" href="${noteUrl(it.path)}" data-path="${esc(it.path)}" title="${esc(title)}"><span class="chev"></span>${icon(typeIcon(it.type), 'ico')}<span class="name">${name}</span></a></li>`;
	}));
	if (items.length > LIMIT) rows.push(`<li class="t-more"><a href="${folderUrl(dir)}">${items.length - LIMIT} more…</a></li>`);
	return rows.join('');
}
const chatsMod = () => import('/static/chats.js?v=' + BUILD);
const chatCtx = () => ({ api, esc, icon, main, navigate, toast, store, enc, drawer, narrow, me, openModal, showTab: async () => { sideTab = 'chats'; store.set('tab', sideTab); await renderSide(); } });
async function renderSide() {
	sidebar.classList.toggle('chats', sideTab === 'chats');
	$$('.side-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === sideTab)));
	const body = $('#sideBody');
	try {
		if (sideTab === 'chats') { await (await chatsMod()).showList(chatCtx()); return; }
		if (sideTab === 'files') {
			body.innerHTML = `<ul class="tree">${await treeHtml('')}</ul>`;
		} else if (sideTab === 'bookmarks') {
			body.innerHTML = `<ul class="side-list bm-list">${await bookmarksHtml()}</ul>`;
		} else if (sideTab === 'recent') {
			const { items } = await api('/api/v1/recent?limit=40');
			body.innerHTML = `<ul class="side-list">${items.map((e) => `<li><a href="${noteUrl(e.path)}">${esc(e.title)}<small>${esc(e.path)} · ${fmtDate(e.mtime)}</small></a></li>`).join('')}</ul>`;
		} else {
			const { tags } = await api('/api/v1/tags');
			body.innerHTML = tags.length ? tagTree(tags) : '<p class="muted pad">No tags yet.</p>';
		}
		markActive();
	} catch (e) { body.innerHTML = `<p class="err pad">${esc(e.message)}</p>`; }
}
$('#sideBody').addEventListener('click', async (e) => {
	const x = e.target.closest('button[data-bmx]');
	if (x) { const cur = (await bookmarks()).items; await bmSave(cur.filter((b) => b.i !== +x.dataset.bmx && !b.missing).map(bmRaw)); return; }
	if (e.target.closest('#bmImport')) { try { await bmSave((await bookmarks()).items.filter((b) => !b.missing).map(bmRaw), { importObsidian: true }); toast('Imported'); } catch (err) { toast(err.message); } return; }
	const b = e.target.closest('button[data-dir]');
	if (!b) return;
	const dir = b.dataset.dir;
	const li = b.parentElement;
	if (b.getAttribute('aria-expanded') === 'true') {
		expanded.delete(dir); b.setAttribute('aria-expanded', 'false'); li.querySelector('ul')?.remove();
	} else {
		expanded.add(dir); b.setAttribute('aria-expanded', 'true');
		const ul = document.createElement('ul'); ul.innerHTML = '<li class="t-more">Loading…</li>'; li.appendChild(ul);
		ul.innerHTML = await treeHtml(dir);
		markActive();
	}
	store.set('expanded', [...expanded].slice(-200));
});
// Nested tags (#a/b) as a tree: each level links to its tag page and folds open.
function tagTree(tags) {
	const root = { kids: new Map() };
	for (const t of tags.slice(0, 1000)) {
		let node = root, full = '';
		for (const part of t.tag.split('/')) {
			full = full ? full + '/' + part : part;
			if (!node.kids.has(part)) node.kids.set(part, { name: part, full, count: 0, own: 0, kids: new Map() });
			node = node.kids.get(part); node.count += t.count;
		}
		node.own = t.count;
	}
	const open = new Set(store.get('tagsOpen', []));
	const draw = (n) => [...n.kids.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).map((k) => {
		const link = `<a href="/tags/${enc(k.full)}">#${esc(k.name)} <small>${k.count}</small></a>`;
		return k.kids.size ? `<li><details class="tag-node" data-tag="${esc(k.full)}"${open.has(k.full) ? ' open' : ''}><summary aria-label="Show tags inside #${esc(k.full)}"></summary>${link}<ul>${draw(k)}</ul></details></li>` : `<li class="tag-leaf">${link}</li>`;
	}).join('');
	return `<ul class="side-list tag-tree">${draw(root)}</ul>`;
}
$('#sideBody').addEventListener('toggle', (e) => {
	const d = e.target.closest?.('details.tag-node'); if (!d) return;
	const open = new Set(store.get('tagsOpen', [])); if (d.open) open.add(d.dataset.tag); else open.delete(d.dataset.tag);
	store.set('tagsOpen', [...open].slice(-200));
}, true);
function markActive() {
	$$('#sideBody .t-row.active').forEach((x) => x.classList.remove('active'));
	if (current.path) $$('#sideBody a.t-row').forEach((a) => { if (a.dataset.path === current.path) { a.classList.add('active'); a.setAttribute('aria-current', 'page'); } });
}
async function revealInTree(p) {
	const parts = p.split('/');
	let changed = false;
	for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join('/'); if (!expanded.has(d)) { expanded.add(d); changed = true; } }
	if (changed) { store.set('expanded', [...expanded].slice(-200)); if (sideTab === 'files') await renderSide(); }
	else markActive();
}

// ---- Hover preview (mouse only): hold the pointer on a link to a note to see its start. Uses the same access-checked
// note API as opening it, so a hidden note can't be previewed. Ctrl/Cmd + click still opens in a new tab. ----
const hoverCache = new Map();
let hoverEl = null, hoverT = 0, hoverFor = null;
function hoverHide() { clearTimeout(hoverT); hoverFor = null; if (hoverEl) hoverEl.hidden = true; }
if (window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) {
	document.addEventListener('mouseover', (e) => {
		const a = e.target.closest?.('a[href^="/n/"]');
		if (!a || a === hoverFor || !a.closest('.prose, .results, .side-list, .cv-node, .bl-list')) { if (!a && !e.target.closest?.('.hover-pop')) hoverHide(); return; }
		hoverHide(); hoverFor = a;
		hoverT = setTimeout(async () => {
			const u = new URL(a.href, location.href); if (u.origin !== location.origin) return;
			const p = decodePath(u.pathname.slice(3));
			if (/\.(base|canvas)$/i.test(p)) return;
			let n = hoverCache.get(p);
			if (!n) { try { n = await api('/api/v1/note?path=' + encodeURIComponent(p)); hoverCache.set(p, n); setTimeout(() => hoverCache.delete(p), 60000); } catch { return; } }
			if (hoverFor !== a || !n.html) return;
			if (!hoverEl) { hoverEl = document.createElement('div'); hoverEl.className = 'hover-pop prose'; hoverEl.setAttribute('role', 'tooltip'); document.body.appendChild(hoverEl); hoverEl.addEventListener('mouseleave', hoverHide); }
			const tmp = document.createElement('div'); tmp.innerHTML = n.html;
			tmp.querySelectorAll('iframe, video, audio, script').forEach((x) => x.remove());
			const kids = [...tmp.children].slice(0, 8);
			hoverEl.innerHTML = `<div class="hover-head"><b>${esc(n.title || p)}</b> <small class="muted">${fmtDate(n.mtime)}</small></div>`;
			kids.forEach((k) => hoverEl.appendChild(k));
			hoverEl.hidden = false;
			const r = a.getBoundingClientRect(), w = Math.min(420, window.innerWidth - 24);
			hoverEl.style.width = w + 'px';
			hoverEl.style.left = Math.max(12, Math.min(r.left, window.innerWidth - w - 12)) + 'px';
			const below = r.bottom + 8, h = hoverEl.offsetHeight;
			hoverEl.style.top = (below + h > window.innerHeight - 8 && r.top - h - 8 > 0 ? r.top - h - 8 : below) + window.scrollY + 'px';
		}, 450);
	});
	document.addEventListener('mouseout', (e) => { if (hoverFor && !e.relatedTarget?.closest?.('.hover-pop') && !hoverFor.contains(e.relatedTarget)) { const was = hoverFor; setTimeout(() => { if (hoverFor === was && !hoverEl?.matches(':hover')) hoverHide(); }, 200); } });
	document.addEventListener('scroll', hoverHide, { passive: true, capture: true });
	document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hoverHide(); });
}

// ---- Router ----
const routes = [
	[/^\/$/, viewHome],
	[/^\/n\/(.+)$/, (m) => viewNote(decodePath(m[1]))],
	[/^\/f\/(.+)$/, (m) => viewFolder(decodePath(m[1]))],
	[/^\/search$/, viewSearch],
	[/^\/tags$/, viewTags],
	[/^\/tags\/(.+)$/, (m) => viewTag(decodePath(m[1]))],
	[/^\/recent$/, viewRecent],
	[/^\/graph$/, viewGraph],
	[/^\/settings$/, viewSettings],
	[/^\/edit\/(.+)$/, (m) => viewEdit(decodePath(m[1]))],
	[/^\/new$/, () => viewEdit(null)],
	[/^\/history\/(.+)$/, (m) => viewHistory(decodePath(m[1]))],
	[/^\/random$/, viewRandom],
	[/^\/today$/, () => viewDaily('')],
	[/^\/daily\/(\d{4}-\d{2}-\d{2})$/, (m) => viewDaily(m[1])],
	[/^\/clip$/, () => viewClip()],
	[/^\/chats(?:\/([\w-]+))?$/, async (m) => (await chatsMod()).viewChats(m[1] || '', chatCtx())],
	[/^\/tasks$/, viewTasks],
	[/^\/calendar$/, viewCalendar],
	[/^\/trash$/, viewTrash],
	[/^\/bookmarks$/, async () => { sideTab = 'bookmarks'; store.set('tab', sideTab); renderSide(); if (narrow()) drawer(true); main.innerHTML = '<h1 class="page-title">Bookmarks</h1><ul class="side-list bm-list" id="bmPage"></ul>'; $('#bmPage').innerHTML = await bookmarksHtml(); }],
];
function decodePath(s) { return s.split('/').map((x) => { try { return decodeURIComponent(x); } catch { return x; } }).join('/'); }
let leaveGuard = null;
async function navigate(url, { replace = false } = {}) {
	if (leaveGuard && !(await leaveGuard())) return;
	leaveGuard = null;
	if (replace) history.replaceState({}, '', url); else history.pushState({}, '', url);
	await render();
}
async function render() {
	hoverHide();
	const path = location.pathname;
	document.body.classList.remove('is-chat');
	current = { path: '' };
	editorApi = null;
	stopGraphs();
	if (narrow()) drawer(false);
	for (const [re, fn] of routes) {
		const m = re.exec(path);
		if (m) {
			main.innerHTML = '<div class="loading">Loading…</div>';
			try { await fn(m); } catch (e) { if (e.message !== 'Signed out') main.innerHTML = `<h1 class="page-title">${e.status === 404 ? 'Not found' : 'Something went wrong'}</h1><p class="muted">${esc(e.status === 404 ? 'There is no note here, or it is not shared with you.' : e.message)}</p><p><a class="btn" href="/">Home</a></p>`; }
			if (document.body.classList.contains('is-chat')) { /* a chat places itself */ } else if (!location.hash) window.scrollTo(0, 0); else document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
			markActive();
			return;
		}
	}
	main.innerHTML = '<h1 class="page-title">Not found</h1>';
}
window.addEventListener('popstate', () => render());
document.addEventListener('click', (e) => {
	if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
	const a = e.target.closest('a[href]');
	if (!a || a.target || a.hasAttribute('download')) return;
	const u = new URL(a.href, location.href);
	if (u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname.startsWith('/auth/') || u.pathname.startsWith('/static/') || u.pathname === '/llms.txt') return;
	if (u.pathname === location.pathname && u.hash) return;
	e.preventDefault();
	navigate(u.pathname + u.search + u.hash);
});

// ---- Views ----
function crumbs(p, isFolder = false) {
	const parts = p.split('/');
	const out = [`<a href="/">Vault</a>`];
	for (let i = 0; i < parts.length - (isFolder ? 0 : 1); i++) out.push(`<span class="sep">/</span><a href="${folderUrl(parts.slice(0, i + 1).join('/'))}">${esc(parts[i])}</a>`);
	return `<nav class="crumbs" aria-label="Folders">${out.join('')}</nav>`;
}
function resultRow(e, extra = '') {
	const ic = e.locked ? 'lock' : e.kind === 'file' ? 'file' : 'note';
	return `<li><a class="r ${e.locked ? 'locked' : ''}" href="${noteUrl(e.path)}">${icon(ic)}<span class="t">${esc(e.title)}${e.locked ? ' <span class="chip warn">Locked</span>' : ''}${e.titleOnly ? ' <span class="chip">Title only</span>' : ''}</span><span class="p">${esc(e.path)}${e.mtime ? ' · ' + fmtDate(e.mtime) : ''}${e.kind === 'file' || e.locked ? ' · ' + fmtSize(e.size) : ''}</span>${e.snippet ? `<span class="s">${e.snippet}</span>` : ''}${extra}</a></li>`;
}

async function viewHome() {
	document.title = me.siteName || 'dnaie_md';
	const [recent, src, readme, host] = await Promise.all([
		api('/api/v1/recent?limit=12'),
		me.editor ? api('/api/v1/sources').catch(() => ({ sources: [] })) : { sources: [] },
		api('/api/v1/note?path=README.md').catch(() => null),
		me.hosted ? api('/api/hosted/me').catch(() => null) : null,
	]);
	const srcCards = src.sources.map((s) => `<a class="card" href="${folderUrl('Sources/' + s.id)}"><h3>${esc(s.id)}</h3><p>${s.ok === false ? `<span class="bad">Last sync failed</span> · last good ${fmtDate(Date.parse(s.lastOk)) || 'never'}` : `Synced ${fmtDate(Date.parse(s.scannedAt))}`}</p><p>${s.copied} docs · ${s.listed} listed · ${s.locked} locked</p></a>`).join('');
	const joined = new URLSearchParams(location.search).get('joined');
	if (joined) history.replaceState({}, '', '/');
	const shared = host && !host.owner ? `<div class="team-banner">${icon('users')}<span><strong>${esc(host.workspaceName)}</strong> is shared with you${host.ownerName ? ` by ${esc(host.ownerName)}` : ''}. ${me.readOnlyRules?.length ? 'Some folders are read-only for you.' : 'You can read, add and change notes here.'} <a href="/settings#team">How sharing works</a></span></div>` : '';
	const empty = `<li class="empty-state">${icon('note')}<p><b>No notes yet.</b></p><p class="muted">Start with a note: a to-do list, meeting notes, an idea. It saves itself as you type.</p>${me.editor ? `<p><a class="btn primary" href="/new">${icon('plus')} Write your first note</a></p>` : ''}</li>`;
	main.innerHTML = `${joined && host ? `<div class="team-banner ok">${icon('check')}<span>Welcome to <strong>${esc(host.workspaceName)}</strong>! You joined the team.</span></div>` : ''}${shared}<div class="home-hero"><h1>${esc(me.name ? 'Hello, ' + me.name.split(' ')[0] : 'dnaie_md')}</h1><p>${esc(me.description || '')} Press <kbd>Ctrl</kbd> <kbd>K</kbd> to find anything.</p></div>
	<div class="row">${me.editor ? `<a class="btn primary" href="/new">${icon('plus')} New note</a> ` : ''}<a class="btn" href="/search">${icon('search')} Search</a> <a class="btn" href="/graph">${icon('graph')} Graph</a></div>
	<div id="gettingStarted"></div>
	<h2 class="section-title">Recently changed</h2>
	<ul class="results" id="homeRecent">${recent.items.map((e) => resultRow(e)).join('') || empty}</ul>
	${srcCards ? `<h2 class="section-title">Sources</h2><div class="cards">${srcCards}</div>` : ''}
	${readme?.html ? `<h2 class="section-title">About this vault</h2><div class="prose">${readme.html}</div>` : ''}`;
	if (host && host.canInvite && me.gettingStarted !== 'hidden') gettingStarted(host, recent.items);
}
// Getting started (new hosted workspaces, owner): three steps that tick themselves off; can be hidden.
async function gettingStarted(host, recentItems) {
	const box = $('#gettingStarted'); if (!box) return;
	const [inv, tok, ai] = await Promise.all([api('/api/hosted/invites').catch(() => ({ invites: [] })), api('/api/v1/tokens').catch(() => ({ tokens: [] })), api('/api/v1/ai-preferences').catch(() => null)]);
	const steps = [
		{ done: recentItems.some((e) => e.path !== 'Welcome.md'), title: 'Write a note', text: 'Press New note and start typing. It saves itself.', href: '/new', cta: 'New note' },
		{ done: host.members > 0 || inv.invites.length > 0, title: 'Invite your team', text: 'Send a link; pick who can edit and who can only read. Keep some folders just for you.', href: '/settings#team', cta: 'Invite people' },
		{ done: host.apps.length > 0 || tok.tokens.some((t) => !t.revoked), title: 'Connect your AI', text: `Let Claude or another MCP app read and write your notes${ai && !ai.text ? ', and tell it how you like to work (AI preferences)' : ''}.`, href: '/settings#ai', cta: 'Connect' },
	];
	const n = steps.filter((x) => x.done).length;
	if (!document.body.contains(box)) return;
	box.innerHTML = `<section class="getting-started" aria-label="Getting started"><div class="gs-head"><h2>Get started <small class="muted">${n} of 3 done</small></h2><button class="btn small" id="gsHide">Hide</button></div>
		<ol>${steps.map((x) => `<li class="${x.done ? 'done' : ''}"><span class="gs-tick" aria-hidden="true">${x.done ? icon('check') : ''}</span><span class="gs-txt"><strong>${esc(x.title)}</strong><span class="muted">${esc(x.text)}</span></span>${x.done ? '<span class="chip">Done</span>' : `<a class="btn small primary" href="${x.href}">${esc(x.cta)}</a>`}</li>`).join('')}</ol></section>`;
	$('#gsHide').addEventListener('click', async () => { box.innerHTML = ''; me.gettingStarted = 'hidden'; try { await api('/api/v1/prefs', { method: 'PUT', body: { gettingStarted: 'hidden' } }); } catch { /* shown again next time */ } });
}

// ---- Trash: notes and files deleted in the last 30 days (from the history), with Restore ----
async function viewTrash() {
	document.title = 'Trash · dnaie_md';
	const t = await api('/api/v1/trash');
	main.innerHTML = `<h1 class="page-title">${icon('trash')} Trash</h1>
	<p class="help">Notes and files deleted in the last ${t.days} days. Restore puts one back where it was. ${t.history ? 'Older ones are still in the history until it is cleared in Settings.' : 'History is off on this install, so deleted notes cannot be brought back.'}</p>
	<ul class="results trash-list">${t.items.map((x) => `<li><div class="r">${icon(x.kind === 'note' ? 'note' : 'file')}<span class="t">${esc(x.title)}</span><span class="p">${esc(x.path)} · deleted ${fmtDate(x.deletedAt)}${x.by ? ' by ' + esc(x.by) : ''}</span>${x.canRestore ? `<span class="trash-act"><button class="btn small" data-restore="${esc(x.path)}">Restore</button></span>` : '<span class="p">You cannot restore this here</span>'}</div></li>`).join('') || `<li class="empty-state">${icon('trash')}<p><b>The trash is empty.</b></p><p class="muted">When you delete a note it waits here for ${t.days} days.</p></li>`}</ul>`;
	main.addEventListener('click', async (e) => {
		const b = e.target.closest('button[data-restore]'); if (!b) return;
		b.disabled = true;
		try { const r = await api('/api/v1/trash/restore', { method: 'POST', body: { path: b.dataset.restore } }); toast('Restored'); renderSide(); navigate(noteUrl(r.path)); }
		catch (err) { b.disabled = false; toast(err.message); }
	});
}

async function viewFolder(dir) {
	current.path = '';
	const { items } = await api('/api/v1/tree?dir=' + encodeURIComponent(dir));
	document.title = dir.split('/').pop() + ' · dnaie_md';
	const ro = (me.readOnlyFolders || []).some((f) => dir === f || dir.startsWith(f + '/'));
	const roRule = (me.readOnlyRules || []).some((f) => dir === f || dir.startsWith(f + '/'));
	const canNew = me.editor && !ro && !roRule;
	main.innerHTML = `${crumbs(dir, true)}<div class="note-head"><h1>${esc(dir.split('/').pop())}</h1>${canNew ? `<div class="note-tools"><a class="btn small" href="/new?dir=${encodeURIComponent(dir)}">${icon('plus')} New note here</a></div>` : ''}</div>
	<p class="meta-line">${items.length} item${items.length === 1 ? '' : 's'}${ro ? ' · copies from elsewhere, read-only here' : roRule ? ' · read-only for you' : ''}</p>
	<ul class="results">${items.map((it) => {
		if (it.hiddenInside) return `<li><div class="r locked">${icon('lock')}<span class="t">${esc(it.name)}</span><span class="p">Private section: only its name is shared</span></div></li>`;
		if (it.type === 'dir' || it.type === 'section') return `<li><a class="r" href="${folderUrl(it.path)}">${icon(typeIcon(it.type))}<span class="t">${esc(it.name)}</span><span class="p">${it.namesOnly ? 'Private: section names only' : it.count + ' item' + (it.count === 1 ? '' : 's') + (it.mtime ? ' · ' + fmtDate(it.mtime) : '')}</span></a></li>`;
		return resultRow({ ...it, title: it.title || it.name });
	}).join('') || `<li class="empty-state">${icon('folder')}<p><b>This folder is empty.</b></p>${canNew ? `<p><a class="btn primary" href="/new?dir=${encodeURIComponent(dir)}">${icon('plus')} New note here</a></p>` : ''}</li>`}</ul>`;
}

function lockedCard(n) {
	const isFile = n.kind === 'file';
	return `${crumbs(n.path)}<div class="lock-card">${icon(isFile ? 'file' : 'lock', 'big')}<h1>${esc(n.title)}</h1>
	<p>${isFile ? 'Listed only: this file is not copied into the vault (binary, code or too big).' : '<strong>Locked. Not viewable here.</strong> This item may hold keys, passwords, backups or transcripts, so only its name and size are recorded. Its contents are never copied, indexed or served.'}</p>
	<dl><dt>Path</dt><dd>${esc(n.path)}</dd>${n.origin ? `<dt>Source</dt><dd>${esc(n.origin)}</dd>` : ''}<dt>${n.isDir ? 'Total size' : 'Size'}</dt><dd>${fmtSize(n.size)}</dd>${n.count ? `<dt>Files</dt><dd>${n.count}</dd>` : ''}<dt>Modified</dt><dd>${n.mtime ? new Date(n.mtime).toLocaleString('en-GB') : 'unknown'}</dd></dl></div>`;
}

// ---- Properties (front-matter), typed ----
const PROP_TYPES = { text: 'Text', multitext: 'List', number: 'Number', checkbox: 'Checkbox', date: 'Date', datetime: 'Date and time', tags: 'Tags', aliases: 'Aliases' };
const isListType = (t) => t === 'multitext' || t === 'tags' || t === 'aliases';
function propView(r) {
	const v = r.value;
	let dd;
	if (r.readOnly) dd = `<code>${esc(String(v ?? ''))}</code>`;
	else if (isListType(r.type)) dd = (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => (r.type === 'tags' ? `<a class="chip" href="/tags/${encodeURIComponent(String(x).replace(/^#/, ''))}">#${esc(String(x).replace(/^#/, ''))}</a>` : `<span class="chip">${esc(String(x))}</span>`)).join(' ') || '<span class="muted">empty</span>';
	else if (r.type === 'checkbox') dd = `<input type="checkbox" disabled ${v ? 'checked' : ''} aria-label="${esc(r.key)}">`;
	else if (r.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) dd = `<time datetime="${esc(v)}">${esc(new Date(v + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))}</time>`;
	else dd = esc(String(v ?? ''));
	return `<dt>${esc(r.key)}</dt><dd data-type="${esc(r.type)}">${dd}</dd>`;
}
function propControl(r) {
	const k = esc(r.key), v = r.value;
	if (r.readOnly) return `<code class="pr-ro" title="Nested or repeated: edit it in the text">${esc(String(v ?? ''))}</code>`;
	if (isListType(r.type)) return `<div class="pr-chips">${(Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x, i) => `<span class="pr-chip">${esc(String(x))}<button type="button" class="pr-x" data-i="${i}" aria-label="Remove ${esc(String(x))}">&times;</button></span>`).join('')}<input type="text" class="pr-in pr-chip-in" placeholder="Add" aria-label="Add to ${k}" enterkeyhint="done"></div>`;
	if (r.type === 'checkbox') return `<label class="pr-check"><input type="checkbox" class="pr-in" ${v ? 'checked' : ''} aria-label="${k}"></label>`;
	if (r.type === 'number') return `<input class="pr-in" type="number" step="any" value="${esc(v ?? '')}" aria-label="${k}">`;
	if (r.type === 'date') return `<input class="pr-in" type="date" value="${esc(/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? v : '')}" aria-label="${k}">`;
	if (r.type === 'datetime') return `<input class="pr-in" type="datetime-local" value="${esc(String(v ?? '').replace(' ', 'T').slice(0, 16))}" aria-label="${k}">`;
	return `<input class="pr-in" type="text" value="${esc(v ?? '')}" aria-label="${k}">`;
}

// JSON Canvas board: nodes positioned with CSSOM (the CSP blocks style attributes), edges as SVG paths, pan and zoom.
function canvasBoard(host, cv) {
	if (cv.error) { host.innerHTML = `<p class="err">${esc(cv.error)}</p>`; return; }
	const PAD = 40, nodes = cv.nodes || [];
	host.innerHTML = `<div class="cv-wrap"><div class="cv-tools"><button class="btn small" data-z="fit">Fit</button><button class="btn small" data-z="in" aria-label="Zoom in">+</button><button class="btn small" data-z="out" aria-label="Zoom out">&minus;</button></div><div class="cv-view" tabindex="0" aria-label="Canvas board"><div class="cv-stage"></div></div></div>`;
	const view = $('.cv-view', host), stage = $('.cv-stage', host);
	if (!nodes.length) { stage.innerHTML = '<p class="muted cv-empty">This canvas is empty.</p>'; return; }
	const minX = Math.min(...nodes.map((n) => n.x)), minY = Math.min(...nodes.map((n) => n.y));
	const W = Math.max(...nodes.map((n) => n.x + n.w)) - minX + PAD * 2, H = Math.max(...nodes.map((n) => n.y + n.h)) - minY + PAD * 2;
	stage.style.width = W + 'px'; stage.style.height = H + 'px';
	const col = (c) => (!c ? '' : /^[1-6]$/.test(c) ? `var(--cv-${c})` : c);
	const NS = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('class', 'cv-edges'); svg.setAttribute('width', W); svg.setAttribute('height', H); svg.setAttribute('aria-hidden', 'true');
	stage.appendChild(svg);
	const byId = new Map();
	for (const n of nodes) {
		const el = document.createElement('div');
		el.className = `cv-node cv-${n.type}${n.color ? ' cv-colored' : ''}`; el.dataset.id = n.id;
		el.style.left = (n.x - minX + PAD) + 'px'; el.style.top = (n.y - minY + PAD) + 'px'; el.style.width = n.w + 'px'; el.style.height = n.h + 'px';
		if (n.color) el.style.setProperty('--cv-c', col(n.color));
		if (n.type === 'group') el.innerHTML = n.label ? `<span class="cv-label">${esc(n.label)}</span>` : '';
		else if (n.type === 'link') el.innerHTML = n.url ? `<a class="cv-link" href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">${esc(n.label)}</a>` : `<span class="muted">${esc(n.label)}</span>`;
		else if (n.img) el.innerHTML = `<img src="${esc(n.img)}" alt="" loading="lazy">`;
		else if (n.missing !== undefined) el.innerHTML = `<p class="muted cv-missing">File not found: ${esc(n.missing)}</p>`;
		else el.innerHTML = `<div class="prose cv-body">${n.html || ''}</div>`;
		stage.appendChild(el); byId.set(n.id, { n, x: n.x - minX + PAD, y: n.y - minY + PAD });
	}
	// Edges: from the given side (or the facing one), a curve, arrow ends as markers.
	const defs = document.createElementNS(NS, 'defs');
	const marker = (id, c) => { const m = document.createElementNS(NS, 'marker'); m.setAttribute('id', id); m.setAttribute('viewBox', '0 0 10 10'); m.setAttribute('refX', '9'); m.setAttribute('refY', '5'); m.setAttribute('markerWidth', '8'); m.setAttribute('markerHeight', '8'); m.setAttribute('orient', 'auto-start-reverse'); const pth = document.createElementNS(NS, 'path'); pth.setAttribute('d', 'M0,0 L10,5 L0,10 z'); pth.setAttribute('class', 'cv-arrow'); if (c) pth.style.fill = c; m.appendChild(pth); defs.appendChild(m); };
	svg.appendChild(defs);
	const pt = (b, side) => { const { x, y } = b, { w, h } = b.n; return side === 'top' ? [x + w / 2, y] : side === 'bottom' ? [x + w / 2, y + h] : side === 'left' ? [x, y + h / 2] : [x + w, y + h / 2]; };
	const face = (a, b) => { const dx = (b.x + b.n.w / 2) - (a.x + a.n.w / 2), dy = (b.y + b.n.h / 2) - (a.y + a.n.h / 2); return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'bottom' : 'top'); };
	const NORM = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
	let mi = 0;
	for (const e of cv.edges || []) {
		const a = byId.get(e.from), b = byId.get(e.to); if (!a || !b) continue;
		const fs = e.fromSide || face(a, b), ts = e.toSide || face(b, a);
		const [x1, y1] = pt(a, fs), [x2, y2] = pt(b, ts); const d = Math.max(40, Math.hypot(x2 - x1, y2 - y1) / 3);
		const pth = document.createElementNS(NS, 'path');
		pth.setAttribute('d', `M${x1},${y1} C${x1 + NORM[fs][0] * d},${y1 + NORM[fs][1] * d} ${x2 + NORM[ts][0] * d},${y2 + NORM[ts][1] * d} ${x2},${y2}`);
		pth.setAttribute('class', 'cv-edge'); const c = col(e.color); if (c) pth.style.stroke = c;
		const id = `cvm${mi++}`; marker(id, c);
		if (e.toEnd === 'arrow') pth.setAttribute('marker-end', `url(#${id})`);
		if (e.fromEnd === 'arrow') pth.setAttribute('marker-start', `url(#${id})`);
		svg.appendChild(pth);
		if (e.label) { const t = document.createElementNS(NS, 'text'); t.setAttribute('x', (x1 + x2) / 2); t.setAttribute('y', (y1 + y2) / 2 - 6); t.setAttribute('class', 'cv-elabel'); t.setAttribute('text-anchor', 'middle'); t.textContent = e.label; svg.appendChild(t); }
	}
	// Pan and zoom (mouse drag, wheel, two-finger pinch).
	let k = 1, tx = 0, ty = 0;
	const apply = () => { stage.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`; host.dataset.zoom = k.toFixed(3); };
	const fit = () => { const r = view.getBoundingClientRect(); k = Math.min(1, r.width / W, r.height / H); tx = (r.width - W * k) / 2; ty = (r.height - H * k) / 2; apply(); };
	const zoomAt = (f, cx, cy) => { const nk = Math.max(0.1, Math.min(4, k * f)); tx = cx - (cx - tx) * (nk / k); ty = cy - (cy - ty) * (nk / k); k = nk; apply(); };
	fit();
	$('.cv-tools', host).addEventListener('click', (e) => { const z = e.target.closest('[data-z]')?.dataset.z; const r = view.getBoundingClientRect(); if (z === 'fit') fit(); else if (z) zoomAt(z === 'in' ? 1.25 : 0.8, r.width / 2, r.height / 2); });
	view.addEventListener('wheel', (e) => { e.preventDefault(); const r = view.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
	const ptrs = new Map(); let pinch = null;
	view.addEventListener('pointerdown', (e) => { if (e.target.closest('a, button')) return; ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); view.setPointerCapture(e.pointerId); if (ptrs.size === 2) { const [p1, p2] = [...ptrs.values()]; pinch = { d: Math.hypot(p1.x - p2.x, p1.y - p2.y) }; } });
	view.addEventListener('pointermove', (e) => {
		const prev = ptrs.get(e.pointerId); if (!prev) return;
		const cur = { x: e.clientX, y: e.clientY }; ptrs.set(e.pointerId, cur);
		if (ptrs.size === 2 && pinch) { const [p1, p2] = [...ptrs.values()]; const d = Math.hypot(p1.x - p2.x, p1.y - p2.y); const r = view.getBoundingClientRect(); zoomAt(d / pinch.d, (p1.x + p2.x) / 2 - r.left, (p1.y + p2.y) / 2 - r.top); pinch.d = d; }
		else if (ptrs.size === 1) { tx += cur.x - prev.x; ty += cur.y - prev.y; apply(); }
	});
	const up = (e) => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null; };
	view.addEventListener('pointerup', up); view.addEventListener('pointercancel', up);
	view.addEventListener('keydown', (e) => { const st = 40; if (e.key === '+' || e.key === '=') zoomAt(1.25, view.clientWidth / 2, view.clientHeight / 2); else if (e.key === '-') zoomAt(0.8, view.clientWidth / 2, view.clientHeight / 2); else if (e.key === '0') fit(); else if (e.key.startsWith('Arrow')) { tx += e.key === 'ArrowLeft' ? st : e.key === 'ArrowRight' ? -st : 0; ty += e.key === 'ArrowUp' ? st : e.key === 'ArrowDown' ? -st : 0; apply(); } else return; e.preventDefault(); });
}

async function viewNote(p) {
	current.path = p;
	const view = new URLSearchParams(location.search).get('view') || '';
	const asText = view === 'text' || !me.chats, here = location.pathname + location.search;
	const n = await api('/api/v1/note?path=' + encodeURIComponent(p) + (asText ? '' : '&chat=1') + (view ? '&view=' + encodeURIComponent(view) : ''));
	if (location.pathname + location.search !== here) return; // gone elsewhere meanwhile (quick back or forward)
	document.title = n.title + ' · dnaie_md';
	revealInTree(p);
	if (n.chat) return (await chatsMod()).openChat(n, chatCtx());
	if (n.kind === 'locked' || n.kind === 'file') { main.innerHTML = lockedCard(n); return; }
	if (n.kind === 'canvas' && !n.titleOnly) {
		main.innerHTML = `${crumbs(p)}<div class="note-head"><h1>${esc(n.title)}</h1><div class="note-tools">${n.editable ? `<a class="btn small" href="/edit/${enc(p)}">${icon('edit')} Edit as text</a>` : ''}<a class="btn small" href="/api/v1/raw?path=${encodeURIComponent(p)}" target="_blank" rel="noopener">Source</a>${me.history ? `<a class="btn small" href="/history/${enc(p)}">${icon('history')} History</a>` : ''}</div></div>
			<div class="meta-line"><span class="chip">Canvas</span><span>Updated ${fmtDate(n.mtime)}</span><span class="muted">Drag to move, pinch or wheel to zoom.</span></div><div id="cvHost"></div>`;
		canvasBoard($('#cvHost'), n.canvas || { error: 'Could not read this canvas' });
		return;
	}
	if (n.kind === 'base' && !n.titleOnly) {
		// Obsidian Bases: read-only views, built on the server from the notes you can read.
		main.innerHTML = `${crumbs(p)}<div class="note-head"><h1>${esc(n.title)}</h1><div class="note-tools">${n.editable ? `<a class="btn small" href="/edit/${enc(p)}">${icon('edit')} Edit as text</a>` : ''}<a class="btn small" href="/api/v1/raw?path=${encodeURIComponent(p)}" target="_blank" rel="noopener">Source</a>${me.history ? `<a class="btn small" href="/history/${enc(p)}">${icon('history')} History</a>` : ''}</div></div>
			<div class="meta-line"><span class="chip">Base</span><span>Updated ${fmtDate(n.mtime)}</span><span class="muted">Views are read-only here; change them in the .base file.</span></div><div class="base-page">${n.html}</div>`;
		return;
	}
	if (n.titleOnly) { main.innerHTML = `${crumbs(p)}<div class="lock-card">${icon('lock', 'big')}<h1>${esc(n.title)}</h1><p>The owner shares only the titles in this section, not the note itself.</p></div>`; return; }
	const visChip = n.visibility === 'personal' ? `<span class="chip" title="Personal: private to you">${icon('lock')} Personal${n.personal?.mode ? ' · team sees ' + ({ hidden: 'nothing', name: 'section name', titles: 'titles', team: 'everything', public: 'everything (public)' }[n.personal.mode]) : ''}</span>`
		: `<span class="chip ${n.visibility === 'public' ? 'ok' : ''}">${{ private: 'Private', team: 'Team', public: 'Public' }[n.visibility] || n.visibility}</span>`;
	const fm = n.props?.length ? `<details class="props"><summary>Properties (${n.props.length})</summary><dl>${n.props.map(propView).join('')}</dl></details>`
		: n.fm && Object.keys(n.fm).length ? `<details class="props"><summary>Properties (${Object.keys(n.fm).length})</summary><dl>${Object.entries(n.fm).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</dd>`).join('')}</dl></details>` : '';
	const outline = (n.outline || []).filter((h) => h.level <= 4);
	const bl = n.backlinks || { items: [], privateCount: 0 };
	main.innerHTML = `<div class="note-wrap"><article>
		${crumbs(p)}
		<div class="note-head"><h1>${esc(n.title)}</h1><div class="note-tools">${chatButton(n)}
			${n.editable ? `<a class="btn small" href="/edit/${enc(p)}" title="Edit (E)">${icon('edit')} Edit</a>` : ''}
			${me.history ? `<a class="btn small" href="/history/${enc(p)}">${icon('history')} History</a>` : ''}
			<button class="btn small" id="copyPath" title="Copy the path for an AI or a link">${icon('copy')} Copy</button>
			${me.uid ? `<button class="btn small" id="starBtn" aria-pressed="false" title="Bookmark this note">${icon('star')}<span class="only-wide"> Bookmark</span></button>` : ''}
		</div></div>
		${n.daily ? `<nav class="daily-nav" aria-label="Daily notes"><a class="btn small" href="/daily/${n.daily.prev}" rel="prev" title="Previous day">&larr; ${esc(n.daily.prev)}</a><a class="btn small" href="/today">Today</a><a class="btn small" href="/daily/${n.daily.next}" rel="next" title="Next day">${esc(n.daily.next)} &rarr;</a></nav>` : ''}
		<div class="meta-line">${visChip}${n.readOnly ? `<span class="chip" title="${esc(n.origin || '')}">Copy from ${esc(p.split('/')[1] || 'a source')}, read-only</span>` : ''}<span>Updated ${fmtDate(n.mtime)}</span>${n.count ? `<span class="wc" title="${n.count.characters} characters">${n.count.words} word${n.count.words === 1 ? '' : 's'} · ${n.count.minutes} min read</span>` : `<span>${fmtSize(n.size)}</span>`}${(n.tags || []).map((t) => `<a class="tag" href="/tags/${enc(t)}">#${esc(t)}</a>`).join(' ')}</div>
		${fm}
		<div class="prose${(n.cssclasses || []).map((c) => ' ' + esc(c)).join('')}" id="noteBody">${n.html}</div>
	</article>
	<aside class="note-side" aria-label="About this note">
		${outline.length > 1 ? `<section class="panel outline-panel"><h2>On this page</h2><ul>${outline.map((h) => `<li><a class="lv${h.level}" href="#${esc(h.id)}">${esc(h.text)}</a>${me.uid ? `<button class="icon-btn hstar" data-hid="${esc(h.id)}" data-htext="${esc(h.text)}" aria-label="Bookmark the heading ${esc(h.text)}">${icon('star')}</button>` : ''}</li>`).join('')}</ul></section>` : ''}
		<section class="panel"><h2>Backlinks (${bl.items.length + bl.privateCount})</h2><ul>${bl.items.map((b) => `<li><a href="${noteUrl(b.path)}">${esc(b.title)}<span class="snip">${esc(b.path)}</span></a>${b.context ? `<p class="ctx">${b.context}</p>` : ''}</li>`).join('')}${bl.privateCount ? `<li class="private-stub">${bl.privateCount === 1 ? 'A private note' : bl.privateCount + ' private notes'} also link${bl.privateCount === 1 ? 's' : ''} here</li>` : ''}${!bl.items.length && !bl.privateCount ? '<li class="empty muted">No notes link here yet.</li>' : ''}</ul></section>
		<section class="panel" id="outPanel"><h2>Outgoing links</h2><ul><li class="empty muted">Looking…</li></ul></section>
		<section class="panel" id="unlinkedPanel"><h2>Unlinked mentions</h2><ul><li class="empty muted">Looking…</li></ul></section>
		<section class="panel"><h2>Links <a class="small-link" href="/graph?path=${encodeURIComponent(p)}&amp;depth=2">Open local graph</a></h2><canvas class="mini-graph" id="miniGraph" aria-label="Notes linked to and from this note"></canvas></section>
		${n.origin ? `<section class="panel"><h2>Source</h2><p class="muted">${esc(n.origin)}</p></section>` : ''}
	</aside></div>`;
	$('#chatTopic')?.addEventListener('click', async (e) => { store.set('chatGroup', e.currentTarget.dataset.topic); await chatCtx().showTab(); if (narrow()) drawer(true); });
	$('#copyPath').addEventListener('click', async () => {
		try { await navigator.clipboard.writeText(location.origin + '/api/v1/raw?path=' + encodeURIComponent(p)); toast('Raw markdown link copied'); } catch { toast(p); }
	});
	const star = $('#starBtn');
	if (star) {
		const show = (on) => { star.setAttribute('aria-pressed', String(on)); star.querySelector('use').setAttribute('href', `/static/icons.svg?v=${BUILD}#${on ? 'star-on' : 'star'}`); star.title = on ? 'Remove the bookmark' : 'Bookmark this note'; };
		bookmarks().then((r) => show(r.items.some((b) => b.type === 'note' && b.path === p))).catch(() => {});
		star.addEventListener('click', async () => { try { show(await bmToggle({ type: 'note', path: p })); } catch (err) { toast(err.message); } });
	}
	$('.outline-panel')?.addEventListener('click', async (e) => { const b = e.target.closest('.hstar'); if (!b) return; try { await bmToggle({ type: 'heading', path: p, sub: b.dataset.hid, title: b.dataset.htext }); } catch (err) { toast(err.message); } });
	if (n.html.includes('<math')) mathCss();
	fillQueries($('#noteBody')); renderMermaid($('#noteBody')); inlinePdfs($('#noteBody'));
	// Tasks: the owner (or an editor) ticks them here; the file changes and a history entry is made.
	$('#noteBody').addEventListener('change', async (e) => {
		const box = e.target.closest('input.task'); if (!box || box.disabled || box.closest('.embed')) return;
		box.disabled = true;
		try {
			const r = await api('/api/v1/note/task', { method: 'POST', body: { path: p, index: Number(box.dataset.task), line: Number(box.dataset.line), baseHash: n.hash, done: box.checked } });
			n.hash = r.hash; box.closest('li')?.setAttribute('data-status', r.status);
		} catch (err) { box.checked = !box.checked; toast(err.status === 409 ? 'This note changed elsewhere; reload to see it' : err.message); }
		box.disabled = false;
	});
	api('/api/v1/outgoing?path=' + encodeURIComponent(p)).then(({ items, privateCount }) => {
		const ul = $('#outPanel ul'); if (!ul) return;
		ul.innerHTML = items.map((o) => o.missing
			? `<li class="out-missing"><span>${esc(o.raw)}</span> <a class="btn small" href="/new?title=${encodeURIComponent(o.raw.split('/').pop())}">Create</a></li>`
			: `<li><a href="${noteUrl(o.path)}">${esc(o.title)}<span class="snip">${esc(o.path)}</span></a></li>`).join('')
			+ (privateCount ? `<li class="private-stub">${privateCount === 1 ? 'A private note' : privateCount + ' private notes'}</li>` : '')
			|| '<li class="empty muted">No links from this note.</li>';
	}).catch(() => {});
	const loadUnlinked = () => api('/api/v1/unlinked?path=' + encodeURIComponent(p)).then(({ items }) => {
		const ul = $('#unlinkedPanel ul'); if (!ul) return;
		ul.innerHTML = items.length ? items.map((u) => `<li><a href="${noteUrl(u.path)}">${esc(u.title)}<span class="snip">${u.snippet}</span></a>${u.writable ? `<button class="btn small link-it" data-src="${esc(u.path)}" title="Turn this mention into a link">Link</button>` : ''}</li>`).join('') : '<li class="empty muted">None found.</li>';
	}).catch(() => {});
	loadUnlinked();
	$('#unlinkedPanel').addEventListener('click', async (e) => {
		const b = e.target.closest('button.link-it'); if (!b) return;
		b.disabled = true;
		try { await api('/api/v1/note/link-mention', { method: 'POST', body: { path: b.dataset.src, target: p } }); toast('Linked'); render(); } catch (err) { b.disabled = false; toast(err.message); }
	});
	api('/api/v1/graph?depth=1&path=' + encodeURIComponent(p)).then((g) => { const c = $('#miniGraph'); if (c) forceGraph(c, g, { center: p, mini: true }); }).catch(() => {});
}

const localIso = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const localNow = () => { const d = new Date(); return localIso(d) + 'T' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
// /today and /daily/YYYY-MM-DD: open that day's note, making it from the daily template the first time.
// /clip?url=&title=&text=: the share sheet (PWA share_target), the bookmarklet, or by hand. Saves a note in Inbox/.
async function viewClip() {
	const q = new URLSearchParams(location.search);
	let url = q.get('url') || '', text = q.get('text') || '';
	// Android often puts the link in text.
	if (!url) { const m = /https?:\/\/\S+/.exec(text); if (m) { url = m[0]; text = text.replace(m[0], '').trim(); } }
	document.title = 'Clip · dnaie_md';
	main.innerHTML = `<h1 class="page-title">Clip to a note</h1>
		<form id="clipForm" class="clip-form">
			<label>Title<input name="title" value="${esc(q.get('title') || '')}" placeholder="Taken from the page if empty"></label>
			<label>Link<input name="url" value="${esc(url)}" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="https://"></label>
			<label>Selected text<textarea name="text" rows="5">${esc(text)}</textarea></label>
			<label>Folder<input name="folder" value="Inbox" autocapitalize="off" spellcheck="false"></label>
			<label class="radio"><input type="checkbox" name="fetch" ${url ? 'checked' : ''}> Also save the page's article (fetched by the server, https only)</label>
			<div class="row"><button class="btn primary" type="submit">Save clip</button><a class="btn" href="/">Cancel</a></div>
		</form>
		<details class="help-box"><summary>Clip from any browser</summary><p>Drag this to your bookmarks bar, then press it on any page:
		<a class="btn small" id="bmLink" href="#">Clip to dnaie_md</a></p><p class="help">On Android, install dnaie_md as an app and use Share → dnaie_md.</p></details>`;
	// The bookmarklet is a javascript: URL; set through the DOM (never inline script in our own page).
	$('#bmLink').setAttribute('href', `javascript:void(location.href='${location.origin}/clip?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title)+'&text='+encodeURIComponent(String(getSelection())))`);
	$('#bmLink').addEventListener('click', (e) => { e.preventDefault(); toast('Drag it to your bookmarks bar'); });
	$('#clipForm').addEventListener('submit', async (e) => {
		e.preventDefault(); const f = new FormData(e.target); const btn = $('button[type=submit]', e.target); btn.disabled = true; btn.textContent = f.get('fetch') ? 'Fetching the page…' : 'Saving…';
		try {
			const r = await api('/api/v1/clip', { method: 'POST', body: { title: f.get('title'), url: f.get('url'), text: f.get('text'), folder: f.get('folder'), fetch: !!f.get('fetch') } });
			toast(r.fetched ? 'Clipped with the article' : 'Clipped'); navigate(noteUrl(r.path), { replace: true });
		} catch (err) { toast(err.message); btn.disabled = false; btn.textContent = 'Save clip'; }
	});
}
async function viewDaily(date) {
	const r = await api('/api/v1/daily', { method: 'POST', body: { date: date || localIso(), now: localNow(), create: !!me.editor } });
	if (r.exists === false) { main.innerHTML = `<h1 class="page-title">${esc(r.date)}</h1><p class="muted">There is no daily note for this day yet.</p><p><a class="btn" href="/daily/${r.prev}">&larr; ${esc(r.prev)}</a> <a class="btn" href="/daily/${r.next}">${esc(r.next)} &rarr;</a></p>`; return; }
	history.replaceState({}, '', noteUrl(r.path));
	if (r.created) renderSide();
	await render();
}
async function viewRandom() {
	const r = await api('/api/v1/random');
	history.replaceState({}, '', noteUrl(r.path));
	await render();
}
// ```query blocks: results come from the search API, so they only ever list what this viewer may read.
// ```mermaid: drawn by Mermaid in a sandboxed frame (opaque origin) that is only created on pages with a diagram; its SVG
// comes back as text and is shown as an image (blob: URL), so nothing from it runs in the app.
let mmFrame = null, mmReady = null; const mmWait = new Map(); let mmSeq = 0;
function mermaidFrame() {
	if (mmReady) return mmReady;
	mmReady = new Promise((resolve) => {
		mmFrame = document.createElement('iframe');
		mmFrame.setAttribute('sandbox', 'allow-scripts'); mmFrame.setAttribute('aria-hidden', 'true'); mmFrame.setAttribute('tabindex', '-1'); mmFrame.className = 'mm-frame';
		mmFrame.src = `/static/frames/mermaid.html?v=${BUILD}`;
		window.addEventListener('message', (e) => {
			if (e.source !== mmFrame.contentWindow || !e.data?.dnaieMermaid) return;
			if (e.data.ready) return resolve();
			mmWait.get(e.data.id)?.(e.data); mmWait.delete(e.data.id);
		});
		document.body.appendChild(mmFrame);
	});
	return mmReady;
}
async function renderMermaid(root) {
	const blocks = [...(root || document).querySelectorAll('.mermaid-block')];
	if (!blocks.length) return;
	await mermaidFrame();
	const theme = effectiveDark() ? 'dark' : 'default';
	for (const b of blocks) {
		if (b.dataset.drawn === theme) continue;
		const id = 'm' + (++mmSeq);
		const r = await new Promise((resolve) => { mmWait.set(id, resolve); mmFrame.contentWindow.postMessage({ id, code: b.dataset.code, theme }, '*'); setTimeout(() => resolve({ error: 'The diagram took too long to draw' }), 15000); });
		b.querySelector('.mermaid-img, .mermaid-err')?.remove();
		if (r.svg) {
			const old = b.querySelector('img.mermaid-img'); if (old) URL.revokeObjectURL(old.src);
			const img = document.createElement('img'); img.className = 'mermaid-img'; img.alt = 'Diagram'; img.src = URL.createObjectURL(new Blob([r.svg], { type: 'image/svg+xml' }));
			b.prepend(img); b.classList.add('drawn'); b.dataset.drawn = theme;
		} else {
			const p = document.createElement('p'); p.className = 'err mermaid-err'; p.textContent = 'This diagram could not be drawn: ' + (r.error || 'unknown error');
			b.prepend(p); b.classList.remove('drawn'); b.dataset.drawn = '';
		}
	}
}

// PDFs: an inline viewer on desktop (the browser's own, in a same-origin frame); phones keep the "Open PDF" card.
function inlinePdfs(root) {
	if (matchMedia('(max-width: 900px), (pointer: coarse)').matches) return;
	for (const d of (root || document).querySelectorAll('.pdf-embed:not(.inline)')) {
		const f = document.createElement('iframe');
		f.className = 'pdf-frame'; f.src = d.dataset.src; f.title = d.querySelector('b')?.textContent || 'PDF'; f.loading = 'lazy';
		if (d.dataset.height) f.style.height = d.dataset.height + 'px';
		d.classList.add('inline'); d.prepend(f);
	}
}
function fillQueries(root) {
	for (const box of $$('.query-block', root)) {
		const q = box.dataset.query || '';
		api('/api/v1/search?limit=50&q=' + encodeURIComponent(q)).then((r) => {
			box.innerHTML = `<p class="qb-head">${icon('search')} <a href="/search?q=${encodeURIComponent(q)}">${esc(q)}</a> <small>${r.total} result${r.total === 1 ? '' : 's'}</small></p>${r.error ? `<p class="err">${esc(r.error)}</p>` : ''}<ul class="results">${r.results.map((e) => resultRow(e)).join('')}</ul>`;
		}).catch((e) => { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; });
	}
}
// Temml's stylesheet and font, loaded only for notes that have maths.
function mathCss() {
	if ($('link[data-temml]')) return;
	const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/static/vendor/temml@0.14.0/Temml-Local.css'; l.dataset.temml = '1';
	document.head.appendChild(l);
}

async function viewSearch() {
	const q = new URLSearchParams(location.search).get('q') || '';
	document.title = (q ? q + ' · ' : '') + 'Search · dnaie_md';
	const sort = new URLSearchParams(location.search).get('sort') || '';
	main.innerHTML = `<h1 class="page-title">Search</h1><form class="search-box" role="search"><input type="search" name="q" value="${esc(q)}" placeholder="Words, &quot;a phrase&quot;, tag:#x, path:, line:( ), [prop:value], /regex/…" aria-label="Search the vault" autocomplete="off" enterkeyhint="search"><button class="btn primary">Search</button></form>
		<div class="search-opts"><label for="srSort">Sort</label><select id="srSort" name="sort">${[['', 'Best match'], ['modified', 'Changed, newest first'], ['modified-old', 'Changed, oldest first'], ['name', 'Name, A to Z'], ['name-desc', 'Name, Z to A']].map(([v, l]) => `<option value="${v}"${v === sort ? ' selected' : ''}>${l}</option>`).join('')}</select>
		<details class="search-help"><summary>Search syntax</summary><p class="help"><code>"exact phrase"</code> <code>-word</code> <code>a OR b</code> <code>( )</code> <code>file:</code> <code>path:</code> <code>content:</code> <code>tag:#x</code> <code>line:(a b)</code> <code>block:( )</code> <code>section:( )</code> <code>task:</code> <code>task-todo:</code> <code>task-done:</code> <code>match-case:</code> <code>[property]</code> <code>[property:value]</code> <code>[n:&lt;5]</code> <code>/regex/</code>. Put a <code>\`\`\`query</code> block in a note to keep a live search there.</p></details></div><div id="sr"></div>`;
	const form = $('form', main);
	const go2 = () => navigate('/search?q=' + encodeURIComponent(form.q.value.trim()) + ($('#srSort').value ? '&sort=' + $('#srSort').value : ''), { replace: true });
	form.addEventListener('submit', (e) => { e.preventDefault(); go2(); });
	$('#srSort').addEventListener('change', go2);
	if (!q) { form.q.focus(); $('#sr').innerHTML = '<p class="muted">Search every note, doc and file name. Locked items are found by name only.</p>'; return; }
	if (me.uid) { $('.search-opts', main).insertAdjacentHTML('beforeend', `<button class="btn small" id="srStar">${icon('star')} Bookmark this search</button>`); $('#srStar').addEventListener('click', () => bmToggle({ type: 'search', q }).catch((err) => toast(err.message))); }
	let offset = 0;
	const sr = $('#sr');
	const more = async () => {
		const r = await api(`/api/v1/search?limit=30&offset=${offset}&q=${encodeURIComponent(q)}${sort ? '&sort=' + sort : ''}`);
		if (offset === 0) sr.innerHTML = `<p class="muted">${r.total} result${r.total === 1 ? '' : 's'}${r.error ? ' · ' + esc(r.error) : ''}</p><ul class="results" id="srl"></ul>`;
		$('#srl').insertAdjacentHTML('beforeend', r.results.map((e) => resultRow(e)).join(''));
		offset += r.results.length;
		$('#srMore')?.remove();
		if (offset < r.total) { sr.insertAdjacentHTML('beforeend', '<p><button class="btn" id="srMore">More results</button></p>'); $('#srMore').addEventListener('click', more); }
	};
	await more();
}

async function viewTags() {
	document.title = 'Tags · dnaie_md';
	const { tags } = await api('/api/v1/tags');
	main.innerHTML = `<h1 class="page-title">Tags</h1><div class="tag-cloud">${tags.map((t) => `<a class="chip" href="/tags/${enc(t.tag)}">#${esc(t.tag)} · ${t.count}</a>`).join('') || '<p class="muted">No tags yet. Add <code>#tag</code> in a note or <code>tags: [a, b]</code> in its front-matter.</p>'}</div>`;
}
async function viewTag(tag) {
	document.title = '#' + tag + ' · dnaie_md';
	const { items } = await api('/api/v1/tag?name=' + encodeURIComponent(tag));
	main.innerHTML = `<nav class="crumbs"><a href="/tags">Tags</a></nav><h1 class="page-title">#${esc(tag)}</h1><ul class="results">${items.map((e) => resultRow(e)).join('') || '<li class="empty">No notes with this tag.</li>'}</ul>`;
}
async function viewRecent() {
	document.title = 'Recent · dnaie_md';
	const { items } = await api('/api/v1/recent?limit=100');
	main.innerHTML = `<h1 class="page-title">Recently changed</h1><ul class="results">${items.map((e) => resultRow(e)).join('')}</ul>`;
}

// ---- Graph (small force layout on canvas) ----
const PALETTE = ['#18A898', '#3860D8', '#9818A8', '#c0761a', '#1f8a4c', '#d0457a', '#7a5cff', '#566C65', '#b3261e', '#2a8fbf'];
let graphs = [];
function stopGraphs() { graphs.forEach((g) => g.stop()); graphs = []; }
function forceGraph(canvas, data, { center = '', mini = false, onGroups } = {}) {
	const ctx = canvas.getContext('2d');
	const groups = [...new Set(data.nodes.map((n) => n.group))];
	onGroups?.(groups.map((g, i) => [g, PALETTE[i % PALETTE.length]]));
	const nodes = data.nodes.map((n, i) => ({ ...n, x: Math.cos(i * 2.4) * (40 + i * 2), y: Math.sin(i * 2.4) * (40 + i * 2), vx: 0, vy: 0, deg: 0, color: n.color || PALETTE[groups.indexOf(n.group) % PALETTE.length] }));
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const links = data.links.map((l) => ({ s: byId.get(l.s), t: byId.get(l.t) })).filter((l) => l.s && l.t);
	links.forEach((l) => { l.s.deg++; l.t.deg++; });
	const c = byId.get(center); if (c) { c.x = 0; c.y = 0; }
	let alpha = 1, raf = 0, scale = mini ? 1 : 0.9, ox = 0, oy = 0, hover = null, drag = null, pan = null, stopped = false;
	let W = 0, H = 0, dpr = 1, touched = !!center;
	const css = () => getComputedStyle(document.documentElement);
	let colText, colLine, colDim;
	const readColors = () => { const s = css(); colText = s.getPropertyValue('--text').trim(); colLine = s.getPropertyValue('--line-2').trim(); colDim = s.getPropertyValue('--dim').trim(); };
	readColors();
	const resize = () => { const r = canvas.getBoundingClientRect(); dpr = window.devicePixelRatio || 1; W = r.width; H = r.height; canvas.width = W * dpr; canvas.height = H * dpr; draw(); };
	const tick = () => {
		const n = nodes.length;
		const k = mini ? 50 : 34;
		for (let i = 0; i < n; i++) {
			const a = nodes[i];
			for (let j = i + 1; j < n; j++) {
				const b = nodes[j];
				let dx = a.x - b.x, dy = a.y - b.y; let d2 = dx * dx + dy * dy || 0.01;
				if (d2 > 90000) continue;
				const f = (k * k) / d2 * alpha;
				dx *= f; dy *= f; a.vx += dx; a.vy += dy; b.vx -= dx; b.vy -= dy;
			}
		}
		for (const l of links) {
			const dx = l.t.x - l.s.x, dy = l.t.y - l.s.y; const d = Math.sqrt(dx * dx + dy * dy) || 1;
			const f = (d - k * 1.6) / d * 0.06 * alpha;
			l.s.vx += dx * f; l.s.vy += dy * f; l.t.vx -= dx * f; l.t.vy -= dy * f;
		}
		for (const a of nodes) {
			if (a === drag?.node) continue;
			a.vx -= a.x * 0.004 * alpha; a.vy -= a.y * 0.004 * alpha;
			a.vx = Math.max(-30, Math.min(30, a.vx)); a.vy = Math.max(-30, Math.min(30, a.vy));
			a.x += a.vx; a.y += a.vy; a.vx *= 0.55; a.vy *= 0.55;
		}
		if (c) { c.x = 0; c.y = 0; }
		alpha *= 0.985;
	};
	const toScreen = (n) => [W / 2 + (n.x + ox) * scale, H / 2 + (n.y + oy) * scale];
	function draw() {
		// The mini graph always fits its nodes (centre stays in the middle), with room for labels.
		if (mini && nodes.length > 1 && W && H) {
			let mx = 1, my = 1;
			for (const n of nodes) { mx = Math.max(mx, Math.abs(n.x + ox)); my = Math.max(my, Math.abs(n.y + oy)); }
			scale = Math.max(0.2, Math.min(1.2, (W / 2 - 60) / mx, (H / 2 - 30) / my));
		}
		// The whole map fits the window until the person moves or zooms it.
		if (!mini && !touched && nodes.length > 1 && W && H) {
			let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
			for (const n of nodes) { x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x); y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y); }
			scale = Math.max(0.15, Math.min(1.4, (W - 90) / (x1 - x0 || 1), (H - 70) / (y1 - y0 || 1))); ox = -(x0 + x1) / 2; oy = -(y0 + y1) / 2;
		}
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, W, H);
		ctx.lineWidth = 1; ctx.strokeStyle = colLine; ctx.globalAlpha = 0.7;
		ctx.beginPath();
		for (const l of links) { const [x1, y1] = toScreen(l.s), [x2, y2] = toScreen(l.t); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); }
		ctx.stroke(); ctx.globalAlpha = 1;
		for (const n of nodes) {
			const [x, y] = toScreen(n);
			if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
			const r = (n.id === center ? 7 : n.big ? 11 : n.size ? 4 + Math.min(9, Math.sqrt(n.size) * .7) : 3 + Math.min(6, Math.sqrt(n.deg) * 1.4)) * Math.max(0.7, Math.min(1.6, scale));
			ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = n.color; ctx.fill();
			if (n === hover || n.id === center) { ctx.lineWidth = 2; ctx.strokeStyle = colText; ctx.stroke(); }
			const label = mini || n.big || (n.size && scale > .55) || n === hover || n.id === center || scale > 1.6 || (n.deg > 6 && scale > 0.6) || (n.deg > 14 && scale > 0.25);
			if (label) {
				ctx.font = `${n === hover ? 600 : 400} ${mini ? 11 : 12}px Recursive, system-ui, sans-serif`;
				ctx.fillStyle = n === hover || n.id === center ? colText : colDim;
				ctx.textAlign = 'center';
				const t = n.title.length > 28 ? n.title.slice(0, 27) + '…' : n.title;
				ctx.fillText(t, x, y + r + 12);
			}
		}
		if (!nodes.length) { ctx.fillStyle = colDim; ctx.font = '13px system-ui'; ctx.textAlign = 'center'; ctx.fillText('No links yet', W / 2, H / 2); }
	}
	const loop = () => { if (stopped) return; if (alpha > 0.02 || drag) tick(); draw(); raf = requestAnimationFrame(loop); };
	const pick = (ev) => {
		const r = canvas.getBoundingClientRect(); const mx = ev.clientX - r.left, my = ev.clientY - r.top;
		let best = null, bd = 18 * 18;
		for (const n of nodes) { const [x, y] = toScreen(n); const d = (x - mx) ** 2 + (y - my) ** 2; if (d < bd) { bd = d; best = n; } }
		return best;
	};
	let moved = 0;
	canvas.addEventListener('pointerdown', (ev) => {
		canvas.setPointerCapture(ev.pointerId); moved = 0; touched = true;
		const n = pick(ev);
		if (n) drag = { node: n }; else pan = { x: ev.clientX, y: ev.clientY, ox, oy };
	});
	canvas.addEventListener('pointermove', (ev) => {
		if (drag) { const r = canvas.getBoundingClientRect(); drag.node.x = (ev.clientX - r.left - W / 2) / scale - ox; drag.node.y = (ev.clientY - r.top - H / 2) / scale - oy; alpha = Math.max(alpha, 0.3); moved++; }
		else if (pan) { ox = pan.ox + (ev.clientX - pan.x) / scale; oy = pan.oy + (ev.clientY - pan.y) / scale; moved++; }
		else { const h = pick(ev); if (h !== hover) { hover = h; canvas.style.cursor = h ? 'pointer' : 'grab'; canvas.title = h ? h.title : ''; } }
	});
	canvas.addEventListener('pointerup', (ev) => {
		const n = drag?.node; drag = null; pan = null;
		if (n && moved < 4) navigate(n.url || noteUrl(n.id));
	});
	if (!mini) canvas.addEventListener('wheel', (ev) => { ev.preventDefault(); touched = true; scale = Math.max(0.15, Math.min(5, scale * (ev.deltaY < 0 ? 1.12 : 0.89))); }, { passive: false });
	const ro = new ResizeObserver(resize); ro.observe(canvas);
	const onTheme = () => readColors();
	window.addEventListener('themechange', onTheme);
	const mq = matchMedia('(prefers-color-scheme: dark)'); mq.addEventListener('change', onTheme);
	resize(); loop();
	for (let i = 0; i < (mini ? 120 : 60); i++) tick();
	const g = { stop() { stopped = true; cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('themechange', onTheme); mq.removeEventListener('change', onTheme); }, zoom(f) { touched = true; scale = Math.max(0.15, Math.min(5, scale * f)); } };
	graphs.push(g);
	return g;
}
// Graph filters (2026.12.20): search, orphans, colour groups (tag:#x, path:x or words), local graph with depth.
// Settings are per person (prefs.graph); the server sends only notes the viewer can see, tags only of readable ones.
function graphMatch(n, q) {
	q = String(q || '').trim(); if (!q) return true;
	const neg = q.startsWith('-'); if (neg) q = q.slice(1);
	const t = /^tag:#?(.+)$/i.exec(q), pa = /^(?:path|file):(.+)$/i.exec(q);
	const low = (x) => String(x).toLowerCase();
	const hit = t ? (n.tags || []).some((x) => low(x) === low(t[1]) || low(x).startsWith(low(t[1]) + '/')) : pa ? low(n.id).includes(low(pa[1])) : low(n.title + ' ' + n.id).includes(low(q));
	return neg ? !hit : hit;
}
async function viewGraph() {
	document.title = 'Graph · dnaie_md';
	const params = new URLSearchParams(location.search);
	const center = params.get('path') || '';
	let gp = { search: '', orphans: false, groups: [], depth: 1 };
	try { const pr = await api('/api/v1/prefs'); gp = { ...gp, ...(pr.prefs.graph || {}) }; } catch { gp = { ...gp, ...store.get('graph', {}) }; }
	const depth = Number(params.get('depth')) || gp.depth || 1;
	main.innerHTML = `<h1 class="page-title">${center ? 'Local graph' : 'Link graph'}</h1>
		${center ? `<p class="muted">Around <a href="${noteUrl(center)}">${esc(center)}</a> · depth <select id="gDepth" aria-label="Depth">${[1, 2, 3].map((d) => `<option${d === depth ? ' selected' : ''}>${d}</option>`).join('')}</select> · <a href="/graph">Whole graph</a></p>` : ''}
		<div class="graph-bar"><button class="btn small" id="gFilt" aria-expanded="false" aria-controls="gDrawer">${icon('filter')} Filters and groups</button><div class="graph-legend" id="legend"></div></div>
		<div class="graph-wrap"><div class="graph-page"><canvas id="bigGraph" aria-label="Graph of linked notes. Tap a dot to open the note."></canvas></div>
		<aside class="graph-drawer" id="gDrawer" hidden aria-label="Graph filters">
			<div class="gd-head"><strong>Filters</strong><button class="icon-btn" id="gClose" aria-label="Close filters">${icon('close')}</button></div>
			<label class="gd-row">Show notes matching<input type="search" id="gSearch" value="${esc(gp.search)}" placeholder="words, tag:#x, path:Folder, -word" autocomplete="off"></label>
			<label class="gd-check"><input type="checkbox" id="gOrph"${gp.orphans ? ' checked' : ''}${center ? ' disabled' : ''}> Notes without links (orphans)</label>
			${center ? '' : `<label class="gd-check" id="gChatsRow" hidden><input type="checkbox" id="gChats"${gp.chats ? ' checked' : ''}> Imported chats, one dot per topic</label>`}
			<strong class="gd-sub">Groups</strong><p class="help">The first matching group colours a note.</p>
			<ul class="gd-groups" id="gGroups"></ul>
			<p class="row"><button class="btn small" id="gAdd">${icon('plus')} Add a group</button> <button class="btn small" id="gReset">Reset</button></p>
		</aside></div>
		<p class="row"><button class="btn small" id="zin">Zoom in</button> <button class="btn small" id="zout">Zoom out</button> <span class="muted">Drag to move, scroll or use the buttons to zoom, tap a dot to open it.</span></p>`;
	let data = null, g = null, saveT = 0;
	const load = async () => { data = await api('/api/v1/graph?' + (center ? `path=${encodeURIComponent(center)}&depth=${Number($('#gDepth')?.value || depth)}` : (gp.orphans ? 'orphans=1&' : '') + (gp.chats ? 'chats=1' : ''))); if ($('#gChatsRow')) $('#gChatsRow').hidden = !data.hidden; };
	const draw = () => {
		g?.stop(); graphs = graphs.filter((x) => x !== g);
		const keep = new Set(data.nodes.filter((n) => n.id === center || graphMatch(n, gp.search)).map((n) => n.id));
		const linked = new Set(); for (const l of data.links) if (keep.has(l.s) && keep.has(l.t)) { linked.add(l.s); linked.add(l.t); }
		const nodes = data.nodes.filter((n) => keep.has(n.id) && (gp.orphans || center || n.url || linked.has(n.id))).map((n) => { const grp = gp.groups.find((x) => x.q && graphMatch(n, x.q)); return grp ? { ...n, color: grp.color } : n; });
		const ids = new Set(nodes.map((n) => n.id));
		const sub = { nodes, links: data.links.filter((l) => ids.has(l.s) && ids.has(l.t)) };
		g = forceGraph($('#bigGraph'), sub, { center, onGroups: (gs) => {
			const legend = gp.groups.length ? gp.groups.map((x) => [x.q, x.color]) : gs.slice(0, 12).map(([n, col]) => [n, col]);
			$('#legend').innerHTML = legend.map(([n, col]) => `<span><i data-c="${esc(col)}"></i>${esc(n)}</span>`).join('') + `<span>${sub.nodes.length} notes · ${sub.links.length} links</span>`;
			$$('#legend i').forEach((i) => { i.style.background = i.dataset.c; });
		} });
	};
	const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { store.set('graph', gp); api('/api/v1/prefs', { method: 'PUT', body: { graph: gp } }).catch(() => {}); }, 500); };
	const groupsUi = () => {
		$('#gGroups').innerHTML = gp.groups.map((x, i) => `<li><input type="color" value="${esc(x.color)}" data-gi="${i}" aria-label="Colour of group ${i + 1}"><input type="text" value="${esc(x.q)}" data-gq="${i}" placeholder="tag:#project" aria-label="Group ${i + 1} query"><button class="icon-btn" data-gx="${i}" aria-label="Remove group ${i + 1}">${icon('close')}</button></li>`).join('') || '<li class="muted">No groups: notes are coloured by top folder.</li>';
	};
	groupsUi();
	await load(); draw();
	const drawerEl = $('#gDrawer');
	const openDrawer = (on) => { drawerEl.hidden = !on; $('#gFilt').setAttribute('aria-expanded', String(on)); };
	$('#gFilt').addEventListener('click', () => openDrawer(drawerEl.hidden));
	$('#gClose').addEventListener('click', () => openDrawer(false));
	$('#gSearch').addEventListener('input', () => { gp.search = $('#gSearch').value; draw(); save(); });
	$('#gOrph').addEventListener('change', async () => { gp.orphans = $('#gOrph').checked; await load(); draw(); save(); });
	$('#gChats')?.addEventListener('change', async () => { gp.chats = $('#gChats').checked; await load(); draw(); save(); });
	$('#gDepth')?.addEventListener('change', async () => { gp.depth = Number($('#gDepth').value); history.replaceState({}, '', `/graph?path=${encodeURIComponent(center)}&depth=${gp.depth}`); await load(); draw(); save(); });
	$('#gAdd').addEventListener('click', () => { gp.groups.push({ q: '', color: PALETTE[gp.groups.length % PALETTE.length] }); groupsUi(); $(`[data-gq="${gp.groups.length - 1}"]`)?.focus(); });
	$('#gReset').addEventListener('click', async () => { gp = { search: '', orphans: false, groups: [], depth: 1 }; $('#gSearch').value = ''; $('#gOrph').checked = false; if ($('#gChats')) $('#gChats').checked = false; groupsUi(); await load(); draw(); save(); });
	$('#gGroups').addEventListener('input', (e) => {
		const t = e.target;
		if (t.dataset.gq !== undefined) gp.groups[+t.dataset.gq].q = t.value;
		else if (t.dataset.gi !== undefined) gp.groups[+t.dataset.gi].color = t.value;
		else return;
		draw(); save();
	});
	$('#gGroups').addEventListener('click', (e) => { const b = e.target.closest('[data-gx]'); if (!b) return; gp.groups.splice(+b.dataset.gx, 1); groupsUi(); draw(); save(); });
	$('#zin').addEventListener('click', () => g.zoom(1.3)); $('#zout').addEventListener('click', () => g.zoom(0.77));
}

// ---- Calendar (2026.12.20): daily notes, weekly/monthly notes and tasks due, one month at a time ----
async function viewCalendar() {
	document.title = 'Calendar · dnaie_md';
	const params = new URLSearchParams(location.search);
	const today = localIso();
	const month = /^\d{4}-\d{2}$/.test(params.get('m') || '') ? params.get('m') : today.slice(0, 7);
	const r = await api(`/api/v1/calendar?month=${month}&today=${today}`);
	const [y, mo] = r.month.split('-').map(Number);
	const shift = (n) => { const d = new Date(y, mo - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
	const first = new Date(y, mo - 1, 1), days = new Date(y, mo, 0).getDate();
	const lead = (first.getDay() + 6) % 7; // weeks start on Monday
	const iso = (d) => `${r.month}-${String(d).padStart(2, '0')}`;
	const weekKeys = Object.keys(r.weeks);
	let cells = '';
	const rows = Math.ceil((lead + days) / 7);
	for (let w = 0; w < rows; w++) {
		const wk = weekKeys[w];
		cells += `<div class="cal-week">${wk && r.weeks[wk] ? `<a href="${noteUrl(r.weeks[wk])}" title="Weekly note">${esc(wk.slice(5))}</a>` : `<span>${esc(wk ? wk.slice(5) : '')}</span>`}</div>`;
		for (let c = 0; c < 7; c++) {
			const d = w * 7 + c - lead + 1;
			if (d < 1 || d > days) { cells += '<div class="cal-day out"></div>'; continue; }
			const k = iso(d), info = r.days[k] || {};
			const label = `${d}${info.note ? ', daily note' : ''}${info.tasks ? `, ${info.tasks} task${info.tasks === 1 ? '' : 's'} due` : ''}`;
			cells += `<a class="cal-day${k === r.today ? ' today' : ''}${info.note ? ' has-note' : ''}" href="/daily/${k}" aria-label="${esc(label)}"${k === r.today ? ' aria-current="date"' : ''}><span class="cal-n">${d}</span>${info.note ? '<i class="cal-dot" aria-hidden="true"></i>' : ''}${info.tasks ? `<span class="cal-tasks" aria-hidden="true">${info.tasks}</span>` : ''}</a>`;
		}
	}
	const title = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
	main.innerHTML = `<h1 class="page-title">Calendar</h1>
		<div class="cal-bar"><a class="btn small" href="/calendar?m=${shift(-1)}" aria-label="Previous month">&larr;</a><h2 class="cal-title">${esc(title)}</h2><a class="btn small" href="/calendar?m=${shift(1)}" aria-label="Next month">&rarr;</a>
		<a class="btn small" href="/calendar">This month</a>${r.monthNote ? `<a class="btn small" href="${noteUrl(r.monthNote)}">Month note</a>` : ''}<a class="btn small" href="/today">Today's note</a></div>
		<div class="cal-grid" role="grid" aria-label="${esc(title)}"><div class="cal-h">Wk</div>${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="cal-h">${d}</div>`).join('')}${cells}</div>
		<p class="muted small">A dot = a daily note; a number = open tasks due (📅). Tap a day to open or start its note.</p>`;
}

// ---- Tasks page (2026.12.20) ----
async function viewTasks() {
	document.title = 'Tasks · dnaie_md';
	const params = new URLSearchParams(location.search);
	const status = ['open', 'done', 'all'].includes(params.get('status')) ? params.get('status') : 'open';
	const qq = params.get('q') || '';
	const r = await api(`/api/v1/tasks?status=${status}&today=${localIso()}${qq ? '&q=' + encodeURIComponent(qq) : ''}`);
	const tab = (s, l) => `<a class="btn small${s === status ? ' primary' : ''}" href="/tasks?status=${s}${qq ? '&q=' + encodeURIComponent(qq) : ''}"${s === status ? ' aria-current="page"' : ''}>${l}</a>`;
	const chip = (t) => [t.due ? `<span class="chip${!t.done && t.due < r.today ? ' bad' : ''}" title="Due">📅 ${esc(t.due)}${!t.done && t.due < r.today ? ' · overdue' : ''}</span>` : '', t.scheduled ? `<span class="chip" title="Scheduled">⏳ ${esc(t.scheduled)}</span>` : '', t.completed ? `<span class="chip ok" title="Done">✅ ${esc(t.completed)}</span>` : '', t.priority ? `<span class="chip">${esc(t.priority)}</span>` : ''].join('');
	main.innerHTML = `<h1 class="page-title">Tasks</h1>
		<div class="task-bar"><nav class="row" aria-label="Show">${tab('open', 'Open')}${tab('done', 'Done')}${tab('all', 'All')}</nav>
		<form class="search-box small" role="search" id="tkForm"><input type="search" name="q" value="${esc(qq)}" placeholder="Filter tasks" aria-label="Filter tasks"></form></div>
		<p class="muted">${r.total} task${r.total === 1 ? '' : 's'} in ${r.groups.length} note${r.groups.length === 1 ? '' : 's'}. Add a due date with 📅 YYYY-MM-DD.</p>
		<div id="tkList">${r.groups.map((g, gi) => `<section class="task-group"><h2><a href="${noteUrl(g.path)}">${esc(g.title)}</a> <small class="muted">${esc(g.path)}</small></h2><ul class="task-list">${g.items.map((t) => `<li class="task-item" data-status="${esc(t.status)}"><label><input type="checkbox" class="task" data-g="${gi}" data-index="${t.index}" data-line="${t.line}"${t.done ? ' checked' : ''}${g.writable ? '' : ' disabled'} aria-label="${esc(t.text)}"> <span class="tk-text">${esc(t.text) || '<em class="muted">(empty)</em>'}</span></label> ${chip(t)}</li>`).join('')}</ul></section>`).join('') || `<p class="empty muted">${status === 'done' ? 'No finished tasks yet.' : 'No open tasks. Nice.'}</p>`}</div>`;
	$('#tkForm').addEventListener('submit', (e) => { e.preventDefault(); const v = e.target.q.value.trim(); navigate(`/tasks?status=${status}${v ? '&q=' + encodeURIComponent(v) : ''}`, { replace: true }); });
	$('#tkList').addEventListener('change', async (e) => {
		const box = e.target.closest('input.task[data-g]'); if (!box) return;
		const g = r.groups[+box.dataset.g]; box.disabled = true;
		try {
			const x = await api('/api/v1/note/task', { method: 'POST', body: { path: g.path, index: Number(box.dataset.index), line: Number(box.dataset.line), baseHash: g.hash, done: box.checked } });
			g.hash = x.hash; box.closest('li')?.setAttribute('data-status', x.status);
		} catch (err) { box.checked = !box.checked; toast(err.status === 409 ? 'This note changed elsewhere; reload to see it' : err.message); }
		box.disabled = false;
	});
}

// ---- Bookmarks (2026.12.20): per person, in the side panel ----
let bmCache = null;
async function bookmarks(force = false) { if (!bmCache || force) bmCache = await api('/api/v1/bookmarks'); return bmCache; }
const bmRaw = (b) => (b.type === 'search' ? { type: 'search', q: b.q, title: b.title === b.q ? '' : b.title, group: b.group } : { type: b.type, path: b.path, sub: b.sub || '', group: b.group, title: b.type === 'heading' ? b.title : '' });
async function bmSave(items, extra = {}) { bmCache = await api('/api/v1/bookmarks', { method: 'POST', body: { items, ...extra } }); if (sideTab === 'bookmarks') renderSide(); return bmCache; }
async function bmToggle(entry) {
	const cur = (await bookmarks()).items;
	const same = (b) => b.type === entry.type && (entry.type === 'search' ? b.q === entry.q : b.path === entry.path && (b.sub || '') === (entry.sub || ''));
	const on = cur.some(same);
	await bmSave((on ? cur.filter((b) => !same(b)) : cur).filter((b) => !b.missing).map(bmRaw), on ? {} : { add: entry });
	toast(on ? 'Bookmark removed' : 'Bookmarked'); return !on;
}
const bmHref = (b) => (b.type === 'search' ? '/search?q=' + encodeURIComponent(b.q) : b.type === 'folder' ? folderUrl(b.path) : noteUrl(b.path) + (b.sub ? '#' + encodeURIComponent(b.sub) : ''));
async function bookmarksHtml() {
	const r = await bookmarks(true);
	const groups = new Map();
	for (const b of r.items) { const k = b.group || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(b); }
	const row = (b) => `<li class="bm-row">${b.missing ? `<span class="muted">${esc(b.title)}</span>` : `<a href="${bmHref(b)}">${icon(b.type === 'search' ? 'search' : b.type === 'folder' ? 'folder' : 'note', 'ico')}${esc(b.title)}</a>`}<button class="icon-btn" data-bmx="${b.i}" aria-label="Remove bookmark ${esc(b.title)}">${icon('close')}</button></li>`;
	return (r.items.length ? [...groups].map(([gname, list]) => (gname ? `<li class="bm-group">${esc(gname)}</li>` : '') + list.map(row).join('')).join('') : '<li class="muted pad">No bookmarks yet. Use the star on a note, a heading or a search.</li>')
		+ (r.canImport ? '<li class="pad"><button class="btn small" id="bmImport">Import from Obsidian</button></li>' : '');
}
// ---- Editor ----
const dirOf = (x) => (x.includes('/') ? x.split('/').slice(0, -1).join('/') : '');
const titleOf = (x) => x.split('/').pop().replace(/\.md$/i, '');
const safeName = (t) => String(t || '').replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120);
async function viewEdit(p) {
	const params = new URLSearchParams(location.search);
	let n = null, content = '', path = p;
	if (p) {
		n = await api('/api/v1/note?render=0&path=' + encodeURIComponent(p));
		if (!n.editable) { main.innerHTML = `${crumbs(p)}<h1 class="page-title">Read-only</h1><p class="muted">${n.readOnly ? 'This is a copy from elsewhere; edit it at its source and it updates here.' : 'You cannot edit this note.'}</p><p><a class="btn" href="${noteUrl(p)}">Back to the note</a></p>`; return; }
		content = n.markdown;
		current.path = p;
	} else {
		const title = (params.get('title') || '').trim();
		const dir = params.get('dir') || 'Notes';
		path = `${dir}/${(title || 'Untitled').replace(/[\\/:*?"<>|#^[\]]+/g, ' ').trim() || 'Untitled'}.md`;
		content = '';
	}
	const restore = sessionStorage.getItem('restore:' + p);
	if (restore !== null) { content = restore; sessionStorage.removeItem('restore:' + p); }
	let draftKey = 'draft:' + (p || 'new');
	const draft = store.get(draftKey);
	document.title = (p ? 'Edit ' + (n?.title || p) : 'New note') + ' · dnaie_md';
	main.innerHTML = `<div class="editor">
		${p ? crumbs(p) : ''}
		<div class="ed-head">
			<input id="edTitle" class="ed-title" value="${esc(p || (params.get('title') || '').trim() ? titleOf(path) : '')}" placeholder="Untitled" aria-label="Title (the file name)" autocomplete="off" spellcheck="true" maxlength="120">
			<div class="ed-where">
				<span class="ed-loc" id="edLoc"><span class="muted">${icon('folder')}</span>
				${p ? `<span class="ed-folder" id="edFolderName">${esc(dirOf(path) || 'Top level')}</span><button class="btn small" id="edMove" title="Move to another folder or rename">Move</button>`
					: `<input id="edFolder" class="ed-folder-in" value="${esc(dirOf(path))}" list="edFolders" placeholder="Top level" aria-label="Folder" autocapitalize="off" spellcheck="false"><datalist id="edFolders"></datalist>`}</span>
				<input type="hidden" id="edPath" value="${esc(path)}">
				<span class="save-state" id="edState" role="status" aria-live="polite">${p ? `${icon('check')} Saved` : 'New note: it saves itself as you type'}</span>
				<span class="ed-actions">
					<button class="btn small only-narrow" id="edPrev" aria-pressed="false">Preview</button>
					${p ? `<button class="btn small danger" id="edDel" title="Move to the Trash">${icon('trash')}<span class="only-wide"> Delete</span></button>` : ''}
					<a class="btn small" href="${p ? noteUrl(p) : '/'}" id="edCancel" title="Close the editor">Close</a>
					<button class="btn small primary" id="edSave" title="Save and show the note (Ctrl S)">Done</button>
				</span>
			</div>
		</div>
		<div class="ed-bar" role="toolbar" aria-label="Formatting">
			<button class="fmt" data-f="b" title="Bold (Ctrl B)" aria-label="Bold"><b>B</b></button>
			<button class="fmt" data-f="i" title="Italic (Ctrl I)" aria-label="Italic"><i>I</i></button>
			<button class="fmt" data-f="h" title="Heading (press again for a smaller one)" aria-label="Heading">H</button>
			<button class="fmt" data-f="ul" title="Bullet list" aria-label="Bullet list">${icon('list')}</button>
			<button class="fmt" data-f="t" title="Checklist" aria-label="Checklist">${icon('checklist')}</button>
			<button class="fmt" data-f="link" title="Link (Ctrl K in the text)" aria-label="Add a link">${icon('link')}</button>
			<button class="fmt" data-f="img" title="Add a picture or file (or paste / drop one)" aria-label="Add a picture or file">${icon('image')}</button><input type="file" id="edFile" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml,image/x-icon,.svg,.ico,audio/*,video/mp4,video/webm,video/quicktime,application/pdf" hidden>
			<button class="fmt" data-f="undo" title="Undo (Ctrl Z)" aria-label="Undo">${icon('undo')}</button>
			<button class="fmt" data-f="redo" title="Redo (Ctrl Y)" aria-label="Redo">${icon('redo')}</button>
			<button class="fmt fmt-more" id="edMoreBtn" title="More formatting" aria-label="More formatting" aria-expanded="false" aria-controls="edMore">${icon('dots')}</button>
			<span class="ed-more" id="edMore" hidden>
				<button class="fmt" data-f="w" title="Link to another note" aria-label="Link to a note">[[ ]]</button>
				<button class="fmt" data-f="ol" title="Numbered list" aria-label="Numbered list">1.</button>
				<button class="fmt" data-f="q" title="Callout box" aria-label="Callout">!</button>
				<button class="fmt" data-f="c" title="Code" aria-label="Code">&lt;/&gt;</button>
				<button class="fmt" data-f="in" title="Indent" aria-label="Indent">&rarr;</button>
				<button class="fmt" data-f="out" title="Outdent" aria-label="Outdent">&larr;</button>
				<button class="fmt" data-f="tag" title="Tag" aria-label="Tag">#</button>
				<button class="fmt" data-f="date" title="Today's date" aria-label="Insert today's date">D</button>
				<button class="fmt" data-f="tpl" title="Insert a template" aria-label="Insert a template">{ }</button>
				<button class="fmt" data-f="rec" title="Record audio" aria-label="Record audio" aria-pressed="false">${icon('mic')}</button>
			</span>
		</div>
		<div class="ed-status" id="edStatus" role="status"></div><div class="ed-count" id="edCount" aria-live="off"></div>
		<details class="props-ed" id="edProps"><summary>Properties <span class="muted" id="edPropsN"></span></summary><div id="edPropsBody"></div>
			<div class="pr-add"><input id="prNewKey" placeholder="New property" aria-label="New property name" list="prNames" autocapitalize="off" spellcheck="false"><select id="prNewType" aria-label="Type">${Object.entries(PROP_TYPES).map(([t, l]) => `<option value="${t}">${l}</option>`).join('')}</select><button class="btn small" id="prAdd" type="button">Add</button><datalist id="prNames"></datalist></div></details>
		<div class="ed-panes" id="edPanes"><textarea class="ed-text" id="edText" spellcheck="true" aria-label="Markdown">${esc(content)}</textarea><div class="ed-preview prose" id="edPreview" aria-label="Preview"></div></div>
	</div>`;
	const ta = $('#edText'), status = $('#edStatus');
	let dirty = false, saving = false;
	// ---- Autosave: a few seconds after typing stops, and when leaving. The text also stays on this device as a draft
	// until the server has it, so nothing typed is lost (offline, closed tab, error). ----
	let touched = false, pendingRestore = restore !== null;
	let lastSaved = p ? n.markdown : null, autoT = 0, retryT = 0, blocked = '', titleTyped = !!(params.get('title') || '').trim(), chain = Promise.resolve(true);
	const setState = (kind, html) => {
		const el = $('#edState'); if (!el) return;
		el.className = 'save-state ' + kind;
		el.innerHTML = kind === 'saved' ? `${icon('check')} Saved${html ? ' · ' + html : ''}` : kind === 'saving' ? 'Saving…' : kind === 'dirty' ? 'Editing…' : html;
	};
	if (draft && draft.content !== content && draft.at > (n?.mtime || 0)) {
		status.innerHTML = `Unsaved changes from ${fmtDate(draft.at)} were found. <button class="btn small" id="edRestore">Restore them</button> <button class="btn small" id="edDiscard">Discard</button>`;
		$('#edRestore').addEventListener('click', () => { ta.value = draft.content; ta.dispatchEvent(new Event('input')); dirty = true; status.textContent = 'Draft restored (not saved yet).'; preview(); });
		$('#edDiscard').addEventListener('click', () => { store.del(draftKey); status.textContent = ''; });
	}
	leaveGuard = async () => {
		clearTimeout(autoT);
		if (!dirty || (!p && (!ta.value.trim() || !touched))) return true;
		// An old version opened from History is only saved if the person says so (Done), not just by leaving.
		if (pendingRestore) return !!(await confirmDialog('Leave without restoring?', 'The old version has not been saved. Press Done to restore it.', [{ label: 'Keep editing', value: false }, { label: 'Leave', value: true, primary: true }]));
		if (await persist({})) return true;
		return !!(await confirmDialog('Leave without saving?', 'Your changes are kept as a draft on this device.', [{ label: 'Keep editing', value: false }, { label: 'Leave', value: true, primary: true }]));
	};
	window.onbeforeunload = () => (dirty ? true : undefined);
	let pt = 0, lastFm = null;
	const fmBlock = () => (/^\uFEFF?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(ta.value) || [''])[0];
	const preview = () => {
		clearTimeout(pt);
		pt = setTimeout(async () => {
			const box = $('#edPreview'); if (!box) return;
			const hidden = narrow() && !$('#edPanes').classList.contains('preview');
			// With the preview hidden (phones), ask only when the front-matter changed, to refresh the properties.
			if (hidden && fmBlock() === lastFm) return;
			try {
				const r = await api('/api/v1/preview', { method: 'POST', body: { path: $('#edPath').value, content: ta.value } });
				if (!hidden) { box.innerHTML = r.html; if (r.html.includes('<math')) mathCss(); renderMermaid(box); }
				if (r.props) showProps(r.props);
			} catch (e) { if (!hidden) box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
		}, 350);
	};
	// Typed properties above the text: each change is made on the server (only that property's bytes move) and put
	// back into the text, which saves as usual.
	const pbox = $('#edPropsBody');
	let propRows = [];
	const showProps = (pr) => {
		lastFm = fmBlock();
		if ($('#edProps').contains(document.activeElement) && document.activeElement !== $('#edProps summary')) return;
		propRows = pr.rows || [];
		$('#edPropsN').textContent = propRows.length ? `(${propRows.length})` : '';
		if (!pr.ok) { pbox.innerHTML = `<p class="muted pr-err">${esc(pr.error || 'The front-matter could not be read.')}</p>`; return; }
		pbox.innerHTML = propRows.length ? propRows.map((r, i) => `<div class="pr-row" data-i="${i}"><label class="pr-key" title="${esc(r.key)}">${esc(r.key)}</label><select class="pr-type" aria-label="Type of ${esc(r.key)}" ${r.readOnly ? 'disabled' : ''}>${Object.entries(PROP_TYPES).map(([t, l]) => `<option value="${t}" ${t === r.type ? 'selected' : ''}>${l}</option>`).join('')}</select><div class="pr-val">${propControl(r)}</div><button type="button" class="pr-del btn small" aria-label="Remove ${esc(r.key)}" title="Remove">&times;</button></div>`).join('') : '<p class="muted pr-none">No properties yet.</p>';
	};
	const applyProp = async (body) => {
		try {
			const r = await api('/api/v1/props/set', { method: 'POST', body: { content: ta.value, ...body } });
			if (document.activeElement && $('#edProps').contains(document.activeElement)) document.activeElement.blur();
			ta.value = r.content; ta.dispatchEvent(new Event('input')); dirty = true; showCount(); store.set(draftKey, { content: ta.value, at: Date.now() });
			showProps(r.props); preview();
		} catch (e) { toast(e.message); showProps({ ok: true, rows: propRows }); }
	};
	const listVal = (r) => (Array.isArray(r.value) ? r.value.map(String) : r.value == null || r.value === '' ? [] : [String(r.value)]);
	const convert = (r, t) => (isListType(t) ? (isListType(r.type) ? listVal(r) : r.value == null || r.value === '' ? [] : [String(r.value)]) : t === 'checkbox' ? !!r.value && r.value !== 'false' : t === 'number' ? (Number.isFinite(Number(r.value)) ? Number(r.value) : 0) : isListType(r.type) ? listVal(r).join(', ') : t === 'date' ? (/^\d{4}-\d{2}-\d{2}/.exec(String(r.value ?? '')) || [''])[0] : String(r.value ?? ''));
	const rowOf = (el) => propRows[Number(el.closest('.pr-row')?.dataset.i)];
	pbox.addEventListener('change', (e) => {
		const r = rowOf(e.target); if (!r) return;
		if (e.target.classList.contains('pr-type')) {
			const t = e.target.value;
			// The owner's type changes also go to .obsidian/types.json (when it exists or the owner chose to keep it).
			if (me.owner && !me.restricted) api('/api/v1/props/type', { method: 'POST', body: { key: r.key, type: t } }).then((x) => { if (x.written) toast('Type saved for Obsidian too'); }).catch(() => {});
			return applyProp({ key: r.key, type: t, value: convert(r, t) });
		}
		if (e.target.classList.contains('pr-chip-in')) return;
		if (r.type === 'checkbox') return applyProp({ key: r.key, type: r.type, value: e.target.checked });
		applyProp({ key: r.key, type: r.type, value: r.type === 'number' ? (e.target.value === '' ? 0 : Number(e.target.value)) : e.target.value });
	});
	const addChip = (inp) => {
		const r = rowOf(inp); const x = inp.value.replace(/,+$/, '').trim(); if (!r || !x) return;
		inp.value = ''; applyProp({ key: r.key, type: r.type, value: [...listVal(r), ...x.split(',').map((y) => y.trim()).filter(Boolean)] });
	};
	pbox.addEventListener('keydown', (e) => {
		if (e.target.classList.contains('pr-chip-in') && (e.key === 'Enter' || e.key === ',')) { e.preventDefault(); addChip(e.target); }
		else if (e.key === 'Enter' && e.target.classList.contains('pr-in')) { e.preventDefault(); e.target.blur(); }
	});
	pbox.addEventListener('focusout', (e) => { if (e.target.classList.contains('pr-chip-in') && e.target.value.trim()) addChip(e.target); });
	pbox.addEventListener('click', (e) => {
		const x = e.target.closest('.pr-x'), del = e.target.closest('.pr-del'); const r = rowOf(e.target); if (!r) return;
		if (x) { const l = listVal(r); l.splice(Number(x.dataset.i), 1); applyProp({ key: r.key, type: r.type, value: l }); }
		else if (del) applyProp({ key: r.key, remove: true });
	});
	$('#prAdd').addEventListener('click', () => {
		const k = $('#prNewKey').value.trim(); if (!k) { $('#prNewKey').focus(); return; }
		if (propRows.some((r) => r.key === k)) { toast('That property is already there'); return; }
		const t = $('#prNewType').value; $('#prNewKey').value = '';
		applyProp({ key: k, type: t, value: isListType(t) ? [] : t === 'checkbox' ? false : t === 'number' ? 0 : t === 'date' ? localIso() : '' });
	});
	$('#prNewKey').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#prAdd').click(); } });
	$('#prNewKey').addEventListener('change', () => { const o = [...$('#prNames').options].find((x) => x.value === $('#prNewKey').value); if (o?.dataset.type) $('#prNewType').value = o.dataset.type; });
	$('#edProps').addEventListener('toggle', () => {
		if (!$('#edProps').open || $('#prNames').options.length) return;
		api('/api/v1/properties').then((r) => { $('#prNames').innerHTML = r.properties.slice(0, 300).map((x) => `<option value="${esc(x.name)}" data-type="${esc(x.type)}"></option>`).join(''); }).catch(() => {});
	});
	if (/^\uFEFF?---\r?\n/.test(content)) $('#edProps').open = true;
	preview();
	let dt = 0;
	// Live word count (selection-aware), counted like the server does: no front-matter, comments or code.
	const countWords = (t) => {
		t = t.replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)\n/, '').replace(/%%[\s\S]*?(%%|$)/g, ' ').replace(/(`{3,}|~{3,})[\s\S]*?(\1|$)/g, ' ').replace(/`[^`\n]*`/g, ' ')
			.replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/\]\([^)]*\)/g, ']').replace(/[#>*_=~\[\]|-]+/g, ' ');
		return { w: (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’_.-]*/gu) || []).length, c: t.replace(/\s+/g, ' ').trim().length };
	};
	const showCount = () => {
		const el = $('#edCount'); if (!el) return;
		const sel = ta.selectionEnd > ta.selectionStart ? ta.value.slice(ta.selectionStart, ta.selectionEnd) : '';
		const k = countWords(sel || ta.value);
		el.textContent = `${sel ? 'Selected: ' : ''}${k.w} word${k.w === 1 ? '' : 's'} · ${k.c} characters`;
	};
	showCount();
	document.addEventListener('selectionchange', () => { if (document.activeElement === ta) showCount(); });
	ta.addEventListener('input', () => {
		dirty = true; preview(); showCount();
		clearTimeout(dt); dt = setTimeout(() => store.set(draftKey, { content: ta.value, at: Date.now() }), 800);
		autocomplete();
		if (pendingRestore && !touched) return;
		pendingRestore = false;
		if (!blocked) setState('dirty');
		clearTimeout(autoT); autoT = setTimeout(() => persist({ auto: true }), 1800);
	});
	$('#edPrev')?.addEventListener('click', (e) => { const on = $('#edPanes').classList.toggle('preview'); e.currentTarget.setAttribute('aria-pressed', String(on)); e.currentTarget.textContent = on ? 'Write' : 'Preview'; preview(); });
	const wrap = (a, b = a, ph = '') => {
		const s = ta.selectionStart, e = ta.selectionEnd; const sel = ta.value.slice(s, e) || ph;
		ta.setRangeText(a + sel + b, s, e, 'end'); if (!ta.value.slice(s, e)) { ta.selectionStart = s + a.length; ta.selectionEnd = s + a.length + sel.length; }
		ta.focus(); ta.dispatchEvent(new Event('input'));
	};
	const linePrefix = (pre) => { const s = ta.selectionStart; const ls = ta.value.lastIndexOf('\n', s - 1) + 1; ta.setRangeText(pre, ls, ls, 'end'); ta.focus(); ta.dispatchEvent(new Event('input')); };
	$$('.fmt[data-f]').forEach((b) => b.addEventListener('click', () => ({
		b: () => wrap('**', '**', 'bold'), i: () => wrap('*', '*', 'italic'), h: () => heading(), w: () => wrap('[[', ']]', 'Note name'),
		t: () => toggleLines(/^(\s*)[-*+] \[[ xX]\] /, '- [ ] '), c: () => wrap('`', '`', 'code'), q: () => linePrefix('> [!note] '), img: () => $('#edFile').click(), tpl: () => insertTemplate(),
		ul: () => toggleLines(/^(\s*)[-*+] (?!\[[ xX]\] )/, '- '), ol: () => toggleLines(/^(\s*)\d+[.)] /, '1. '), in: () => indent(1), out: () => indent(-1), link: () => linkDialog(), tag: () => wrap('#', '', ''),
		date: () => wrap(localIso(), '', ''), undo: () => undoRedo(-1), redo: () => undoRedo(1), rec: () => record(),
	})[b.dataset.f]()));
	// Lists and checklists toggle on every selected line (a bullet becomes a checklist item and back).
	const lineRange = () => { const s0 = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1; let e0 = ta.value.indexOf('\n', ta.selectionEnd > ta.selectionStart && ta.value[ta.selectionEnd - 1] === '\n' ? ta.selectionEnd - 1 : ta.selectionEnd); if (e0 < 0) e0 = ta.value.length; return [s0, e0]; };
	const toggleLines = (re, pre) => {
		const [s0, e0] = lineRange(); const lines = ta.value.slice(s0, e0).split('\n');
		const all = lines.every((l) => !l.trim() || re.test(l));
		const out = lines.map((l) => { if (!l.trim() && lines.length > 1) return l; if (all) return l.replace(re, '$1'); const ind = /^\s*/.exec(l)[0]; return ind + pre + l.slice(ind.length).replace(/^([-*+] (\[[ xX]\] )?|\d+[.)] )/, ''); }).join('\n');
		ta.setRangeText(out, s0, e0, 'end'); ta.focus(); ta.dispatchEvent(new Event('input'));
	};
	// Heading: none → big (##) → smaller (###) → none.
	const heading = () => {
		const [s0] = lineRange(); let e0 = ta.value.indexOf('\n', s0); if (e0 < 0) e0 = ta.value.length;
		const l = ta.value.slice(s0, e0), m = /^(#{1,6}) /.exec(l);
		const next = !m ? '## ' : m[1].length === 2 ? '### ' : m[1].length === 1 ? '## ' : '';
		ta.setRangeText(next + l.replace(/^#{1,6} /, ''), s0, e0, 'end'); ta.focus(); ta.dispatchEvent(new Event('input'));
	};
	// Link: a small form (text + web address or note name) instead of typing markdown.
	const linkDialog = () => {
		const s0 = ta.selectionStart, e0 = ta.selectionEnd, sel = ta.value.slice(s0, e0);
		const m = openModal(`<h2>Add a link</h2><label class="fld">Text to show<input id="lkText" value="${esc(sel)}" placeholder="e.g. the plan"></label><label class="fld">Web address or note name<input id="lkTo" list="lkNotes" placeholder="https://… or a note's name" autocapitalize="off" spellcheck="false"></label><datalist id="lkNotes"></datalist><p class="help">A web address opens that page; a note's name links to the note (it is created when you open the link, if it doesn't exist yet).</p><div class="actions"><button class="btn" id="lkC">Cancel</button><button class="btn primary" id="lkOk">Add link</button></div>`, { cls: 'dialog', label: 'Add a link' });
		const to = $('#lkTo', m.box); (sel ? to : $('#lkText', m.box)).focus();
		to.addEventListener('input', async () => { const q = to.value.trim(); if (!q || /^(https?:|www\.)/i.test(q)) return; try { const r = await api('/api/v1/switch?q=' + encodeURIComponent(q)); $('#lkNotes', m.box).innerHTML = (r.items || []).filter((x) => !x.kind || x.kind === 'note').slice(0, 12).map((x) => `<option value="${esc(x.path.split('/').pop().replace(/\.md$/i, ''))}">${esc(x.title)}</option>`).join(''); } catch { /* typing on */ } });
		const ok = () => {
			const text = $('#lkText', m.box).value.trim(); let dest = to.value.trim(); if (!dest) { to.focus(); return; }
			const web = /^(https?:\/\/|mailto:|www\.)/i.test(dest) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(dest) && !/\s/.test(dest);
			if (web && !/^(https?:|mailto:)/i.test(dest)) dest = 'https://' + dest;
			const md = web ? `[${(text || dest).replace(/[[\]]/g, '')}](${dest.replace(/[()\s]/g, (c) => encodeURIComponent(c))})` : `[[${dest.replace(/[[\]|]/g, '')}${text && text !== dest ? '|' + text.replace(/[[\]|]/g, '') : ''}]]`;
			m.close(); ta.focus(); ta.setRangeText(md, s0, e0, 'end'); ta.dispatchEvent(new Event('input'));
		};
		$('#lkC', m.box).addEventListener('click', () => m.close()); $('#lkOk', m.box).addEventListener('click', ok);
		m.box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
	};
	$('#edMoreBtn')?.addEventListener('click', (e) => { const box = $('#edMore'); box.hidden = !box.hidden; e.currentTarget.setAttribute('aria-expanded', String(!box.hidden)); store.set('edMore', !box.hidden); });
	if (store.get('edMore', false)) { $('#edMore').hidden = false; $('#edMoreBtn').setAttribute('aria-expanded', 'true'); }
	// Indent / outdent the current line(s) by a tab.
	const indent = (dir) => {
		const s0 = ta.value.lastIndexOf('\n', ta.selectionStart - 1) + 1; let e0 = ta.value.indexOf('\n', ta.selectionEnd); if (e0 < 0) e0 = ta.value.length;
		const block = ta.value.slice(s0, e0).split('\n').map((l) => (dir > 0 ? '\t' + l : l.replace(/^(\t| {1,4})/, ''))).join('\n');
		ta.setRangeText(block, s0, e0, 'select'); ta.focus(); ta.dispatchEvent(new Event('input'));
	};
	// Undo / redo for the toolbar (phone keyboards have no Ctrl Z): snapshots taken as you type.
	const hist = { list: [{ v: ta.value, s: 0 }], at: 0, t: 0, applying: false };
	const snap = () => { if (hist.applying) return; clearTimeout(hist.t); hist.t = setTimeout(() => { if (hist.list[hist.at].v === ta.value) return; hist.list = hist.list.slice(0, hist.at + 1); hist.list.push({ v: ta.value, s: ta.selectionStart }); if (hist.list.length > 200) hist.list.shift(); hist.at = hist.list.length - 1; }, 400); };
	const undoRedo = (d) => {
		clearTimeout(hist.t);
		if (hist.list[hist.at].v !== ta.value) { hist.list = hist.list.slice(0, hist.at + 1); hist.list.push({ v: ta.value, s: ta.selectionStart }); hist.at = hist.list.length - 1; }
		const n = hist.at + d; if (n < 0 || n >= hist.list.length) return;
		hist.at = n; hist.applying = true; ta.value = hist.list[n].v; ta.focus(); ta.setSelectionRange(hist.list[n].s, hist.list[n].s); ta.dispatchEvent(new Event('input')); hist.applying = false;
	};
	ta.addEventListener('input', snap);
	// Phone: keep the toolbar just above the on-screen keyboard while typing (visualViewport, CSSOM only).
	const bar = $('.ed-bar', main);
	const pin = () => {
		const vv = window.visualViewport;
		if (!narrow() || document.activeElement !== ta || !vv) { bar.classList.remove('kb-pinned'); bar.style.removeProperty('bottom'); main.classList.remove('kb-open'); return; }
		bar.classList.add('kb-pinned'); main.classList.add('kb-open');
		bar.style.bottom = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop)) + 'px';
	};
	ta.addEventListener('focus', pin); ta.addEventListener('blur', () => setTimeout(pin, 120));
	window.visualViewport?.addEventListener('resize', pin); window.visualViewport?.addEventListener('scroll', pin);
	// Slash menu: "/" at the start of a line or after a space opens the insert menu (never mid-word, like a/b).
	const SLASH = [
		['Heading 1', '# '], ['Heading 2', '## '], ['Heading 3', '### '], ['Bullet list', '- '], ['Numbered list', '1. '], ['Task', '- [ ] '], ['Callout', '> [!note] '], ['Quote', '> '],
		['Code block', '```\n', '\n```'], ['Maths block', '$$\n', '\n$$'], ['Table', '| Column | Column |\n| --- | --- |\n| ', ' |  |'], ['Divider', '---\n'], ['Link to a note', '[[', ']]'], ['Embed a note', '![[', ']]'],
		['Highlight', '==', '=='], ['Footnote', '[^1]', ''], ['Today\'s date', () => localIso()], ['Template…', () => { insertTemplate(); return ''; }], ['Attach a file…', () => { $('#edFile').click(); return ''; }],
	];
	const sm = { el: null, start: -1, items: [], sel: 0 };
	const smHide = () => { if (sm.el) sm.el.hidden = true; sm.start = -1; };
	const smDraw = () => { sm.el.innerHTML = sm.items.map((it, i) => `<button type="button" role="option" aria-selected="${i === sm.sel}" data-i="${i}">${esc(it[0])}</button>`).join(''); sm.el.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); };
	const smPick = (it) => {
		const end = ta.selectionStart; ta.setRangeText('', sm.start, end, 'end'); smHide();
		const pre = typeof it[1] === 'function' ? it[1]() : it[1];
		if (pre) wrap(pre, it[2] || '', ''); else { ta.focus(); ta.dispatchEvent(new Event('input')); }
	};
	const slash = () => {
		const pos = ta.selectionStart, before = ta.value.slice(0, pos);
		const m2 = /(^|[\s])\/([\p{L}\p{N} ]{0,20})$/u.exec(before);
		if (!m2 || /\s\s$/.test(before) || (m2[2].endsWith(' ') && !SLASH.some((x) => x[0].toLowerCase().startsWith(m2[2].toLowerCase())))) return smHide();
		sm.start = pos - m2[2].length - 1;
		const qq = m2[2].toLowerCase().trim();
		sm.items = SLASH.filter((x) => !qq || x[0].toLowerCase().includes(qq)); sm.sel = 0;
		if (!sm.items.length) return smHide();
		if (!sm.el) { sm.el = document.createElement('div'); sm.el.className = 'ac slash'; sm.el.setAttribute('role', 'listbox'); sm.el.setAttribute('aria-label', 'Insert'); $('#edPanes').appendChild(sm.el); sm.el.addEventListener('mousedown', (e) => { const b = e.target.closest('button[data-i]'); if (b) { e.preventDefault(); smPick(sm.items[Number(b.dataset.i)]); } }); }
		const { x, y } = caretXY(); sm.el.style.left = Math.max(0, x) + 'px'; sm.el.style.top = (ta.offsetTop + y) + 'px';
		sm.el.hidden = false; smDraw();
	};
	ta.addEventListener('input', slash);
	ta.addEventListener('keydown', (e) => {
		if (!sm.el || sm.el.hidden) return;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopImmediatePropagation(); sm.sel = (sm.sel + (e.key === 'ArrowDown' ? 1 : -1) + sm.items.length) % sm.items.length; smDraw(); }
		else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); smPick(sm.items[sm.sel]); }
		else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); smHide(); }
	}, true);
	ta.addEventListener('blur', () => setTimeout(smHide, 150));
	// Images: upload (button, paste or drop) and insert an embed where the cursor is.
	const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a',
		'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/webm': 'webm', 'video/webm': 'webm', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'application/pdf': 'pdf' };
	const upload = async (file, opts = {}) => {
		const { pasted = false } = opts;
		const ext = file && TYPES[(file.type || '').split(';')[0]];
		if (!ext) { toast('Images, audio, video or PDF files only'); return; }
		// Pasted images are named the way Obsidian names them: "Pasted image 20261208221500.png".
		const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
		const name = (opts.recording ? 'Recording ' + stamp : pasted || !file.name || !/\.[a-z0-9]+$/i.test(file.name) ? (file.type.startsWith('image/') ? 'Pasted image ' : 'Attachment ') + stamp : file.name.replace(/\.[a-z0-9]+$/i, '')) + '.' + ext;
		status.textContent = 'Uploading ' + name + '…';
		try {
			const r = await fetch('/api/v1/upload?name=' + encodeURIComponent(name) + '&note=' + encodeURIComponent($('#edPath').value), { method: 'POST', headers: { 'Content-Type': (file.type || '').split(';')[0], 'X-CSRF-Token': me.csrf || '' }, body: file, credentials: 'same-origin' });
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error || 'Upload failed (' + r.status + ')');
			const s = ta.selectionStart; ta.setRangeText(j.embed + '\n', s, ta.selectionEnd, 'end'); ta.focus(); ta.dispatchEvent(new Event('input'));
			status.textContent = 'Added ' + j.path;
		} catch (e) { status.textContent = ''; toast(e.message); }
	};
	$('#edFile').addEventListener('change', (e) => { for (const f of e.target.files) upload(f); e.target.value = ''; });
	ta.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])].find((x) => TYPES[x.type]); if (f) { e.preventDefault(); upload(f, { pasted: true }); } });
	ta.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === 'file')) e.preventDefault(); });
	ta.addEventListener('drop', (e) => { const fs = [...(e.dataTransfer?.files || [])].filter((x) => TYPES[x.type]); if (fs.length) { e.preventDefault(); fs.forEach((f) => upload(f)); } });
	ta.addEventListener('keydown', (e) => {
		if (ac.el && !ac.el.hidden) {
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ac.sel = (ac.sel + (e.key === 'ArrowDown' ? 1 : -1) + ac.items.length) % ac.items.length; acDraw(); return; }
			if (e.key === 'Enter' || e.key === 'Tab') { if (ac.items.length) { e.preventDefault(); acPick(ac.items[ac.sel]); return; } }
			if (e.key === 'Escape') { e.preventDefault(); acHide(); return; }
		}
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); wrap('**'); }
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); wrap('*'); }
	});
	// One save at a time, in order. auto = from typing (no dialogs; a secret or a conflict waits for the person).
	const persist = (o) => (chain = chain.then(() => persistNow(o), () => persistNow(o)));
	async function persistNow({ allowRedact = false, force = false, auto = false } = {}) {
		clearTimeout(retryT);
		if (!document.body.contains(ta) || !$('#edPath')) return false; // the editor was left meanwhile
		const text = ta.value, target = $('#edPath').value.trim().replace(/^\/+/, '');
		if (p && text === lastSaved && !force) { dirty = false; store.del(draftKey); setState('saved'); return true; }
		if (auto && (blocked || (!p && (!text.trim() || !touched)))) return false;
		setState('saving'); saving = true;
		try {
			const r = await api('/api/v1/note', { method: 'PUT', body: { path: target, content: text, baseHash: force ? undefined : (n?.hash ?? ''), allowRedact, autosave: auto } });
			saving = false; blocked = ''; lastSaved = text; n = { ...(n || {}), hash: r.hash };
			if (!p) becameNote(r.path);
			if (ta.value === text) { dirty = false; store.del(draftKey); window.onbeforeunload = null; }
			setState('saved', r.redacted ? `${r.redacted} secret-looking part${r.redacted === 1 ? '' : 's'} replaced by [REDACTED]` : '');
			if (r.redacted && ta.value === text) { const fresh = await api('/api/v1/raw?path=' + encodeURIComponent(p), { raw: true }).catch(() => null); if (fresh !== null && ta.value === text) { ta.value = fresh; lastSaved = fresh; ta.dispatchEvent(new Event('input')); dirty = false; clearTimeout(autoT); setState('saved'); } }
			return true;
		} catch (e) {
			saving = false;
			if (e.status === 422 && e.data?.secrets) {
				blocked = 'secret';
				if (auto) { setState('warn', `Not saved yet: it looks like a password or key is in it. <button class="btn small" id="edReview">Review</button>`); $('#edReview')?.addEventListener('click', () => persist({})); return false; }
				const ok = await confirmDialog('This looks like it has secrets', `${e.data.secrets} string${e.data.secrets === 1 ? '' : 's'} look like keys or passwords. Notes are readable by AI tools, so they are saved with those parts replaced by [REDACTED].`, [{ label: 'Keep editing', value: false }, { label: 'Save redacted', value: true, primary: true }]);
				if (ok) { blocked = ''; return persistNow({ allowRedact: true, force }); }
				setState('warn', 'Not saved yet: remove the password or key, or save it redacted.'); return false;
			}
			if (e.status === 409 && !p && !titleTyped && e.data?.conflict) {
				// "Untitled" is taken: use "Untitled 2", "Untitled 3", …
				const base = titleOf(target).replace(/ \d+$/, ''), m2 = / (\d+)$/.exec(titleOf(target));
				setTitlePath(`${base} ${m2 ? Number(m2[1]) + 1 : 2}`);
				return persistNow({ allowRedact, force, auto });
			}
			if (e.status === 409) {
				blocked = 'conflict';
				if (!p) { setState('warn', 'A note with this title is already in this folder: pick another title.'); blocked = ''; return false; }
				const ch = await confirmDialog('Changed somewhere else', 'This note was saved elsewhere (another tab, person or AI) since you opened it. Your text is kept as a draft on this device.', [{ label: 'Keep editing', value: 'stay' }, { label: 'Overwrite with mine', value: 'force', primary: true }]);
				if (ch === 'force') { blocked = ''; return persistNow({ allowRedact, force: true }); }
				setState('warn', 'Not saved: it changed somewhere else. <button class="btn small" id="edForce">Save mine anyway</button>'); $('#edForce')?.addEventListener('click', () => { blocked = ''; persist({ force: true }); });
				return false;
			}
			if (e.status === 403 || e.status === 400 || e.status === 413 || e.status === 507) { setState('warn', esc(e.message)); return false; }
			setState('warn', `${navigator.onLine === false ? 'Offline' : 'Not saved yet'}: your text is kept on this device and will be saved when the connection is back.`);
			if (auto) retryT = setTimeout(() => persist({ auto: true }), 15000);
			return false;
		}
	}
	let closing = false;
	const done = async () => {
		if (closing) return; // Ctrl S reaches both the Live Preview editor and the page
		clearTimeout(autoT); closing = true;
		if (!p && !ta.value.trim() && !dirty) { leaveGuard = null; closing = false; navigate('/'); return; }
		if (await persist({})) { dirty = false; leaveGuard = null; window.onbeforeunload = null; navigate(noteUrl(p)); } else closing = false;
	};
	const save = () => done();
	$('#edSave').addEventListener('click', () => done());
	window.addEventListener('online', () => { if (dirty && document.body.contains(ta)) persist({ auto: true }); });
	// Title and folder: for a new note they make the file name; for an existing one a new title renames the file.
	function setTitlePath(t) { const f = $('#edFolder') ? $('#edFolder').value.trim().replace(/^\/+|\/+$/g, '') : dirOf(p || path); $('#edTitle').value = t; $('#edPath').value = (f ? f + '/' : '') + (safeName(t) || 'Untitled') + '.md'; }
	function becameNote(np) {
		p = np; current.path = np; store.del(draftKey); draftKey = 'draft:' + np;
		history.replaceState({}, '', '/edit/' + enc(np));
		document.title = 'Edit ' + titleOf(np) + ' · dnaie_md';
		$('#edLoc').innerHTML = `<span class="muted">${icon('folder')}</span><span class="ed-folder" id="edFolderName">${esc(dirOf(np) || 'Top level')}</span><button class="btn small" id="edMove" title="Move to another folder or rename">Move</button>`;
		$('#edPath').value = np;
		$('#edMove').addEventListener('click', openMove);
		$('#edCancel').href = noteUrl(np);
		if (!$('#edDel')) { const d = document.createElement('button'); d.className = 'btn small danger'; d.id = 'edDel'; d.title = 'Move to the Trash'; d.innerHTML = `${icon('trash')}<span class="only-wide"> Delete</span>`; $('#edCancel').before(d); d.addEventListener('click', delNote); }
		renderSide();
	}
	const titleIn = $('#edTitle');
	titleIn.addEventListener('input', () => { titleTyped = true; touched = true; if (!p) setTitlePath(titleIn.value); });
	// Typing, pasting or dropping in the editor (either kind) marks a new note as worth saving; a template alone doesn't.
	for (const ev of ['keydown', 'paste', 'drop', 'pointerdown']) $('.editor', main).addEventListener(ev, (e) => { if (e.target !== titleIn && !e.target.closest?.('.ed-head, .ed-bar .btn, #edProps')) touched = true; }, true);
	if (restore !== null) { dirty = true; setState('warn', 'An old version is open. Press Done to restore it.'); }
	titleIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ta.focus(); } if (e.key === 'Escape' && p) { titleIn.value = titleOf(p); ta.focus(); } });
	titleIn.addEventListener('change', async () => {
		if (!p) return;
		const t = safeName(titleIn.value);
		if (!t) { titleIn.value = titleOf(p); return; }
		if (t === titleOf(p)) return;
		const to = (dirOf(p) ? dirOf(p) + '/' : '') + t + '.md';
		if (dirty) { clearTimeout(autoT); if (!(await persist({}))) { titleIn.value = titleOf(p); return; } }
		try {
			const r = await api('/api/v1/note/rename', { method: 'POST', body: { from: p, to } });
			store.del(draftKey); p = r.path; current.path = p; draftKey = 'draft:' + p; $('#edPath').value = p; titleIn.value = titleOf(p);
			history.replaceState({}, '', '/edit/' + enc(p)); $('#edCancel').href = noteUrl(p); document.title = 'Edit ' + titleOf(p) + ' · dnaie_md';
			const nu = (r.notUpdated || []).length + (r.hiddenNotUpdated || 0);
			toast(`Renamed.${r.updated?.length ? ` Links updated in ${r.updated.length} note${r.updated.length === 1 ? '' : 's'}.` : ''}${nu ? ` ${nu} note${nu === 1 ? '' : 's'} could not be updated.` : ''}`, nu ? 6000 : 2600);
			renderSide();
		} catch (err) { titleIn.value = titleOf(p); toast(err.message); }
	});
	if ($('#edFolder')) {
		$('#edFolder').addEventListener('input', () => setTitlePath(titleIn.value));
		api('/api/v1/folders').then((r) => { $('#edFolders').innerHTML = r.folders.map((f) => `<option value="${esc(f)}"></option>`).join(''); }).catch(() => {});
	}
	if (!p) (titleIn.value ? ta : titleIn).focus();
	// Audio recorder: records from the microphone (MediaRecorder), uploads like an attachment, embeds it at the cursor
	// (named like Obsidian's: "Recording 20261209031500.webm").
	let rec = null;
	const record = async () => {
		const btn = $('.fmt[data-f="rec"]');
		if (rec) { rec.stop(); return; }
		if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) { toast('This browser cannot record audio'); return; }
		let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { toast('The microphone is not available (check the browser permission)'); return; }
		const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
		const mr = new MediaRecorder(stream, type ? { mimeType: type } : {}); const parts = []; const t0 = Date.now();
		rec = mr; btn?.classList.add('recording'); btn?.setAttribute('aria-pressed', 'true');
		const tick = setInterval(() => { status.textContent = `Recording… ${Math.floor((Date.now() - t0) / 1000)} s (press the microphone again to stop)`; }, 500);
		mr.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
		mr.onstop = () => {
			clearInterval(tick); stream.getTracks().forEach((t) => t.stop()); rec = null; btn?.classList.remove('recording'); btn?.setAttribute('aria-pressed', 'false');
			const mt = (mr.mimeType || type || 'audio/webm').split(';')[0];
			if (parts.length) upload(new Blob(parts, { type: mt }), { recording: true }); else status.textContent = '';
		};
		mr.start(1000);
	};
	editorApi = { save: () => save(), insertTemplate: () => insertTemplate(), attach: () => $('#edFile').click(), record };
	// Live Preview (CodeMirror 6, vendored): the default unless the person chose the plain editor in Settings. Any failure
	// to load leaves the plain textarea, which keeps working on its own.
	if ((me.editorMode || 'live') !== 'plain') {
		import(`/static/editor-cm.mjs?v=${BUILD}`).then((m) => {
			if (!document.body.contains(ta)) return;
			m.mount(ta, { onSave: () => save(), fetchJson: (u) => api(u), toolbar: (f) => $(`.fmt[data-f="${f}"]`)?.click() });
			$('.editor', main)?.classList.add('live');
		}).catch(() => { /* plain editor */ });
	}
	main.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); } });
	async function delNote() {
		if (!(await confirmDialog('Delete this note?', 'It goes to the Trash, where you can restore it for 30 days.', [{ label: 'Cancel', value: false }, { label: 'Delete', value: true, primary: true }]))) return;
		await api('/api/v1/note/delete', { method: 'POST', body: { path: p } });
		dirty = false; leaveGuard = null; store.del(draftKey); renderSide();
		toastAction('Moved to the Trash', 'Undo', async () => { try { const r = await api('/api/v1/trash/restore', { method: 'POST', body: { path: p } }); renderSide(); navigate(noteUrl(r.path)); } catch (e) { toast(e.message); } });
		navigate(p.includes('/') ? folderUrl(p.split('/').slice(0, -1).join('/')) : '/');
	}
	$('#edDel')?.addEventListener('click', delNote);
	$('#edMove')?.addEventListener('click', openMove);
	async function openMove() {
		const m = openModal(`<h2>Move or rename</h2><p>New path (folder/name.md):</p><input id="mvTo" class="mv-input" value="${esc(p)}" spellcheck="false" autocapitalize="off" aria-label="New path"><div class="actions mt"><button class="btn" id="mvC">Cancel</button><button class="btn primary" id="mvOk">Move</button></div>`, { cls: 'dialog', label: 'Move or rename' });
		const inp = $('#mvTo', m.box); inp.focus();
		$('#mvC', m.box).addEventListener('click', () => m.close());
		$('#mvOk', m.box).addEventListener('click', async () => {
			try {
				if (dirty) { clearTimeout(autoT); if (!(await persist({}))) return; }
				const r = await api('/api/v1/note/rename', { method: 'POST', body: { from: p, to: inp.value.trim() } }); m.close(); dirty = false; leaveGuard = null;
				const nu = (r.notUpdated || []).length + (r.hiddenNotUpdated || 0);
				toast(`Moved.${r.updated?.length ? ` Links updated in ${r.updated.length} note${r.updated.length === 1 ? '' : 's'}.` : ''}${nu ? ` Not updated: ${(r.notUpdated || []).map((x) => x.title).join(', ') || nu + ' note(s)'} (cannot be edited here).` : ''}`, nu ? 7000 : 3000);
				navigate('/edit/' + enc(r.path), { replace: true }); renderSide();
			} catch (e) { toast(e.message); }
		});
	}
	// Templates: pick one, it is filled in ({{title}}, {{date}}, …) and merged in at the cursor.
	const titleNow = () => ($('#edPath').value.split('/').pop() || '').replace(/\.md$/i, '');
	const applyTemplate = async (tp) => {
		const r = await api('/api/v1/template/apply', { method: 'POST', body: { template: tp, content: ta.value, at: ta.selectionStart, title: titleNow(), now: localNow() } });
		ta.value = r.content; ta.focus(); ta.setSelectionRange(r.at, r.at); ta.dispatchEvent(new Event('input'));
	};
	async function insertTemplate() {
		const t = await api('/api/v1/templates');
		const m = openModal(`<h2>Insert a template</h2>${t.items.length ? `<ul class="sw-list tpl-list">${t.items.map((x) => `<li><button class="btn" data-tp="${esc(x.path)}">${esc(x.title)}<small>${esc(x.path)}</small></button></li>`).join('')}</ul>` : `<p class="muted">No templates yet. Notes in <code>${esc(t.folder || 'Templates')}/</code> are templates.</p>`}<div class="actions"><button class="btn" id="tpC">Cancel</button></div>`, { cls: 'dialog', label: 'Insert a template' });
		$('#tpC', m.box).addEventListener('click', () => m.close());
		m.box.addEventListener('click', async (e) => { const b = e.target.closest('button[data-tp]'); if (!b) return; m.close(); try { await applyTemplate(b.dataset.tp); } catch (err) { toast(err.message); } });
	}
	if (!p && restore === null) api('/api/v1/templates').then((t) => { if (t.newNote && !ta.value.replace(/^# .*\n*/, '').trim()) applyTemplate(t.newNote).catch(() => {}); }).catch(() => {});
	// [[ autocomplete
	const ac = { el: null, items: [], sel: 0, start: 0, t: 0 };
	function acHide() { if (ac.el) ac.el.hidden = true; }
	function acDraw() {
		ac.el.innerHTML = ac.items.map((it, i) => `<button type="button" role="option" aria-selected="${i === ac.sel}" data-i="${i}">${esc(it.alias || it.title)}<small>${it.alias ? esc(it.title) + ' · ' : ''}${esc(it.path)}</small></button>`).join('') || '<button type="button" disabled>No match: a new note will be linked</button>';
	}
	function acPick(it) {
		const name = it.path.split('/').pop().replace(/\.md$/i, '');
		const end = ta.selectionStart;
		const close = ta.value.slice(end, end + 2) === ']]' ? '' : ']]';
		// Picking an alias links the file and shows the alias: [[File|Alias]].
		ta.setRangeText(name + (it.alias && it.alias !== name ? '|' + it.alias : '') + close, ac.start, end, 'end');
		acHide(); ta.focus(); ta.dispatchEvent(new Event('input'));
	}
	function caretXY() {
		const m = document.createElement('div'); const s = getComputedStyle(ta);
		for (const k of ['fontFamily', 'fontSize', 'lineHeight', 'padding', 'border', 'boxSizing', 'whiteSpace', 'wordWrap', 'tabSize', 'letterSpacing']) m.style[k] = s[k];
		m.style.position = 'absolute'; m.style.visibility = 'hidden'; m.style.whiteSpace = 'pre-wrap'; m.style.width = ta.clientWidth + 'px';
		m.textContent = ta.value.slice(0, ta.selectionStart); const sp = document.createElement('span'); sp.textContent = '​'; m.appendChild(sp);
		document.body.appendChild(m); const x = sp.offsetLeft, y = sp.offsetTop; m.remove();
		return { x: Math.min(x, ta.clientWidth - 260), y: y - ta.scrollTop + parseFloat(s.lineHeight || '24') + 4 };
	}
	function autocomplete() {
		const before = ta.value.slice(0, ta.selectionStart);
		const m = /\[\[([^\]\n|#]{0,60})$/.exec(before);
		if (!m) return acHide();
		ac.start = ta.selectionStart - m[1].length;
		clearTimeout(ac.t);
		ac.t = setTimeout(async () => {
			const { items } = await api('/api/v1/switch?q=' + encodeURIComponent(m[1]));
			ac.items = items.filter((x) => x.kind === 'note').slice(0, 8); ac.sel = 0;
			if (!ac.el) { ac.el = document.createElement('div'); ac.el.className = 'ac'; ac.el.setAttribute('role', 'listbox'); $('#edPanes').appendChild(ac.el); ac.el.addEventListener('mousedown', (e) => { const b = e.target.closest('button[data-i]'); if (b) { e.preventDefault(); acPick(ac.items[Number(b.dataset.i)]); } }); }
			const { x, y } = caretXY();
			ac.el.style.left = Math.max(0, x) + 'px'; ac.el.style.top = (ta.offsetTop + y) + 'px';
			ac.el.hidden = false; acDraw();
		}, 120);
	}
	ta.addEventListener('blur', () => setTimeout(acHide, 150));
	if (p) ta.focus();
}

// ---- History ----
async function viewHistory(p) {
	current.path = p;
	const n = await api('/api/v1/note?render=0&path=' + encodeURIComponent(p));
	const { items } = await api('/api/v1/history?path=' + encodeURIComponent(p));
	document.title = 'History of ' + n.title + ' · dnaie_md';
	main.innerHTML = `${crumbs(p)}<div class="note-head"><h1>History: ${esc(n.title)}</h1><div class="note-tools"><a class="btn small" href="${noteUrl(p)}">Back to the note</a></div></div>
	<div class="hist"><ul class="hist-list" aria-label="Saved versions">${items.map((c, i) => `<li><button data-rev="${esc(c.rev)}" ${i === 0 ? 'aria-current="true"' : ''}>${esc(c.subject)}<small>${esc(c.author)} · ${new Date(c.at).toLocaleString('en-GB')}</small></button></li>`).join('') || '<li class="empty">No saved versions yet.</li>'}</ul>
	<div><div class="row" id="hTools"></div><pre class="diff" id="hDiff" aria-label="Changes in this version"></pre></div></div>`;
	const show = async (rev) => {
		$$('.hist-list button').forEach((b) => b.setAttribute('aria-current', String(b.dataset.rev === rev)));
		const d = await api(`/api/v1/diff?path=${encodeURIComponent(p)}&rev=${rev}`, { raw: true });
		$('#hDiff').innerHTML = d.split('\n').map((l) => `<span class="${l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ') ? 'meta' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}">${esc(l) || ' '}</span>`).join('') || '<span>No text changes.</span>';
		$('#hTools').innerHTML = n.editable ? `<button class="btn small" id="hRestore">Restore this version</button> <span class="muted">Opens it in the editor; nothing changes until you save.</span>` : '';
		$('#hRestore')?.addEventListener('click', async () => {
			try { const text = await api(`/api/v1/version?path=${encodeURIComponent(p)}&rev=${rev}`, { raw: true }); sessionStorage.setItem('restore:' + p, text); navigate('/edit/' + enc(p)); } catch (e) { toast(e.status === 404 || e.status === 500 ? 'That version has no copy of this file (it was deleted or moved then).' : e.message); }
		});
	};
	$('.hist-list').addEventListener('click', (e) => { const b = e.target.closest('button[data-rev]'); if (b) show(b.dataset.rev); });
	if (items[0]) show(items[0].rev);
}

/** Imported ChatGPT and Claude notes: a way into the Chats view, at that chat or topic. */
function chatButton(n) {
	const f = n.fm || {}; if (!me.chats) return ''; const b = (u, t) => `<a class="btn small primary" href="${esc(u)}">${icon('chat')} ${t}</a>`;
	if (/^(chat(gpt)?-transcript|chatgpt-handover)$/.test(f.type || '') && /^[\w-]{8,80}$/.test(f.chat_id || '')) return b(f.type === 'chatgpt-handover' ? '/chats/' + f.chat_id : noteUrl(n.path), f.type === 'chatgpt-handover' ? 'Open the chat' : 'Show as chat');
	if (f.type !== 'index' || !(n.tags || []).some((t) => t === 'chatgpt' || t === 'claude-chats')) return ''; const m = /^(?:ChatGPT|Claude): (.+)$/.exec(n.title); return `<button class="btn small primary" id="chatTopic" data-topic="${esc(m ? m[1] : '')}">${icon('chat')} Browse these chats</button>`;
}

// ---- Import from ChatGPT or Claude (Settings): upload in small pieces, then the server converts and checks it ----
let ciUp = null; // the running upload: { stop }
async function chatImport(known) {
	const box = $('#chatImport'); if (!box) return;
	let s; try { s = known || await api('/api/v1/chat-import'); } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
	const j = s.job, up = j?.stage === 'upload', run = j?.stage === 'running', r = j?.result;
	const pct = up ? Math.floor((j.received / j.size) * 100) : j?.progress || 0;
	const bar = (label) => `<div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="${label}"><i></i></div>`;
	const pick = (label) => `<div class="row"><input type="file" id="ciFile" accept=".zip,application/zip" class="ci-file" aria-label="ChatGPT or Claude export (zip)"></div>
		<div class="row"><label class="radio"><input type="checkbox" id="ciNotice" checked> Put a note on every chat telling AI agents to ask you before reading it</label></div>
		<div class="row"><button class="btn primary" id="ciGo">${label}</button></div>`;
	const n = (x, one, many) => `${Number(x).toLocaleString('en-GB')} ${x === 1 ? one : many}`;
	let html = `<p class="help">Bring in every chat as a note, with edited or regenerated versions and any pictures the export has. Choose the zip you were sent; it is recognised by itself.</p>
		<ul class="help"><li><strong>ChatGPT:</strong> Settings, then Data controls, then Export data.</li><li><strong>Claude</strong> (web or desktop app): Settings, then Privacy, then Export data. If you get several zips, import them one after the other.</li></ul>
		<p class="help">The chats go in a <strong>ChatGPT</strong> or <strong>Claude</strong> folder that only you can see${me.hosted ? '. They are converted on this server, not sent to any AI, and the zip is deleted afterwards' : ''}. Nothing is masked, so passwords you typed into a chat will be in its note. ${s.max ? `They don't use your storage: imports have their own ${fmtSize(s.max)}${s.used ? ` (${fmtSize(s.used)} used)` : ''}.` : ''}</p>`;
	if (up && ciUp) html += `${bar('Upload')}<p class="help" role="status">Uploading: ${fmtSize(j.received)} of ${fmtSize(j.size)}. Keep this page open.</p><div class="row"><button class="btn" id="ciCancel">Cancel</button></div>`;
	else if (up) html += `<p class="help">The upload of <strong>${esc(j.name)}</strong> stopped at ${pct}%. Choose the same file to continue.</p>${pick('Continue')}<div class="row"><button class="btn" id="ciCancel">Start over</button></div>`;
	else if (run) html += `${bar('Import')}<p class="help" role="status">${j.queued ? 'Waiting for another import on this server to finish…' : 'Converting and checking every message…'} You can leave this page.</p>`;
	else {
		const from = esc(r?.source || 'ChatGPT'), odd = Object.values(r?.other || {}).reduce((a, x) => a + x, 0);
		if (j?.stage === 'error') html += `<p class="err" role="alert">${esc(j.error)}</p>${j.retry ? '<div class="row"><button class="btn primary" id="ciRetry">Try again</button></div>' : ''}`;
		if (r) html += `<div class="ci-done" role="status"><p><strong>Done.</strong> ${r.source === 'Claude' ? 'From Claude: ' : ''}${n(r.chats, 'chat', 'chats')} and ${n(r.messages, 'message', 'messages')}, every one checked against the export.</p>
			<p class="help">${[r.added && n(r.added, 'new chat', 'new chats'), r.updated && `${r.updated} updated`, r.same && `${r.same} already here`, r.kept && `${r.kept} left as they are because they were changed here`].filter(Boolean).join(', ')}.${r.missing ? ` ${from} left ${n(r.missing, 'file', 'files')} out of the export; they are listed in ${esc(r.list || 'Chats')}.` : ''}</p>${odd ? `<p class="help">${n(odd, 'item', 'items')} of a kind dnaie_md doesn't know yet (${esc(Object.keys(r.other).join(', '))}) ${odd === 1 ? 'was' : 'were'} kept as plain data in the chats.</p>` : ''}${r.skippedCount ? `<p class="err">${n(r.skippedCount, 'chat', 'chats')} could not be imported: ${r.skipped.slice(0, 5).map((x) => esc(x.title || 'Untitled') + (x.why === 'big' ? ' (too big)' : '')).join(', ')}${r.skippedCount > 5 ? ' and more' : ''}. Keep the zip.</p>` : ''}${r.left?.length ? `<p class="help">Also in the zip, not imported: ${esc(r.left.join(', '))}.</p>` : ''}
			<div class="row"><a class="btn primary" href="/chats">Open your chats</a> <a class="btn" href="/n/${enc(`${r.folder}/${r.list || 'Chats'}.md`)}">List as a note</a> <a class="btn" href="/n/${enc(`${r.folder}/${r.sort || 'Sort with AI'}.md`)}">${icon('sparkle')} Sort them with AI</a></div></div><h3 class="sub-h">Import another export</h3>`;
		html += pick('Import');
	}
	box.innerHTML = html; const i = $('.meter i', box); if (i) i.style.width = pct + '%';
	const fail = (e) => { toast(e.message); };
	const again = () => setTimeout(() => { if (document.contains(box)) chatImport(); }, 1000);
	if (run) again();
	$('#ciCancel', box)?.addEventListener('click', async () => { if (ciUp) ciUp.stop = true; ciUp = null; try { await api('/api/v1/chat-import/cancel', { method: 'POST', body: {} }); } catch (e) { fail(e); } chatImport(); });
	$('#ciRetry', box)?.addEventListener('click', async () => { try { chatImport(await api('/api/v1/chat-import/finish', { method: 'POST', body: { id: j.id } })); } catch (e) { fail(e); } });
	$('#ciGo', box)?.addEventListener('click', async (ev) => {
		const f = $('#ciFile', box).files[0]; if (!f) return toast('Choose the zip file first');
		if (up && (f.name !== j.name || f.size !== j.size)) return toast('That is a different file. Choose ' + j.name + ', or start over');
		ev.currentTarget.disabled = true; const me_ = ciUp = { stop: false };
		try {
			let st = await api('/api/v1/chat-import/start', { method: 'POST', body: { name: f.name, size: f.size, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, notice: $('#ciNotice', box).checked } });
			let at = st.job.received, tries = 0; if (document.contains(box)) chatImport(st);
			while (at < f.size && !me_.stop) {
				try {
					const x = await fetch(`/api/v1/chat-import/chunk?id=${st.job.id}&at=${at}`, { method: 'PUT', body: f.slice(at, at + st.chunk), headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': me.csrf }, credentials: 'same-origin' });
					const k = await x.json().catch(() => ({})); if (!x.ok) throw Object.assign(new Error(k.error || 'HTTP ' + x.status), { fatal: [401, 403, 404, 413, 507].includes(x.status) });
					at = k.received; tries = 0; st = { ...st, job: { ...st.job, received: at } }; if (!me_.stop && $('#chatImport')) chatImport(st);
				} catch (e) { if (e.fatal || ++tries > 6) throw e; await new Promise((ok) => setTimeout(ok, 1000 * tries)); }
			}
			if (me_.stop) return; ciUp = null;
			st = await api('/api/v1/chat-import/finish', { method: 'POST', body: { id: st.job.id } }); if ($('#chatImport')) chatImport(st);
		} catch (e) { if (ciUp === me_) ciUp = null; fail(e); if ($('#chatImport')) chatImport(); }
	});
}

// ---- Settings ----
async function viewSettings() {
	document.title = 'Settings · dnaie_md';
	const [prefs, tokens, src, people, inst, host, usage] = await Promise.all([
		api('/api/v1/prefs'), me.editor ? api('/api/v1/tokens') : { tokens: [] }, me.editor && !me.restricted ? api('/api/v1/sources').catch(() => ({ sources: [] })) : { sources: [] },
		me.people ? api('/api/v1/people').catch(() => null) : null, me.owner && !me.hosted ? api('/api/v1/install').catch(() => null) : null,
		me.hosted ? api('/api/hosted/me').catch(() => null) : null, me.editor ? api('/api/v1/usage').catch(() => null) : null,
	]);
	const aiPrefs = me.uid ? await api('/api/v1/ai-preferences').catch(() => null) : null;
	const hub = (me.issuer || '').replace(/^https:\/\//, '');
	const quota = host?.quota || usage?.quota || 0, used = usage?.used ?? host?.used ?? 0;
	const pct = quota ? Math.min(100, Math.round((used / quota) * 100)) : 0;
	const account = me.hosted
		? `<p class="help">Signed in with your ${esc(host?.providerName || 'dnaie.com')} account as <strong>${esc(me.name || host?.name || '')}</strong>${host?.accountUrl ? ` (<a href="${esc(host.accountUrl)}" rel="noopener">change your username</a>; it is the same everywhere)` : ''}. ${host && !host.owner ? `You are a member of <strong>${esc(host.workspaceName)}</strong>, a workspace someone shared with you.` : host?.shared ? `You share <strong>${esc(host.workspaceName)}</strong> with the people under Members.` : 'This workspace is yours alone.'}</p><div class="row"><button class="btn" id="signOut">Sign out</button></div>`
		: me.mode === 'local'
			? `<p class="help">Signed in as <strong>${esc(me.name || me.uid)}</strong>${me.owner ? ', the owner of this install' : ''}.</p><div class="row"><button class="btn" id="signOut">Sign out</button></div>
				<h3 class="sub-h">Change password</h3><div class="row"><input type="password" id="pwCur" placeholder="Current password" autocomplete="current-password" aria-label="Current password"><input type="password" id="pwNew" placeholder="New password (10+ characters)" autocomplete="new-password" aria-label="New password"><button class="btn" id="pwSave">Change</button></div>`
			: me.mode === 'none'
				? `<p class="help">No sign-in: this install trusts everyone who can open it. ${me.exposed ? '<strong class="err">It was opened from another computer, so anyone on that network can read and change your notes.</strong> ' : ''}To open it to other people, switch to accounts with passwords (<code>"auth": { "mode": "local" }</code> in the settings file).</p>`
				: `<p class="help">Signed in with your account at ${esc(hub)} as <strong>${esc(me.name || me.uid)}</strong>${me.owner ? ', the owner of this install' : ''}. ${me.hubLogout ? 'Signing out here signs you out of that account everywhere.' : 'Signing out here signs you out of this install only.'}</p>
					<div class="row"><button class="btn" id="signOut">Sign out</button>${me.appsUrl ? ` <a class="btn" href="${esc(me.appsUrl)}" rel="noopener">Apps you allowed</a>` : ''}</div>`;
	const storage = me.editor ? `<section><h2>${me.hosted ? 'Your workspace' : 'Your notes'}</h2>
		${quota ? `<div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${quota}" aria-valuenow="${used}" aria-label="Storage used"><i data-pct="${pct}"></i></div><p class="help">${fmtSize(used)} of ${fmtSize(quota)} used (notes, images and their history).${pct >= 90 ? ' <strong>Nearly full:</strong> delete notes or images, or clear the history, to make room.' : ''}</p>` : ''}
		${host?.paused ? '<p class="err">Changes are paused for a while: the server is low on storage. Your notes are safe and readable.</p>' : ''}
		${me.editor ? '<details class="imgs" id="imgList"><summary>Images</summary><p class="muted">Loading…</p></details>' : ''}
		<div class="row"><a class="btn" href="/api/v1/export" download>${icon('download')} Download everything (zip)</a>${me.history && me.owner ? ' <button class="btn" id="histClear">Clear history</button>' : ''}${me.hosted && host && !host.pinned && host.owner ? ' <button class="btn danger" id="wsDelete">Delete workspace</button>' : ''}</div>
		<p class="help">The zip holds your notes and images as plain files${me.hosted ? ', ready for any markdown app or a self-hosted dnaie_md' : ''}.${me.history && me.owner ? ' Clearing the history keeps every note as it is now and forgets older versions, which frees their space.' : ''}${me.hosted ? ` <a href="${esc(host?.terms || '/terms')}">Terms</a>${host?.privacy ? ` · <a href="${esc(host.privacy)}">Privacy</a>` : ''}.` : ''}</p></section>` : '';
	const agents = me.hosted && host ? `<section id="ai"><h2>${icon('sparkle')} Connect your AI</h2><p class="help">Claude Code (or any app that speaks MCP over HTTP) connects with one line; your browser opens, you sign in and choose what it may do.</p>
		<div class="secret-box" id="mcpCmd">claude mcp add --transport http dnaie_md ${esc(host.mcpUrl)}</div><div class="row"><button class="btn small" id="mcpCopy">${icon('copy')} Copy</button></div>
		<h3 class="sub-h">Connected apps</h3>
		${host.apps.length ? `<div class="table-wrap"><table><thead><tr><th>App</th><th>May</th><th>Last used</th><th></th></tr></thead><tbody>${host.apps.map((a) => `<tr><td>${esc(a.name)}<br><small class="muted">returns to ${esc(a.returnsTo || 'an app')} · allowed ${fmtDate(a.created)}</small></td><td>${a.scope.write ? 'Read and write' : 'Read only'}${a.scope.personal ? ' + Personal' : ''}${a.wsName && host.workspaces?.length > 1 ? `<br><small class="muted">in ${esc(a.wsName)}</small>` : ''}</td><td>${a.lastUsed ? fmtDate(a.lastUsed) : 'Not yet'}</td><td><button class="btn small danger" data-unapp="${esc(a.id)}">Remove</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None yet.</p>'}</section>` : '';
	const MODE_LABEL = { hidden: 'Hidden entirely', name: 'Section name only', titles: 'File titles only', team: 'Readable by the team', public: 'Public (when public pages are on)' };
	const theme = themeCookie() ? (themeCookie() === 'light' ? 'light' : 'dark') : followsDevice() ? '' : 'dark';
	main.innerHTML = `<div class="settings"><h1 class="page-title">Settings</h1>
	<section><h2>Account</h2>${account}</section>
	${host && host.workspaces?.length > 1 ? `<section><h2>Workspaces</h2><ul class="plain-list">${host.workspaces.map((w) => `<li>${esc(w.name)} <small class="muted">${w.role === 'owner' ? 'yours' : 'shared with you'}</small> ${w.id === host.workspace ? '<strong>· open now</strong>' : `<button class="btn small" data-ws="${esc(w.id)}">Open</button>`}</li>`).join('')}</ul></section>` : ''}
	${host && host.canInvite ? `<section id="team"><h2>${icon('users')} Team</h2>${SHARING_HELP}
		<div class="row ws-name"><label for="wsName" class="sub-h">Workspace name</label><input id="wsName" value="${esc(host.workspaceName)}" maxlength="60" placeholder="e.g. Acme team notes"><button class="btn small" id="wsNameSave">Save</button></div>
		<h3 class="sub-h">Invite people</h3><p class="help">Make a link and send it however you like (email, chat). Whoever opens it signs in with a dnaie.com or Retesseo account and joins with the role you pick.</p>
		<div class="row"><button class="btn primary" id="invNew">${icon('plus')} Invite people</button></div><div id="invList"></div>
		<h3 class="sub-h">People in this workspace</h3><div id="membersBox"><p class="muted">Loading…</p></div>
		<h3 class="sub-h">Team folders and private folders</h3><div id="folderPrivacy"><p class="muted">Loading…</p></div></section>`
		: host && !host.owner ? `<section id="team"><h2>${icon('users')} Team</h2><p class="help">You are a member of <strong>${esc(host.workspaceName)}</strong>${host.ownerName ? `, shared with you by <strong>${esc(host.ownerName)}</strong>` : ''}. ${me.readOnlyRules?.length ? `Some folders are read-only for you: ${me.readOnlyRules.map((f) => esc(f) + '/').join(', ')}.` : ''} Folders they keep private don't show up for you at all. AI apps you connect here get exactly your access.</p>${host.workspaces?.length > 1 ? '<p class="help">Your own notes live in your own workspace: switch with the menu at the top of the file list.</p>' : ''}</section>`
		: me.owner && !me.restricted && me.people && !me.hosted ? `<section id="team"><h2>${icon('users')} Private folders</h2><p class="help">Folders marked <strong>Only me</strong> are invisible to everyone else who signs in here, and to their AI agents.</p><div id="folderPrivacy"><p class="muted">Loading…</p></div></section>` : ''}
	${storage}${me.owner && !me.restricted ? `<section id="chatgpt"><h2>${icon('download')} Import from ChatGPT or Claude</h2><div id="chatImport"><p class="muted">Loading…</p></div></section>` : ''}${agents}
	${aiPrefs ? `<section id="ai-preferences"><h2>AI preferences</h2><p class="help">How you like AI agents (Claude and others) to work and respond: your tone, habits, things to always or never do. A guide for them, not strict rules. Agents connected to dnaie_md see it when they connect, and can read it with the <code>preferences</code> tool; one with write access can add to it when you ask. Only you and your agents see it.</p>
		<textarea id="aiPrefs" class="ai-prefs" rows="10" maxlength="${aiPrefs.max || 8000}" spellcheck="true" aria-label="Your AI preferences" placeholder="For example:&#10;- Keep replies short; use plain English.&#10;- Tell me before spending money.&#10;- When you start a subagent, say which model and why.">${esc(aiPrefs.text)}</textarea>
		<div class="row"><button class="btn primary" id="aiPrefsSave">Save AI preferences</button><small class="muted" id="aiPrefsInfo">${aiPrefs.updated ? `Last changed ${fmtDate(aiPrefs.updated)}${aiPrefs.by ? ' by ' + esc(aiPrefs.by) : ''}` : 'Not set yet'} · <span id="aiPrefsCount">${aiPrefs.text.length}</span> / ${aiPrefs.max || 8000}</small></div></section>` : ''}
	${people ? `<section><h2>People</h2><p class="help">Who else can sign in here${me.mode === 'local' ? ' (with a user name and password they choose from your invite link)' : ''}. Editors can read and edit everything except other people's Personal folders; readers see notes marked <code>team</code> or <code>public</code>.</p>
		<div class="table-wrap"><table><thead><tr><th>Person</th><th>Access</th><th>Last signed in</th><th></th></tr></thead><tbody>
		<tr><td>${esc(me.name || 'You')}</td><td>Owner</td><td>Now</td><td></td></tr>
		${people.members.filter((m) => m.uid !== me.uid).map((m) => `<tr><td>${esc(m.name || 'Someone')}<br><small class="muted">added ${fmtDate(m.added)}</small></td><td><select data-role="${esc(m.uid)}" aria-label="Access for ${esc(m.name || 'this person')}"><option value="editor" ${m.role === 'editor' ? 'selected' : ''}>Editor</option><option value="team" ${m.role === 'team' ? 'selected' : ''}>Reader</option></select></td><td>${m.seen ? fmtDate(m.seen) : 'Not yet'}</td><td><button class="btn small danger" data-remove="${esc(m.uid)}">Remove</button></td></tr>`).join('')}
		</tbody></table></div>
		${people.invites.length ? `<h3 class="sub-h">Open invites</h3><ul class="plain-list">${people.invites.map((i) => `<li>${i.role === 'editor' ? 'Editor' : 'Reader'}${i.note ? ' · ' + esc(i.note) : ''} · ends ${new Date(i.expires).toLocaleDateString('en-GB')} <button class="btn small" data-uninvite="${esc(i.id)}">Cancel</button></li>`).join('')}</ul>` : ''}
		<h3 class="sub-h">Invite someone</h3>
		<div class="row"><select id="invRole" aria-label="Access"><option value="team">Reader</option><option value="editor">Editor</option></select><input type="text" id="invNote" placeholder="Note to self, e.g. their name" aria-label="Note"><button class="btn primary" id="invMake">Make invite link</button></div>
		<p class="help">The link works once, for 7 days. ${me.mode === 'local' ? 'They pick a user name and password on it.' : 'They sign in with their account and approve this install.'}</p><div id="invOut"></div></section>` : ''}
	<section><h2>Appearance</h2><p class="help">${me.hubSync ? 'Follows your account on every site.' : 'Saved in this browser.'}</p><div class="row" role="radiogroup" aria-label="Colour scheme">${[['', 'Follow this device'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<label class="radio"><input type="radio" name="theme" value="${v}" ${theme === v ? 'checked' : ''}> ${l}</label>`).join('')}</div>
		${me.editor ? `<h3 class="sub-h">New notes</h3><div class="row"><label for="newTpl">Start new notes from</label><select id="newTpl"><option value="">An empty note</option></select></div>` : ''}
		<h3 class="sub-h">Editor</h3><div class="row" role="radiogroup" aria-label="Editor">${[['live', 'Live Preview (formatting shows as you type; marks appear on the line you are editing)'], ['plain', 'Plain text with a preview beside it']].map(([v, l]) => `<label class="radio"><input type="radio" name="edmode" value="${v}" ${(prefs.prefs.editor || 'live') === v ? 'checked' : ''}> ${l}</label>`).join('')}</div>
		<h3 class="sub-h">Line breaks</h3><div class="row" role="radiogroup" aria-label="Line breaks">${[['strict', 'Markdown (a blank line starts a new paragraph)'], ['soft', 'As typed (every new line shows, like Obsidian by default)']].map(([v, l]) => `<label class="radio"><input type="radio" name="lbr" value="${v}" ${(prefs.prefs.lineBreaks || 'strict') === v ? 'checked' : ''}> ${l}</label>`).join('')}</div>${me.owner && !me.restricted ? `<h3 class="sub-h">Obsidian</h3><label class="radio"><input type="checkbox" id="obsTypes" ${prefs.prefs.obsidianTypes ? 'checked' : ''}> Save property types for Obsidian (<code>.obsidian/types.json</code>; always kept up to date when the file is already there)</label>` : ''}</section>
	${me.personalRoots.length ? `<section><h2>Personal area</h2><p class="help">What other people (the team, once it has access) can see of your Personal area. You always see everything; agent tokens see nothing here unless a token is made for it. Most private choice first.</p>
		<div class="table-wrap"><table><thead><tr><th>Section</th><th>Others see</th></tr></thead><tbody>${prefs.sections.map((s) => `<tr><td>${esc(s.root)}${s.section ? ' / ' + esc(s.section) : ' (files at the top)'}</td><td><select data-sec="${esc(s.section)}" aria-label="What others see of ${esc(s.section || 'the top level')}">${prefs.modes.map((m) => `<option value="${m}" ${s.mode === m ? 'selected' : ''}>${MODE_LABEL[m]}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>
		<div class="row"><label for="secDefault">New sections start as</label><select id="secDefault">${prefs.modes.map((m) => `<option value="${m}" ${prefs.prefs.sectionDefault === m ? 'selected' : ''}>${MODE_LABEL[m]}</option>`).join('')}</select></div>
		<p class="help mt">When a shared note links to one of your personal notes, others see:</p>
		<div class="row" role="radiogroup" aria-label="Links into Personal"><label class="radio"><input type="radio" name="plinks" value="stub" ${prefs.prefs.personalLinks === 'stub' ? 'checked' : ''}> A "private note" stub (no title)</label><label class="radio"><input type="radio" name="plinks" value="hidden" ${prefs.prefs.personalLinks === 'hidden' ? 'checked' : ''}> Nothing (the link is hidden)</label></div>
		${!prefs.publicEnabled ? '<p class="help">Public pages are switched off for the whole vault, so "Public" acts like "Readable by the team" for now.</p>' : ''}
		<button class="btn primary" id="savePrefs">Save personal settings</button></section>` : ''}
	${me.editor ? `<section><h2>Agent tokens</h2><p class="help">Keys for scripts and agents to read (and, if you allow it, write) notes through the API, the MCP server or <a href="/llms.txt">llms.txt</a>.${me.hosted ? ' Connected apps (above) appear here too.' : ''} Only a hash is stored; the key is shown once.</p>
		<div class="table-wrap"><table><thead><tr><th>Name</th><th>Can read</th><th>Last used</th><th></th></tr></thead><tbody>${tokens.tokens.filter((t) => !t.revoked && !(t.expires && t.expires < Date.now())).map((t) => `<tr><td>${esc(t.name)}<br><small class="muted">${esc(t.id)}${t.expires ? ' · expires ' + new Date(t.expires).toLocaleDateString('en-GB') : ''}</small></td><td>${t.scopes.read?.length ? t.scopes.read.map((x) => esc(x || (me.personalRoots.length ? 'Everything (not Personal)' : 'Everything'))).join(', ') : 'Nothing'}${t.scopes.personal?.length ? ' + ' + t.scopes.personal.map(esc).join(', ') : ''}${t.scopes.write?.length ? '<br>writes: ' + t.scopes.write.map((x) => esc(x || 'everywhere it can read')).join(', ') : ''}${t.scopes.import?.length ? '<br>imports: ' + t.scopes.import.map(esc).join(', ') : ''}</td><td>${t.last_used ? fmtDate(t.last_used) : 'Never'}</td><td>${t.revoked ? '<span class="muted">Revoked</span>' : `<button class="btn small danger" data-revoke="${esc(t.id)}">Revoke</button>`}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No tokens in use.</td></tr>'}</tbody></table></div>${(() => { const gone = tokens.tokens.filter((t) => t.revoked || (t.expires && t.expires < Date.now())); return gone.length ? `<details class="tok-gone"><summary>Revoked or expired (${gone.length})</summary><ul class="plain-list">${gone.map((t) => `<li>${esc(t.name)} <small class="muted">${esc(t.id)} · ${t.revoked ? 'revoked' : 'expired ' + new Date(t.expires).toLocaleDateString('en-GB')}${t.last_used ? ' · last used ' + fmtDate(t.last_used) : ''}</small></li>`).join('')}</ul><p class="help">Removed for good 30 days after they were revoked or ran out.</p></details>` : ''; })()}
		<h3 class="sub-h">New token</h3>
		<div class="row"><input type="text" id="tkName" placeholder="Name, e.g. My AI assistant" aria-label="Token name"></div>
		<div class="row"><input type="text" id="tkRead" placeholder="Folders, comma-separated (empty = everything except Personal)" aria-label="Folders it can read" class="grow"></div>
		${me.personalRoots.length ? `<div class="row"><label class="radio"><input type="checkbox" id="tkPersonal"> Also read my Personal area</label></div>` : ''}
		<div class="row"><label class="radio"><input type="checkbox" id="tkWrite"> Can also create and edit notes in those folders</label></div>
		<div class="row"><label for="tkDays">Expires after</label><select id="tkDays"><option value="0">Never</option><option value="7">7 days</option><option value="30">30 days</option><option value="90" selected>90 days</option><option value="365">1 year</option></select><button class="btn primary" id="tkMake">Make token</button></div>
		<div id="tkOut"></div></section>` : ''}
	${src.sources.length ? `<section><h2>Sources</h2><p class="help">Collected by a sync job, read-only here. Copies are text docs only, with key-shaped strings redacted; secrets and backups are listed as locked.</p><div class="table-wrap"><table><thead><tr><th>Source</th><th>Last sync</th><th>Docs / listed / locked</th></tr></thead><tbody>${src.sources.map((s) => `<tr><td>${esc(s.id)}<br><small class="muted">${esc(s.host || '')}</small></td><td>${s.ok === false ? `<span class="err">Failed: ${esc(s.error)}</span>` : fmtDate(Date.parse(s.scannedAt))}</td><td>${s.copied} / ${s.listed} / ${s.locked}${s.redactions ? `<br><small class="muted">${s.redactions} redaction(s)</small>` : ''}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
	${inst ? `<section><h2>This install</h2><dl class="facts"><dt>Version</dt><dd>${esc(inst.version)}${inst.update.available ? ` · <strong>${esc(inst.update.latest)} is available</strong>` : inst.update.checkedAt ? ' · up to date' : ''}</dd>
		<dt>Notes folder</dt><dd><code>${esc(inst.vault)}</code></dd><dt>Address</dt><dd><code>${esc(inst.address)}</code></dd><dt>History</dt><dd>${inst.history ? 'Every save is a git commit' : inst.historySetting === 'git' ? 'Off (git is not installed)' : 'Off'}</dd>
		<dt>Sign-in</dt><dd>${inst.mode === 'oidc' ? esc(inst.hub.replace(/^https:\/\//, '')) + (inst.registered ? ' (registered by this install)' : '') : inst.mode === 'local' ? 'Accounts with passwords' : 'None (one local user)'}</dd><dt>Settings file</dt><dd><code>${esc(inst.configFile)}</code></dd></dl>
		${inst.update.available && inst.update.notes ? `<p class="help">${esc(inst.update.notes)}</p>` : ''}
		<div class="row"><button class="btn" id="updCheck">Check for updates</button>${inst.update.canApply ? ' <button class="btn primary" id="updApply">Update now</button>' : ''}</div>
		${inst.update.available && !inst.update.canApply ? `<p class="help">${esc(inst.update.howTo)}</p>` : ''}
		<p class="help">To change the folder or address later, edit the settings file and restart dnaie_md.</p></section>` : ''}
	<section><h2>About</h2><p class="help">dnaie_md ${esc(VERSION.split('+')[0])}. Markdown files in a folder${me.history ? ' with git history; every save is kept' : ''}. API: <code>/api/v1/notes</code>, <code>/api/v1/search?q=</code>, <code>/api/v1/raw?path=</code>, and <a href="/llms.txt">llms.txt</a>. Code by <a href="https://dnaie.com" rel="noopener">JustSimplyDnaie</a>.</p></section>
	</div>`;
	$$('[data-ws]').forEach((b) => b.addEventListener('click', () => switchTo(b.dataset.ws)));
	if ($('#membersBox')) membersSection(host);
	if ($('#chatImport')) chatImport();
	if ($('#folderPrivacy')) folderPrivacy();
	if ($('#invNew')) invitesUi();
	$('#wsNameSave')?.addEventListener('click', async () => { try { const r = await api('/api/hosted/rename', { method: 'POST', body: { name: $('#wsName').value } }); toast('Saved: ' + r.name); } catch (e) { toast(e.message); } });
	if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
	$$('[data-role]').forEach((s) => s.addEventListener('change', async () => { try { await api('/api/v1/people/role', { method: 'POST', body: { uid: s.dataset.role, role: s.value } }); toast('Saved'); } catch (e) { toast(e.message); } }));
	$$('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
		if (!(await confirmDialog('Remove this person?', 'They are signed out here straight away and cannot sign in again unless you invite them.', [{ label: 'Cancel', value: false }, { label: 'Remove', value: true, primary: true }]))) return;
		try { await api('/api/v1/people/remove', { method: 'POST', body: { uid: b.dataset.remove } }); toast('Removed'); viewSettings(); } catch (e) { toast(e.message); }
	}));
	$$('[data-uninvite]').forEach((b) => b.addEventListener('click', async () => { await api('/api/v1/people/invite/revoke', { method: 'POST', body: { id: b.dataset.uninvite } }); toast('Invite cancelled'); viewSettings(); }));
	$('#invMake')?.addEventListener('click', async () => {
		try {
			const r = await api('/api/v1/people/invite', { method: 'POST', body: { role: $('#invRole').value, note: $('#invNote').value.trim() } });
			$('#invOut').innerHTML = `<p class="help">Send this link to them (it is not shown again):</p><div class="secret-box" id="invLink">${esc(r.url)}</div><div class="row"><button class="btn small" id="invCopy">${icon('copy')} Copy</button></div>`;
			$('#invCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.url); toast('Copied'); } catch { toast('Select the link and copy it'); } });
		} catch (e) { toast(e.message); }
	});
	$('#updCheck')?.addEventListener('click', async () => { try { const r = await api('/api/v1/install/check', { method: 'POST', body: {} }); toast(r.available ? r.latest + ' is available' : 'Up to date'); viewSettings(); } catch (e) { toast(e.message); } });
	$('#updApply')?.addEventListener('click', async () => {
		if (!(await confirmDialog('Update now?', 'dnaie_md downloads the new version, checks its signature and restarts. It takes a few seconds.', [{ label: 'Cancel', value: false }, { label: 'Update', value: true, primary: true }]))) return;
		try { const r = await api('/api/v1/install/update', { method: 'POST', body: {} }); toast(r.updated ? 'Updated to ' + r.version + '; restarting…' : 'Already up to date'); if (r.updated) setTimeout(() => location.reload(), 6000); } catch (e) { toast(e.message); }
	});
	$$('.meter i[data-pct]').forEach((i) => { i.style.width = i.dataset.pct + '%'; if (Number(i.dataset.pct) >= 90) i.classList.add('full'); });
	$('#imgList')?.addEventListener('toggle', async (ev) => {
		const box = ev.currentTarget; if (!box.open || box.dataset.loaded) return; box.dataset.loaded = '1';
		const draw = async () => {
			const { items } = await api('/api/v1/attachments');
			box.innerHTML = `<summary>Images (${items.length})</summary>` + (items.length ? `<ul class="plain-list">${items.map((i) => `<li><a href="/file/${enc(i.path)}" target="_blank" rel="noopener">${esc(i.path)}</a> <small class="muted">${fmtSize(i.size)}</small>${i.readOnly ? '' : ` <button class="btn small danger" data-delimg="${esc(i.path)}">Delete</button>`}</li>`).join('')}</ul>` : '<p class="muted">No images yet.</p>');
			box.open = true;
			$$('[data-delimg]', box).forEach((b) => b.addEventListener('click', async () => {
				if (!(await confirmDialog('Delete this image?', b.dataset.delimg + ' is removed; notes that show it get a placeholder.', [{ label: 'Cancel', value: false }, { label: 'Delete', value: true, primary: true }]))) return;
				try { await api('/api/v1/note/delete', { method: 'POST', body: { path: b.dataset.delimg } }); toast('Deleted'); draw(); } catch (e) { toast(e.message); }
			}));
		};
		try { await draw(); } catch (e) { box.innerHTML = `<summary>Images</summary><p class="err">${esc(e.message)}</p>`; }
	});
	$('#mcpCopy')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#mcpCmd').textContent); toast('Copied'); } catch { toast('Select the text and copy it'); } });
	$$('[data-unapp]').forEach((b) => b.addEventListener('click', async () => {
		if (!(await confirmDialog('Remove this app?', 'It loses access to your notes straight away. Connecting it again asks you once more.', [{ label: 'Cancel', value: false }, { label: 'Remove', value: true, primary: true }]))) return;
		try { await api('/api/hosted/apps/revoke', { method: 'POST', body: { id: b.dataset.unapp } }); toast('Removed'); viewSettings(); } catch (e) { toast(e.message); }
	}));
	$('#histClear')?.addEventListener('click', async () => {
		if (!(await confirmDialog('Clear the history?', 'Every note stays as it is now, but older versions are forgotten and cannot be restored. This frees the space they use.', [{ label: 'Cancel', value: false }, { label: 'Clear history', value: true, primary: true }]))) return;
		try { const r = await api('/api/v1/history/clear', { method: 'POST', body: {} }); toast('History cleared; ' + fmtSize(r.used) + ' used now'); viewSettings(); } catch (e) { toast(e.message); }
	});
	$('#wsDelete')?.addEventListener('click', () => {
		const m = openModal(`<h2>Delete your workspace?</h2><p>This deletes all your notes, images, history, agent tokens and connected apps from the server, straight away. It cannot be undone (backup copies expire within 12 months). Download a zip first if you want to keep anything.</p>
			<label for="delConfirm">Type <strong>delete my notes</strong> to confirm</label><input id="delConfirm" class="mv-input" autocomplete="off" spellcheck="false">
			<div class="row end"><button class="btn" data-x>Cancel</button><button class="btn danger" id="delGo">Delete everything</button></div>`, { label: 'Delete workspace', role: 'alertdialog' });
		$('[data-x]', m.box).addEventListener('click', () => m.close());
		$('#delGo', m.box).addEventListener('click', async () => {
			try { const r = await api('/api/hosted/delete', { method: 'POST', body: { confirm: $('#delConfirm', m.box).value } }); location.href = r.to; } catch (e) { toast(e.message); }
		});
	});
	$('#pwSave')?.addEventListener('click', async () => {
		try { await api('/api/v1/account/password', { method: 'POST', body: { current: $('#pwCur').value, next: $('#pwNew').value } }); toast('Password changed; other devices are signed out'); viewSettings(); } catch (e) { toast(e.message); }
	});
	$('#signOut')?.addEventListener('click', async () => { try { const r = await api('/auth/logout', { method: 'POST', body: {} }); location.href = r.to; } catch (e) { toast(e.message); } });
	$$('input[name=theme]').forEach((r) => r.addEventListener('change', () => { setTheme(r.value); toast('Saved'); }));
	if ($('#newTpl')) api('/api/v1/templates').then((t) => {
		const sel = $('#newTpl'); if (!sel) return;
		sel.insertAdjacentHTML('beforeend', t.items.map((x) => `<option value="${esc(x.path)}"${x.path === t.newNote ? ' selected' : ''}>${esc(x.path)}</option>`).join(''));
		sel.addEventListener('change', async () => { try { await api('/api/v1/prefs', { method: 'PUT', body: { newNoteTemplate: sel.value } }); toast('Saved'); } catch (e) { toast(e.message); } });
	}).catch(() => {});
	$$('input[name=edmode]').forEach((r) => r.addEventListener('change', async () => { try { await api('/api/v1/prefs', { method: 'PUT', body: { editor: r.value } }); me.editorMode = r.value; toast('Saved'); } catch (e) { toast(e.message); } }));
	$('#obsTypes')?.addEventListener('change', async (e) => { try { await api('/api/v1/prefs', { method: 'PUT', body: { obsidianTypes: e.target.checked } }); toast('Saved'); } catch (err) { toast(err.message); } });
	$$('input[name=lbr]').forEach((r) => r.addEventListener('change', async () => { try { await api('/api/v1/prefs', { method: 'PUT', body: { lineBreaks: r.value } }); toast('Saved'); } catch (e) { toast(e.message); } }));
	$('#aiPrefs')?.addEventListener('input', (e) => { $('#aiPrefsCount').textContent = e.target.value.length; });
	$('#aiPrefsSave')?.addEventListener('click', async () => {
		try { const r = await api('/api/v1/ai-preferences', { method: 'PUT', body: { text: $('#aiPrefs').value, mode: 'replace' } }); $('#aiPrefsInfo').innerHTML = `Last changed ${fmtDate(r.updated)} by you · <span id="aiPrefsCount">${r.text.length}</span> / 8000`; toast('AI preferences saved'); } catch (e) { toast(e.message); }
	});
	$('#savePrefs')?.addEventListener('click', async () => {
		const sections = {}; $$('select[data-sec]').forEach((s) => { sections[s.dataset.sec] = s.value; });
		try { await api('/api/v1/prefs', { method: 'PUT', body: { sections, sectionDefault: $('#secDefault').value, personalLinks: $('input[name=plinks]:checked').value } }); toast('Personal settings saved'); renderSide(); } catch (e) { toast(e.message); }
	});
	$$('[data-revoke]').forEach((b) => b.addEventListener('click', async () => {
		if (!(await confirmDialog('Revoke this token?', 'Anything using it stops working straight away.', [{ label: 'Cancel', value: false }, { label: 'Revoke', value: true, primary: true }]))) return;
		await api('/api/v1/tokens/revoke', { method: 'POST', body: { id: b.dataset.revoke } }); toast('Revoked'); viewSettings();
	}));
	$('#tkMake')?.addEventListener('click', async () => {
		const read = $('#tkRead').value.split(',').map((x) => x.trim()).filter(Boolean);
		try {
			const t = await api('/api/v1/tokens', { method: 'POST', body: { name: $('#tkName').value.trim() || 'agent', read: read.length ? read : [''], personal: $('#tkPersonal')?.checked ? me.personalRoots : [], write: $('#tkWrite')?.checked ? (read.length ? read : ['']) : [], days: Number($('#tkDays').value) } });
			$('#tkOut').innerHTML = `<p class="help">Copy this now; it is not shown again.</p><div class="secret-box" id="tkSecret">${esc(t.token)}</div><div class="row"><button class="btn small" id="tkCopy">${icon('copy')} Copy</button></div>`;
			$('#tkCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(t.token); toast('Copied'); } catch { toast('Select the text and copy it'); } });
		} catch (e) { toast(e.message); }
	});
}

// ---- Quick switcher (Ctrl/Cmd K) ----
function openSwitcher() {
	if ($('.modal .sw-input')) return;
	const m = openModal(`<div class="sw-input">${icon('search')}<input type="search" id="swq" placeholder="Jump to a note, or search everything" aria-label="Find a note" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="swl" enterkeyhint="go"><button class="icon-btn" id="swx" aria-label="Close">${icon('close')}</button></div><ul class="sw-list" id="swl" role="listbox"></ul><div class="sw-foot"><span><kbd>&uarr;</kbd> <kbd>&darr;</kbd> choose</span><span><kbd>Enter</kbd> open</span><span><kbd>Ctrl</kbd> <kbd>Enter</kbd> search everywhere</span><span><kbd>Shift</kbd> <kbd>Enter</kbd> create</span><span><kbd>&gt;</kbd> commands</span><span><kbd>Esc</kbd> close</span></div>`, { label: 'Find a note' });
	const q = $('#swq', m.box), list = $('#swl', m.box);
	let items = [], sel = 0, t = 0, seq = 0;
	const draw = () => {
		const val = q.value.trim();
		list.innerHTML = items.map((e, i) => `<li><a href="${noteUrl(e.path)}" role="option" aria-selected="${i === sel}" class="${e.locked ? 'lk' : ''}">${icon(e.locked ? 'lock' : e.kind === 'file' ? 'file' : 'note')}<span>${esc(e.title)}</span><span class="p">${esc(e.path)}</span></a></li>`).join('')
			+ (val ? `<li><a href="/search?q=${encodeURIComponent(val)}" role="option" aria-selected="${sel === items.length}">${icon('search')}<span>Search everywhere for "${esc(val)}"</span></a></li>` : '');
		list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
	};
	const load = () => { clearTimeout(t); t = setTimeout(async () => { const my = ++seq; const r = await api('/api/v1/switch?q=' + encodeURIComponent(q.value)); if (my !== seq) return; items = r.items; sel = 0; draw(); }, 90); };
	q.addEventListener('input', () => { if (q.value.startsWith('>')) { m.close(); openPalette(q.value.slice(1)); return; } load(); });
	q.addEventListener('keydown', (e) => {
		const max = items.length + (q.value.trim() ? 1 : 0);
		if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(1, max); draw(); }
		if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + max) % Math.max(1, max); draw(); }
		if (e.key === 'Enter') {
			e.preventDefault();
			const val = q.value.trim();
			if (e.shiftKey && val) {
				// Shift+Enter: open the note with exactly this name, or start it.
				const hit = items.find((x) => x.title.toLowerCase() === val.toLowerCase() || x.path.split('/').pop().replace(/\.md$/i, '').toLowerCase() === val.toLowerCase());
				m.close(); navigate(hit ? noteUrl(hit.path) : '/new?title=' + encodeURIComponent(val)); return;
			}
			const to = (e.ctrlKey || e.metaKey) || sel >= items.length ? (val ? '/search?q=' + encodeURIComponent(val) : null) : noteUrl(items[sel].path);
			if (to) { m.close(); navigate(to); }
		}
	});
	list.addEventListener('click', (e) => { if (e.target.closest('a')) m.close(); });
	$('#swx', m.box).addEventListener('click', () => m.close());
	q.focus(); load();
}
// ---- Commands: one list shared by the palette (Ctrl P), the hotkey sheet (?) and the editor's slash menu ----
const onNote = () => location.pathname.startsWith('/n/') && !!$('#noteBody');
const COMMANDS = [
	{ id: 'switch', name: 'Find or open a note', keys: 'Ctrl K', run: () => openSwitcher() },
	{ id: 'new', name: 'New note', when: () => me?.editor, run: () => navigate('/new') },
	{ id: 'today', name: "Open today's note", keys: '', run: () => navigate('/today') },
	{ id: 'random', name: 'Open a random note', run: () => navigate('/random') },
	{ id: 'search', name: 'Search everywhere', run: () => navigate('/search') },
	{ id: 'edit', name: 'Edit this note', keys: 'E', when: () => onNote() && !!$('a[href^="/edit/"]', main), run: () => navigate($('a[href^="/edit/"]', main).getAttribute('href')) },
	{ id: 'history', name: 'History of this note', when: () => onNote() && !!$('a[href^="/history/"]', main), run: () => navigate($('a[href^="/history/"]', main).getAttribute('href')) },
	{ id: 'copy', name: 'Copy the link to this note', when: onNote, run: async () => { try { await navigator.clipboard.writeText(location.origin + location.pathname); toast('Link copied'); } catch { toast(location.href); } } },
	{ id: 'outline', name: 'Go to a heading in this note', when: () => onNote() && $$('#noteBody h1, #noteBody h2, #noteBody h3').length > 0, run: () => openPalette('', headingCommands()) },
	{ id: 'local-graph', name: 'Show links around this note', when: onNote, run: () => $('#miniGraph')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) },
	{ id: 'save', name: 'Save', keys: 'Ctrl S', when: () => !!editorApi, run: () => editorApi.save() },
	{ id: 'template', name: 'Insert template', when: () => !!editorApi, run: () => editorApi.insertTemplate() },
	{ id: 'attach', name: 'Attach a file', when: () => !!editorApi, run: () => editorApi.attach() },
	{ id: 'record', name: 'Record audio', when: () => !!editorApi, run: () => editorApi.record() },
	{ id: 'graph', name: 'Open the link graph', run: () => navigate('/graph') },
	{ id: 'local-graph-page', name: 'Open local graph (depth 2)', when: onNote, run: () => navigate(`/graph?path=${encodeURIComponent(current.path)}&depth=2`) },
	{ id: 'tasks', name: 'Tasks across all notes', run: () => navigate('/tasks') },
	{ id: 'calendar', name: 'Calendar (daily notes)', run: () => navigate('/calendar') },
	{ id: 'bookmark', name: 'Bookmark this note', when: onNote, run: () => bmToggle({ type: 'note', path: current.path }).then(() => render()) },
	{ id: 'bookmarks', name: 'Show bookmarks', run: () => { sideTab = 'bookmarks'; store.set('tab', sideTab); renderSide(); if (narrow()) drawer(true); } },
	{ id: 'tags', name: 'Browse tags', run: () => navigate('/tags') },
	{ id: 'recent', name: 'Recently changed notes', run: () => navigate('/recent') },
	{ id: 'trash', name: 'Trash (recently deleted)', run: () => navigate('/trash') },
	{ id: 'theme', name: 'Switch light or dark', run: () => $('#themeBtn').click() },
	{ id: 'settings', name: 'Settings', run: () => navigate('/settings') },
	{ id: 'chats', name: 'Chats (imported from ChatGPT or Claude)', when: () => !!me?.chats, run: () => navigate('/chats') },
	{ id: 'hotkeys', name: 'Keyboard shortcuts', keys: '?', run: () => showHotkeys() },
];
function headingCommands() {
	return $$('#noteBody h1[id], #noteBody h2[id], #noteBody h3[id], #noteBody h4[id]').map((h) => ({ id: 'h:' + h.id, name: h.textContent, keys: h.tagName, run: () => { history.replaceState({}, '', '#' + h.id); h.scrollIntoView(); } }));
}
function openPalette(initial = '', list = null) {
	if ($('.modal .pal-input')) return;
	const recent = store.get('cmdRecent', []);
	const all = () => (list || COMMANDS.filter((c) => !c.when || c.when())).slice().sort((a, b) => { const ra = recent.indexOf(a.id), rb = recent.indexOf(b.id); return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb); });
	const m = openModal(`<div class="sw-input pal-input">${icon('search')}<input type="search" id="palq" placeholder="${list ? 'Go to a heading' : 'Type a command'}" aria-label="Command" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="pall" enterkeyhint="go"><button class="icon-btn" id="palx" aria-label="Close">${icon('close')}</button></div><ul class="sw-list pal-list" id="pall" role="listbox"></ul><div class="sw-foot"><span><kbd>&uarr;</kbd> <kbd>&darr;</kbd> choose</span><span><kbd>Enter</kbd> run</span><span><kbd>Esc</kbd> close</span></div>`, { cls: 'palette', label: 'Commands' });
	const q = $('#palq', m.box), ul = $('#pall', m.box);
	let items = [], sel = 0;
	const draw = () => {
		const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
		items = all().filter((c) => words.every((w) => c.name.toLowerCase().includes(w) || c.id.includes(w)));
		sel = Math.min(sel, Math.max(0, items.length - 1));
		ul.innerHTML = items.map((c, i) => `<li><button type="button" role="option" aria-selected="${i === sel}" data-i="${i}"><span>${esc(c.name)}</span>${c.keys ? `<kbd>${esc(c.keys)}</kbd>` : ''}</button></li>`).join('') || '<li class="muted pad">No matching command.</li>';
		ul.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
	};
	const runIt = (c) => { if (!c) return; m.close(); if (!list) store.set('cmdRecent', [c.id, ...recent.filter((x) => x !== c.id)].slice(0, 8)); c.run(); };
	q.value = initial; draw();
	q.addEventListener('input', () => { sel = 0; draw(); });
	q.addEventListener('keydown', (e) => {
		if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(1, items.length); draw(); }
		if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % Math.max(1, items.length); draw(); }
		if (e.key === 'Enter') { e.preventDefault(); runIt(items[sel]); }
	});
	ul.addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (b) runIt(items[Number(b.dataset.i)]); });
	$('#palx', m.box).addEventListener('click', () => m.close());
	q.focus();
}
function showHotkeys() {
	const rows = [[['Ctrl K', 'Ctrl O', '/'], 'Find or open a note'], [['Ctrl P'], 'Commands'], [['?'], 'This list'], [['N'], 'New note'], [['E'], 'Edit the note you are reading'],
		[['Shift Enter'], 'In Find: create the note you typed'], [['Ctrl Enter'], 'In Find: search everywhere'], [['>'], 'In Find: switch to commands'],
		[['Ctrl S'], 'Editor: save and show the note (notes also save themselves as you type)'], [['Ctrl B', 'Ctrl I'], 'Editor: bold, italic'], [['/'], 'Editor, at the start of a line: insert menu'], [['[['], 'Editor: link to a note'], [['Esc'], 'Close a dialog or menu']];
	const m = openModal(`<h2>Keyboard shortcuts</h2><table class="keys"><tbody>${rows.map(([k, d]) => `<tr><td>${k.map((x) => `<kbd>${esc(x)}</kbd>`).join(' ')}</td><td>${esc(d)}</td></tr>`).join('')}</tbody></table><div class="actions mt"><button class="btn primary" id="hkC">Close</button></div>`, { cls: 'dialog hotkeys', label: 'Keyboard shortcuts' });
	$('#hkC', m.box).addEventListener('click', () => m.close()); $('#hkC', m.box).focus();
}
$('#cmdBtn')?.addEventListener('click', () => openPalette());
$('#switchBtn').addEventListener('click', openSwitcher);
document.addEventListener('keydown', (e) => {
	const ae = document.activeElement?.shadowRoot?.activeElement || document.activeElement;
	const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(ae?.tagName) || ae?.isContentEditable || !!e.composedPath?.().some((x) => x.isContentEditable);
	if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'o')) { e.preventDefault(); if (!$('.modal-back')) openSwitcher(); return; }
	if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); if (!$('.modal-back')) openPalette(); return; }
	if (typing || e.ctrlKey || e.metaKey || e.altKey || $('.modal-back')) return;
	if (e.key === '/') { e.preventDefault(); openSwitcher(); }
	if (e.key === '?') { e.preventDefault(); showHotkeys(); }
	if (e.key === 'n' && me?.editor) { e.preventDefault(); navigate('/new' + (location.pathname.startsWith('/f/') ? '?dir=' + encodeURIComponent(decodePath(location.pathname.slice(3))) : '')); }
	if (e.key === 'e' && location.pathname.startsWith('/n/')) { const a = $('a[href^="/edit/"]', main); if (a) { e.preventDefault(); navigate(a.getAttribute('href')); } }
});

// ---- "has been updated" pop-up ----
const upd = { seen: '', since: 0, snoozeUntil: 0, open: false };
async function checkVersion() {
	try {
		const r = await fetch('/api/ui-version', { cache: 'no-store', credentials: 'same-origin' });
		if (!r.ok) return;
		const { version } = await r.json();
		if (!version || version === VERSION) { upd.seen = ''; return; }
		if (version !== upd.seen) { upd.seen = version; upd.since = Date.now(); setTimeout(checkVersion, 46000); return; }
		if (Date.now() - upd.since >= 45000 && Date.now() >= upd.snoozeUntil && !upd.open) showUpdate();
	} catch { /* offline */ }
}
function showUpdate() {
	upd.open = true;
	const m = openModal(`<h2 id="updT">dnaie_md has been updated</h2><p>Refresh to get the latest version. Anything you've typed is kept.</p><div class="actions"><button class="btn" id="updLater">Later</button><button class="btn primary" id="updNow">Refresh now</button></div>`,
		{ cls: 'dialog', label: 'dnaie_md has been updated', role: 'alertdialog', onClose: (why) => { upd.open = false; if (why !== 'refresh') upd.snoozeUntil = Date.now() + 10 * 60000; } });
	$('#updLater', m.box).addEventListener('click', () => m.close('later'));
	$('#updNow', m.box).addEventListener('click', () => {
		const ta = $('#edText');
		if (ta) store.set('draft:' + (current.path || 'new'), { content: ta.value, at: Date.now() });
		window.onbeforeunload = null; m.close('refresh'); location.reload();
	});
	$('#updNow', m.box).focus();
}
setInterval(checkVersion, 120000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { checkVersion(); refreshRecentList(); } });
// The home page's "Recently changed" list follows saves made elsewhere (other tabs, people, agents, syncs).
async function refreshRecentList() {
	const ul = document.getElementById('homeRecent');
	if (!ul || document.visibilityState !== 'visible') return;
	try { const { items } = await api('/api/v1/recent?limit=12'); const html = items.map((e) => resultRow(e)).join('') || '<li class="empty">Nothing yet.</li>'; if (document.getElementById('homeRecent') === ul && ul.dataset.h !== html) { ul.innerHTML = html; ul.dataset.h = html; } } catch { /* next time */ }
}
setInterval(refreshRecentList, 60000);
window.addEventListener('focus', checkVersion);

// ---- Workspaces (hosted): a person can own one and be a member of shared ones ----
async function switchTo(ws) {
	try { const r = await api('/api/hosted/switch', { method: 'POST', body: { ws } }); location.href = r.to || '/'; } catch (e) { toast(e.message); }
}
function workspaceSwitch(h) {
	if (!h || !h.workspaces || h.workspaces.length < 2 || $('#wsSel')) return;
	const box = document.createElement('div'); box.className = 'ws-switch';
	box.innerHTML = `<select id="wsSel" aria-label="Workspace">${h.workspaces.map((w) => `<option value="${esc(w.id)}" ${w.id === h.workspace ? 'selected' : ''}>${esc(w.name)}${w.role === 'member' ? ' (shared)' : ''}</option>`).join('')}</select>`;
	$('#sidebar')?.prepend(box);
	$('#wsSel').addEventListener('change', (e) => switchTo(e.target.value));
}
const RULE_LABEL = { write: 'Can edit', read: 'Can read', hidden: 'Hidden' };
const SHARING_HELP = `<div class="share-help"><div><b>${icon('users')} Team folders</b><span>Everyone you invite sees these, with their role: <em>Can edit</em> (read, add and change notes) or <em>Can read</em> (read and search only).</span></div>
	<div><b>${icon('lock')} Only me</b><span>Folders you mark private are invisible to everyone else: not in their file list, search, links, history or exports.</span></div>
	<div><b>${icon('sparkle')} Your AI</b><span>An AI app or agent connected by someone gets exactly that person's access, never more.</span></div></div>`;
// ---- Invite links (hosted, owner) ----
async function invitesUi() {
	const list = $('#invList');
	const draw = async () => {
		let r; try { r = await api('/api/hosted/invites'); } catch (e) { list.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
		list.innerHTML = r.invites.length ? `<ul class="plain-list inv-list">${r.invites.map((i) => `<li><span><strong>${i.role === 'edit' ? 'Can edit' : 'Can read'}</strong> link · used ${i.uses} of ${i.maxUses} · expires ${fmtDate(i.expires)}</span> <button class="btn small" data-invrev="${esc(i.id)}">Withdraw</button></li>`).join('')}</ul>` : '';
		$$('[data-invrev]', list).forEach((b) => b.addEventListener('click', async () => { try { await api('/api/hosted/invites/revoke', { method: 'POST', body: { id: b.dataset.invrev } }); toast('Link withdrawn'); draw(); } catch (e) { toast(e.message); } }));
	};
	draw();
	$('#invNew').addEventListener('click', () => {
		const m = openModal(`<h2>Invite people</h2>
			<fieldset class="radios"><legend>What can they do?</legend>
			<label class="radio"><input type="radio" name="invRole" value="edit" checked> <span><strong>Can edit</strong><br><small class="muted">Read, add and change notes in the team folders.</small></span></label>
			<label class="radio"><input type="radio" name="invRole" value="read"> <span><strong>Can read</strong><br><small class="muted">Read and search the team folders; no changes.</small></span></label></fieldset>
			<p class="help">Folders you mark <strong>Only me</strong> stay invisible either way. You can change someone's role, or remove them, any time.</p>
			<div class="row"><label>Link works for <select id="invDays"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select></label>
			<label>for <select id="invUses"><option value="1">1 person</option><option value="10" selected>up to 10 people</option><option value="50">up to 50 people</option></select></label></div>
			<div id="invOut"></div>
			<div class="actions"><button class="btn" id="invC">Close</button><button class="btn primary" id="invMake">Make the link</button></div>`, { cls: 'dialog', label: 'Invite people' });
		$('#invC', m.box).addEventListener('click', () => m.close());
		$('#invMake', m.box).addEventListener('click', async () => {
			try {
				const r = await api('/api/hosted/invites', { method: 'POST', body: { role: $('input[name=invRole]:checked', m.box).value, days: Number($('#invDays', m.box).value), maxUses: Number($('#invUses', m.box).value) } });
				$('#invOut', m.box).innerHTML = `<p class="help">Send this link to the people you want. It is shown only now.</p><div class="secret-box" id="invUrl">${esc(r.url)}</div><div class="row"><button class="btn small" id="invCopy">${icon('copy')} Copy link</button>${navigator.share ? ` <button class="btn small" id="invShare">Share…</button>` : ''}</div>`;
				$('#invMake', m.box).remove();
				$('#invCopy', m.box).addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.url); toast('Copied'); } catch { toast('Select the link and copy it'); } });
				$('#invShare', m.box)?.addEventListener('click', () => navigator.share({ title: 'Join my dnaie_md workspace', text: 'Notes for you, your AI and your team.', url: r.url }).catch(() => {}));
				draw();
			} catch (e) { toast(e.message); }
		});
	});
}
// ---- Team folders vs Only me (owner) ----
async function folderPrivacy() {
	const box = $('#folderPrivacy');
	let r; try { r = await api('/api/v1/private-folders'); } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
	const priv = new Set(r.folders);
	const all = [...new Set([...r.tops, ...r.folders.filter((f) => !f.includes('/'))])].sort((a, b) => a.localeCompare(b));
	box.innerHTML = `<p class="help">Top-level folders. <strong>Team</strong>: people in this workspace see it (with their role). <strong>Only me</strong>: just you. New notes in a private folder stay private.</p>
		${all.length ? `<div class="table-wrap"><table class="fp-table"><thead><tr><th>Folder</th><th>Who can see it</th></tr></thead><tbody>${all.map((f) => `<tr><td>${icon('folder')} ${esc(f)}/</td><td><div class="seg" role="radiogroup" aria-label="Who can see ${esc(f)}"><label><input type="radio" name="fp-${esc(f)}" data-fp="${esc(f)}" value="team" ${priv.has(f) ? '' : 'checked'}> Team</label><label><input type="radio" name="fp-${esc(f)}" data-fp="${esc(f)}" value="me" ${priv.has(f) ? 'checked' : ''}> ${icon('lock')} Only me</label></div></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No folders yet.</p>'}
		<div class="row"><input id="fpNew" placeholder="New private folder, e.g. Private" aria-label="New private folder name"><button class="btn small" id="fpAdd">Make a private folder</button></div>`;
	const save = async (list) => { try { const x = await api('/api/v1/private-folders', { method: 'PUT', body: { folders: list } }); me.privateFolders = x.folders; toast('Saved'); renderSide(); folderPrivacy(); } catch (e) { toast(e.message); } };
	$$('input[data-fp]', box).forEach((x) => x.addEventListener('change', () => { const set = new Set(priv); if (x.value === 'me') set.add(x.dataset.fp); else set.delete(x.dataset.fp); save([...set]); }));
	$('#fpAdd', box).addEventListener('click', async () => {
		const n = safeName($('#fpNew', box).value); if (!n) { $('#fpNew', box).focus(); return; }
		try { await api('/api/v1/note', { method: 'PUT', body: { path: `${n}/Read me.md`, content: `# ${n}\n\nOnly you can see this folder. Notes you put here stay private.\n` } }); } catch (e) { if (e.status !== 409) { toast(e.message); return; } }
		save([...priv, n]);
	});
}
async function membersSection(host) {
	const box = $('#membersBox'); if (!box) return;
	let m; try { m = await api('/api/hosted/members'); } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
	// A folder without its own rule follows "everything else"; the select shows what applies.
	const sel = (uid, folder, val, label) => `<select data-mrule="${esc(uid)}" data-folder="${esc(folder)}" aria-label="${esc(label)}">${Object.entries(RULE_LABEL).map(([k, l]) => `<option value="${k}" ${val === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
	const roleOf = (r) => (!Object.keys(r.rules || {}).length ? (r.def === 'write' ? 'edit' : r.def === 'read' ? 'read' : 'custom') : 'custom');
	box.innerHTML = `${m.members.length ? m.members.map((p) => `<div class="member" data-uid="${esc(p.uid)}"><h3 class="sub-h">${esc(p.name || p.username || p.uid)} <small class="muted">${p.seen ? 'last here ' + fmtDate(p.seen) : 'not here yet'}</small></h3>
		<div class="row"><label>Role <select data-mrole="${esc(p.uid)}" aria-label="Role of ${esc(p.name || p.uid)}"><option value="edit" ${roleOf(p.rules) === 'edit' ? 'selected' : ''}>Can edit</option><option value="read" ${roleOf(p.rules) === 'read' ? 'selected' : ''}>Can read</option><option value="custom" ${roleOf(p.rules) === 'custom' ? 'selected' : ''}>Folder by folder…</option></select></label> <button class="btn small danger" data-mremove="${esc(p.uid)}">Remove</button></div>
		<details class="mfold" ${roleOf(p.rules) === 'custom' ? 'open' : ''}><summary>Folder by folder</summary>
		<div class="table-wrap"><table><thead><tr><th>Folder</th><th>They can</th></tr></thead><tbody>
		${m.folders.map((f) => `<tr><td>${esc(f)}/</td><td>${sel(p.uid, f, p.rules.rules[f] || p.rules.def, 'Access to ' + f + ' for ' + (p.name || p.uid))}</td></tr>`).join('')}
		<tr><td><em>Everything else</em> (new folders, notes at the top)</td><td>${sel(p.uid, '', p.rules.def, 'Access to everything else for ' + (p.name || p.uid))}</td></tr>
		</tbody></table></div>
		<div class="row"><button class="btn small" data-msave="${esc(p.uid)}">Save</button></div></details><p class="help muted">${esc(p.uid)}</p></div>`).join('') : '<p class="muted">Nobody else yet. Invite people with a link above.</p>'}
		<details class="add-direct"><summary>Add someone who already has an account</summary><div class="row"><input type="text" id="mAcct" class="grow" placeholder="Their dnaie_md user name, email or account ID (like https://example.com#12)" aria-label="Account"><button class="btn" id="mAdd">Add</button></div>
		<p class="help">They join as <em>Can read</em>; change it above. Folder by folder: Hidden folders do not exist for them (file list, search, links, history, exports, their AI agents).</p></details>`;
	$$('[data-msave]', box).forEach((b) => b.addEventListener('click', async () => {
		const uid = b.dataset.msave, rules = { rules: {}, def: 'read' };
		$$(`select[data-mrule="${CSS.escape(uid)}"]`, box).forEach((x) => { if (x.dataset.folder) rules.rules[x.dataset.folder] = x.value; else rules.def = x.value; });
		const own = {}; for (const [k, v] of Object.entries(rules.rules)) if (v !== rules.def) own[k] = v;
		rules.rules = own;
		try { await api('/api/hosted/members/rules', { method: 'POST', body: { uid, rules } }); toast('Saved'); } catch (e) { toast(e.message); }
	}));
	$$('select[data-mrole]', box).forEach((x) => x.addEventListener('change', async () => {
		if (x.value === 'custom') { x.closest('.member').querySelector('details.mfold').open = true; return; }
		try { await api('/api/hosted/members/rules', { method: 'POST', body: { uid: x.dataset.mrole, rules: { rules: {}, def: x.value === 'edit' ? 'write' : 'read' } } }); toast('Saved'); membersSection(host); } catch (e) { toast(e.message); }
	}));
	$$('[data-mremove]', box).forEach((b) => b.addEventListener('click', async () => {
		if (!(await confirmDialog('Remove this person?', 'They lose access to this workspace straight away, and so do their agents and apps here.', [{ label: 'Cancel', value: false }, { label: 'Remove', value: true, primary: true }]))) return;
		try { await api('/api/hosted/members/remove', { method: 'POST', body: { uid: b.dataset.mremove } }); toast('Removed'); membersSection(host); } catch (e) { toast(e.message); }
	}));
	$('#mAdd', box).addEventListener('click', async () => {
		try { await api('/api/hosted/members/add', { method: 'POST', body: { account: $('#mAcct', box).value.trim() } }); toast('Added'); membersSection(host); } catch (e) { toast(e.message); }
	});
}

// A light, dismissable nudge while the hub username is still a random default (never blocks anything).
function usernameHint(h) {
	let off = false; try { off = !!localStorage.getItem('md_un_hint_off'); } catch { /* private mode */ }
	if (!h || !h.usernameDefault || !h.username || off || $('.hint-banner')) return;
	const b = document.createElement('div'); b.className = 'hint-banner'; b.setAttribute('role', 'status');
	b.innerHTML = `<span>You're <strong>${esc(h.username)}</strong>. ${h.accountUrl ? `<a href="${esc(h.accountUrl)}" rel="noopener">Pick your own username →</a>` : 'Pick your own username in your account →'}</span><button type="button" class="btn small" aria-label="Dismiss">×</button>`;
	b.querySelector('button').addEventListener('click', () => { b.remove(); try { localStorage.setItem('md_un_hint_off', '1'); } catch { /* fine */ } });
	document.body.prepend(b);
}

// ---- Start ----
(async function start() {
	try { me = await api('/api/v1/me'); } catch (e) { if (e.message !== 'Signed out') main.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
	$('#chatsTab').hidden = !me.chats; if (!me.chats && sideTab === 'chats') sideTab = 'files';
	if (!me.editor) $('#newBtn')?.remove();
	if (me.exposed) {
		const b = document.createElement('div'); b.className = 'warn-banner'; b.setAttribute('role', 'alert');
		b.innerHTML = '<strong>No sign-in, and this page was opened from another computer.</strong> Anyone who can reach this address can read and change your notes. Keep it to this computer, or switch to accounts with passwords (Settings).';
		document.body.prepend(b);
	}
	renderSide();
	render();
	if (me.hosted) api('/api/hosted/me').then((h) => { workspaceSwitch(h); usernameHint(h); }).catch(() => {});
	if (new URLSearchParams(location.search).get('welcome')) { history.replaceState(null, '', location.pathname); toast('All set. This install is yours.'); }
	checkVersion();
})();
// Mermaid diagrams follow the theme.
window.addEventListener('themechange', () => { if (mmReady) renderMermaid(document); });
