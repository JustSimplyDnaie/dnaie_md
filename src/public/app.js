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
let current = { path: '' };

function fmtDate(ms) {
	if (!ms) return '';
	const d = new Date(ms), now = Date.now();
	const diff = (now - ms) / 1000;
	if (diff < 60) return 'just now';
	if (diff < 3600) return Math.floor(diff / 60) + ' min ago';
	if (diff < 86400 && d.getDate() === new Date().getDate()) return 'today ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
	return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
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
function effectiveDark() {
	const t = document.documentElement.dataset.theme;
	return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
}
function setTheme(t) {
	if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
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

const typeIcon = (t) => ({ dir: 'folder', section: 'section', note: 'note', text: 'note', file: 'file', locked: 'lock' }[t] || 'file');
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
			return `<li><button class="t-row" data-dir="${esc(it.path)}" aria-expanded="${open}" ${it.hiddenInside ? 'disabled' : ''}>${icon('chev', 'chev')}${icon(typeIcon(it.type), 'ico')}<span class="name">${name}</span>${count}</button>${kids}</li>`;
		}
		const cls = it.type === 'locked' ? 'locked' : it.type === 'file' ? 'file' : '';
		const title = it.type === 'locked' ? 'Locked: metadata only' : it.type === 'file' ? 'Listed only (not copied)' : it.title;
		return `<li><a class="t-row ${cls}" href="${noteUrl(it.path)}" data-path="${esc(it.path)}" title="${esc(title)}"><span class="chev"></span>${icon(typeIcon(it.type), 'ico')}<span class="name">${name}</span></a></li>`;
	}));
	if (items.length > LIMIT) rows.push(`<li class="t-more"><a href="${folderUrl(dir)}">${items.length - LIMIT} more…</a></li>`);
	return rows.join('');
}
async function renderSide() {
	$$('.side-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === sideTab)));
	const body = $('#sideBody');
	try {
		if (sideTab === 'files') {
			body.innerHTML = `<ul class="tree">${await treeHtml('')}</ul>`;
		} else if (sideTab === 'recent') {
			const { items } = await api('/api/v1/recent?limit=40');
			body.innerHTML = `<ul class="side-list">${items.map((e) => `<li><a href="${noteUrl(e.path)}">${esc(e.title)}<small>${esc(e.path)} · ${fmtDate(e.mtime)}</small></a></li>`).join('')}</ul>`;
		} else {
			const { tags } = await api('/api/v1/tags');
			body.innerHTML = tags.length ? `<ul class="side-list">${tags.slice(0, 300).map((t) => `<li><a href="/tags/${enc(t.tag)}">#${esc(t.tag)} <small>${t.count} note${t.count === 1 ? '' : 's'}</small></a></li>`).join('')}</ul>` : '<p class="muted pad">No tags yet.</p>';
		}
		markActive();
	} catch (e) { body.innerHTML = `<p class="err pad">${esc(e.message)}</p>`; }
}
$('#sideBody').addEventListener('click', async (e) => {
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
	const path = location.pathname;
	current = { path: '' };
	stopGraphs();
	if (narrow()) drawer(false);
	for (const [re, fn] of routes) {
		const m = re.exec(path);
		if (m) {
			main.innerHTML = '<div class="loading">Loading…</div>';
			try { await fn(m); } catch (e) { if (e.message !== 'Signed out') main.innerHTML = `<h1 class="page-title">${e.status === 404 ? 'Not found' : 'Something went wrong'}</h1><p class="muted">${esc(e.status === 404 ? 'There is no note here, or it is not shared with you.' : e.message)}</p><p><a class="btn" href="/">Home</a></p>`; }
			if (!location.hash) window.scrollTo(0, 0); else document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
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
	const [recent, src, readme] = await Promise.all([
		api('/api/v1/recent?limit=12'),
		me.editor ? api('/api/v1/sources').catch(() => ({ sources: [] })) : { sources: [] },
		api('/api/v1/note?path=README.md').catch(() => null),
	]);
	const srcCards = src.sources.map((s) => `<a class="card" href="${folderUrl('Sources/' + s.id)}"><h3>${esc(s.id)}</h3><p>${s.ok === false ? `<span class="bad">Last sync failed</span> · last good ${fmtDate(Date.parse(s.lastOk)) || 'never'}` : `Synced ${fmtDate(Date.parse(s.scannedAt))}`}</p><p>${s.copied} docs · ${s.listed} listed · ${s.locked} locked</p></a>`).join('');
	main.innerHTML = `<div class="home-hero"><h1>${esc(me.name ? 'Hello, ' + me.name.split(' ')[0] : 'dnaie_md')}</h1><p>${esc(me.description || '')} Press <kbd>Ctrl</kbd> <kbd>K</kbd> to find anything.</p></div>
	<div class="row"><a class="btn primary" href="/new">${icon('plus')} New note</a> <a class="btn" href="/search">${icon('search')} Search</a> <a class="btn" href="/graph">${icon('graph')} Graph</a></div>
	<h2 class="section-title">Recently changed</h2>
	<ul class="results">${recent.items.map((e) => resultRow(e)).join('') || '<li class="empty">Nothing yet.</li>'}</ul>
	${srcCards ? `<h2 class="section-title">Sources</h2><div class="cards">${srcCards}</div>` : ''}
	${readme?.html ? `<h2 class="section-title">About this vault</h2><div class="prose">${readme.html}</div>` : ''}`;
}

async function viewFolder(dir) {
	current.path = '';
	const { items } = await api('/api/v1/tree?dir=' + encodeURIComponent(dir));
	document.title = dir.split('/').pop() + ' · dnaie_md';
	const ro = (me.readOnlyFolders || []).some((f) => dir === f || dir.startsWith(f + '/'));
	const canNew = me.editor && !ro;
	main.innerHTML = `${crumbs(dir, true)}<div class="note-head"><h1>${esc(dir.split('/').pop())}</h1>${canNew ? `<div class="note-tools"><a class="btn small" href="/new?dir=${encodeURIComponent(dir)}">${icon('plus')} New note here</a></div>` : ''}</div>
	<p class="meta-line">${items.length} item${items.length === 1 ? '' : 's'}${ro ? ' · copies from elsewhere, read-only here' : ''}</p>
	<ul class="results">${items.map((it) => {
		if (it.hiddenInside) return `<li><div class="r locked">${icon('lock')}<span class="t">${esc(it.name)}</span><span class="p">Private section: only its name is shared</span></div></li>`;
		if (it.type === 'dir' || it.type === 'section') return `<li><a class="r" href="${folderUrl(it.path)}">${icon(typeIcon(it.type))}<span class="t">${esc(it.name)}</span><span class="p">${it.namesOnly ? 'Private: section names only' : it.count + ' item' + (it.count === 1 ? '' : 's') + (it.mtime ? ' · ' + fmtDate(it.mtime) : '')}</span></a></li>`;
		return resultRow({ ...it, title: it.title || it.name });
	}).join('') || '<li class="empty">Empty folder.</li>'}</ul>`;
}

function lockedCard(n) {
	const isFile = n.kind === 'file';
	return `${crumbs(n.path)}<div class="lock-card">${icon(isFile ? 'file' : 'lock', 'big')}<h1>${esc(n.title)}</h1>
	<p>${isFile ? 'Listed only: this file is not copied into the vault (binary, code or too big).' : '<strong>Locked. Not viewable here.</strong> This item may hold keys, passwords, backups or transcripts, so only its name and size are recorded. Its contents are never copied, indexed or served.'}</p>
	<dl><dt>Path</dt><dd>${esc(n.path)}</dd>${n.origin ? `<dt>Source</dt><dd>${esc(n.origin)}</dd>` : ''}<dt>${n.isDir ? 'Total size' : 'Size'}</dt><dd>${fmtSize(n.size)}</dd>${n.count ? `<dt>Files</dt><dd>${n.count}</dd>` : ''}<dt>Modified</dt><dd>${n.mtime ? new Date(n.mtime).toLocaleString('en-GB') : 'unknown'}</dd></dl></div>`;
}

async function viewNote(p) {
	current.path = p;
	const n = await api('/api/v1/note?path=' + encodeURIComponent(p));
	document.title = n.title + ' · dnaie_md';
	revealInTree(p);
	if (n.kind === 'locked' || n.kind === 'file') { main.innerHTML = lockedCard(n); return; }
	if (n.titleOnly) { main.innerHTML = `${crumbs(p)}<div class="lock-card">${icon('lock', 'big')}<h1>${esc(n.title)}</h1><p>The owner shares only the titles in this section, not the note itself.</p></div>`; return; }
	const visChip = n.visibility === 'personal' ? `<span class="chip" title="Personal: private to you">${icon('lock')} Personal${n.personal?.mode ? ' · team sees ' + ({ hidden: 'nothing', name: 'section name', titles: 'titles', team: 'everything', public: 'everything (public)' }[n.personal.mode]) : ''}</span>`
		: `<span class="chip ${n.visibility === 'public' ? 'ok' : ''}">${{ private: 'Private', team: 'Team', public: 'Public' }[n.visibility] || n.visibility}</span>`;
	const fm = n.fm && Object.keys(n.fm).length ? `<details class="props"><summary>Properties (${Object.keys(n.fm).length})</summary><dl>${Object.entries(n.fm).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</dd>`).join('')}</dl></details>` : '';
	const outline = (n.outline || []).filter((h) => h.level <= 4);
	const bl = n.backlinks || { items: [], privateCount: 0 };
	main.innerHTML = `<div class="note-wrap"><article>
		${crumbs(p)}
		<div class="note-head"><h1>${esc(n.title)}</h1><div class="note-tools">
			${n.editable ? `<a class="btn small" href="/edit/${enc(p)}" title="Edit (E)">${icon('edit')} Edit</a>` : ''}
			${me.history ? `<a class="btn small" href="/history/${enc(p)}">${icon('history')} History</a>` : ''}
			<button class="btn small" id="copyPath" title="Copy the path for an AI or a link">${icon('copy')} Copy</button>
		</div></div>
		<div class="meta-line">${visChip}${n.readOnly ? `<span class="chip" title="${esc(n.origin || '')}">Copy from ${esc(p.split('/')[1] || 'a source')}, read-only</span>` : ''}<span>Updated ${fmtDate(n.mtime)}</span><span>${fmtSize(n.size)}</span>${(n.tags || []).map((t) => `<a class="tag" href="/tags/${enc(t)}">#${esc(t)}</a>`).join(' ')}</div>
		${fm}
		<div class="prose" id="noteBody">${n.html}</div>
	</article>
	<aside class="note-side" aria-label="About this note">
		${outline.length > 1 ? `<section class="panel"><h2>On this page</h2><ul>${outline.map((h) => `<li><a class="lv${h.level}" href="#${esc(h.id)}">${esc(h.text)}</a></li>`).join('')}</ul></section>` : ''}
		<section class="panel"><h2>Backlinks (${bl.items.length + bl.privateCount})</h2><ul>${bl.items.map((b) => `<li><a href="${noteUrl(b.path)}">${esc(b.title)}<span class="snip">${esc(b.path)}</span></a></li>`).join('')}${bl.privateCount ? `<li class="private-stub">${bl.privateCount === 1 ? 'A private note' : bl.privateCount + ' private notes'} also link${bl.privateCount === 1 ? 's' : ''} here</li>` : ''}${!bl.items.length && !bl.privateCount ? '<li class="empty muted">No notes link here yet.</li>' : ''}</ul></section>
		<section class="panel" id="unlinkedPanel"><h2>Unlinked mentions</h2><ul><li class="empty muted">Looking…</li></ul></section>
		<section class="panel"><h2>Links</h2><canvas class="mini-graph" id="miniGraph" aria-label="Notes linked to and from this note"></canvas></section>
		${n.origin ? `<section class="panel"><h2>Source</h2><p class="muted">${esc(n.origin)}</p></section>` : ''}
	</aside></div>`;
	$('#copyPath').addEventListener('click', async () => {
		try { await navigator.clipboard.writeText(location.origin + '/api/v1/raw?path=' + encodeURIComponent(p)); toast('Raw markdown link copied'); } catch { toast(p); }
	});
	api('/api/v1/unlinked?path=' + encodeURIComponent(p)).then(({ items }) => {
		const ul = $('#unlinkedPanel ul'); if (!ul) return;
		ul.innerHTML = items.length ? items.map((u) => `<li><a href="${noteUrl(u.path)}">${esc(u.title)}<span class="snip">${u.snippet}</span></a></li>`).join('') : '<li class="empty muted">None found.</li>';
	}).catch(() => {});
	api('/api/v1/graph?depth=1&path=' + encodeURIComponent(p)).then((g) => { const c = $('#miniGraph'); if (c) forceGraph(c, g, { center: p, mini: true }); }).catch(() => {});
}

async function viewSearch() {
	const q = new URLSearchParams(location.search).get('q') || '';
	document.title = (q ? q + ' · ' : '') + 'Search · dnaie_md';
	main.innerHTML = `<h1 class="page-title">Search</h1><form class="search-box" role="search"><input type="search" name="q" value="${esc(q)}" placeholder="Words, &quot;a phrase&quot;, file names…" aria-label="Search the vault" autocomplete="off" enterkeyhint="search"><button class="btn primary">Search</button></form><div id="sr"></div>`;
	const form = $('form', main);
	form.addEventListener('submit', (e) => { e.preventDefault(); navigate('/search?q=' + encodeURIComponent(form.q.value.trim()), { replace: true }); });
	if (!q) { form.q.focus(); $('#sr').innerHTML = '<p class="muted">Search every note, doc and file name. Locked items are found by name only.</p>'; return; }
	let offset = 0;
	const sr = $('#sr');
	const more = async () => {
		const r = await api(`/api/v1/search?limit=30&offset=${offset}&q=${encodeURIComponent(q)}`);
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
	const nodes = data.nodes.map((n, i) => ({ ...n, x: Math.cos(i * 2.4) * (40 + i * 2), y: Math.sin(i * 2.4) * (40 + i * 2), vx: 0, vy: 0, deg: 0, color: PALETTE[groups.indexOf(n.group) % PALETTE.length] }));
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const links = data.links.map((l) => ({ s: byId.get(l.s), t: byId.get(l.t) })).filter((l) => l.s && l.t);
	links.forEach((l) => { l.s.deg++; l.t.deg++; });
	const c = byId.get(center); if (c) { c.x = 0; c.y = 0; }
	let alpha = 1, raf = 0, scale = mini ? 1 : 0.9, ox = 0, oy = 0, hover = null, drag = null, pan = null, stopped = false;
	let W = 0, H = 0, dpr = 1;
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
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, W, H);
		ctx.lineWidth = 1; ctx.strokeStyle = colLine; ctx.globalAlpha = 0.7;
		ctx.beginPath();
		for (const l of links) { const [x1, y1] = toScreen(l.s), [x2, y2] = toScreen(l.t); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); }
		ctx.stroke(); ctx.globalAlpha = 1;
		for (const n of nodes) {
			const [x, y] = toScreen(n);
			if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
			const r = (n.id === center ? 7 : 3 + Math.min(6, Math.sqrt(n.deg) * 1.4)) * Math.max(0.7, Math.min(1.6, scale));
			ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = n.color; ctx.fill();
			if (n === hover || n.id === center) { ctx.lineWidth = 2; ctx.strokeStyle = colText; ctx.stroke(); }
			const label = mini || n === hover || n.id === center || scale > 1.6 || (n.deg > 6 && scale > 0.6);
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
		canvas.setPointerCapture(ev.pointerId); moved = 0;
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
		if (n && moved < 4) navigate(noteUrl(n.id));
	});
	if (!mini) canvas.addEventListener('wheel', (ev) => { ev.preventDefault(); scale = Math.max(0.15, Math.min(5, scale * (ev.deltaY < 0 ? 1.12 : 0.89))); }, { passive: false });
	const ro = new ResizeObserver(resize); ro.observe(canvas);
	const onTheme = () => readColors();
	window.addEventListener('themechange', onTheme);
	const mq = matchMedia('(prefers-color-scheme: dark)'); mq.addEventListener('change', onTheme);
	resize(); loop();
	for (let i = 0; i < (mini ? 120 : 60); i++) tick();
	const g = { stop() { stopped = true; cancelAnimationFrame(raf); ro.disconnect(); window.removeEventListener('themechange', onTheme); mq.removeEventListener('change', onTheme); }, zoom(f) { scale = Math.max(0.15, Math.min(5, scale * f)); } };
	graphs.push(g);
	return g;
}
async function viewGraph() {
	document.title = 'Graph · dnaie_md';
	main.innerHTML = '<h1 class="page-title">Link graph</h1><div class="graph-legend" id="legend"></div><div class="graph-page"><canvas id="bigGraph" aria-label="Graph of linked notes. Tap a dot to open the note."></canvas></div><p class="row"><button class="btn small" id="zin">Zoom in</button> <button class="btn small" id="zout">Zoom out</button> <span class="muted">Drag to move, scroll or use the buttons to zoom, tap a dot to open it.</span></p>';
	const data = await api('/api/v1/graph');
	const g = forceGraph($('#bigGraph'), data, { onGroups: (gs) => { $('#legend').innerHTML = gs.map(([n, col]) => `<span><i data-c="${esc(col)}"></i>${esc(n)}</span>`).join('') + `<span>${data.nodes.length} notes · ${data.links.length} links</span>`; $$('#legend i').forEach((i) => { i.style.background = i.dataset.c; }); } });
	$('#zin').addEventListener('click', () => g.zoom(1.3)); $('#zout').addEventListener('click', () => g.zoom(0.77));
}

// ---- Editor ----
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
		content = title ? `# ${title}\n\n` : '';
	}
	const restore = sessionStorage.getItem('restore:' + p);
	if (restore !== null) { content = restore; sessionStorage.removeItem('restore:' + p); }
	const draftKey = 'draft:' + (p || 'new');
	const draft = store.get(draftKey);
	document.title = (p ? 'Edit ' + (n?.title || p) : 'New note') + ' · dnaie_md';
	main.innerHTML = `<div class="editor">
		${p ? crumbs(p) : ''}
		<div class="ed-path"><label for="edPath">${p ? 'File' : 'Save as (folder/name.md)'}</label><input id="edPath" value="${esc(path)}" ${p ? 'readonly' : ''} spellcheck="false" autocapitalize="off">${p ? '<button class="btn small" id="edMove">Move or rename</button>' : ''}</div>
		<div class="ed-bar" role="toolbar" aria-label="Formatting">
			<button class="fmt" data-f="b" title="Bold (Ctrl B)" aria-label="Bold">B</button>
			<button class="fmt" data-f="i" title="Italic (Ctrl I)" aria-label="Italic"><i>I</i></button>
			<button class="fmt" data-f="h" title="Heading" aria-label="Heading">H</button>
			<button class="fmt" data-f="w" title="Link to a note" aria-label="Link to a note">[[ ]]</button>
			<button class="fmt" data-f="t" title="Task" aria-label="Task">&#9744;</button>
			<button class="fmt" data-f="c" title="Code" aria-label="Code">&lt;/&gt;</button>
			<button class="fmt" data-f="q" title="Callout" aria-label="Callout">!</button>
			<button class="fmt" data-f="img" title="Add an image (or paste / drop one)" aria-label="Add an image">${icon('image')}</button><input type="file" id="edFile" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" hidden>
			<span class="sp"></span>
			<button class="btn small only-narrow" id="edPrev" aria-pressed="false">Preview</button>
			${p ? '<button class="btn small danger" id="edDel">Delete</button>' : ''}
			<a class="btn small" href="${p ? noteUrl(p) : '/'}" id="edCancel">Cancel</a>
			<button class="btn small primary" id="edSave" title="Save (Ctrl S)">Save</button>
		</div>
		<div class="ed-status" id="edStatus" role="status"></div>
		<div class="ed-panes" id="edPanes"><textarea class="ed-text" id="edText" spellcheck="true" aria-label="Markdown">${esc(content)}</textarea><div class="ed-preview prose" id="edPreview" aria-label="Preview"></div></div>
	</div>`;
	const ta = $('#edText'), status = $('#edStatus');
	let dirty = false, saving = false;
	if (draft && draft.content !== content && draft.at > (n?.mtime || 0)) {
		status.innerHTML = `Unsaved changes from ${fmtDate(draft.at)} were found. <button class="btn small" id="edRestore">Restore them</button> <button class="btn small" id="edDiscard">Discard</button>`;
		$('#edRestore').addEventListener('click', () => { ta.value = draft.content; dirty = true; status.textContent = 'Draft restored (not saved yet).'; preview(); });
		$('#edDiscard').addEventListener('click', () => { store.del(draftKey); status.textContent = ''; });
	}
	leaveGuard = async () => !dirty || (await confirmDialog('Leave without saving?', 'Your changes are kept as a draft on this device.', [{ label: 'Keep editing', value: false }, { label: 'Leave', value: true, primary: true }]));
	window.onbeforeunload = () => (dirty ? true : undefined);
	let pt = 0;
	const preview = () => {
		clearTimeout(pt);
		pt = setTimeout(async () => {
			const box = $('#edPreview'); if (!box || (narrow() && !$('#edPanes').classList.contains('preview'))) return;
			try { const r = await api('/api/v1/preview', { method: 'POST', body: { path: $('#edPath').value, content: ta.value } }); box.innerHTML = r.html; } catch (e) { box.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
		}, 350);
	};
	preview();
	let dt = 0;
	ta.addEventListener('input', () => {
		dirty = true; preview();
		clearTimeout(dt); dt = setTimeout(() => store.set(draftKey, { content: ta.value, at: Date.now() }), 800);
		autocomplete();
	});
	$('#edPrev')?.addEventListener('click', (e) => { const on = $('#edPanes').classList.toggle('preview'); e.currentTarget.setAttribute('aria-pressed', String(on)); e.currentTarget.textContent = on ? 'Write' : 'Preview'; preview(); });
	const wrap = (a, b = a, ph = '') => {
		const s = ta.selectionStart, e = ta.selectionEnd; const sel = ta.value.slice(s, e) || ph;
		ta.setRangeText(a + sel + b, s, e, 'end'); if (!ta.value.slice(s, e)) { ta.selectionStart = s + a.length; ta.selectionEnd = s + a.length + sel.length; }
		ta.focus(); ta.dispatchEvent(new Event('input'));
	};
	const linePrefix = (pre) => { const s = ta.selectionStart; const ls = ta.value.lastIndexOf('\n', s - 1) + 1; ta.setRangeText(pre, ls, ls, 'end'); ta.focus(); ta.dispatchEvent(new Event('input')); };
	$$('.fmt').forEach((b) => b.addEventListener('click', () => ({
		b: () => wrap('**', '**', 'bold'), i: () => wrap('*', '*', 'italic'), h: () => linePrefix('## '), w: () => wrap('[[', ']]', 'Note name'),
		t: () => linePrefix('- [ ] '), c: () => wrap('`', '`', 'code'), q: () => linePrefix('> [!note] '), img: () => $('#edFile').click(),
	})[b.dataset.f]()));
	// Images: upload (button, paste or drop) and insert an embed where the cursor is.
	const upload = async (file) => {
		if (!file || !/^image\/(png|jpeg|gif|webp|avif)$/.test(file.type)) { toast('Only png, jpg, gif, webp or avif images'); return; }
		const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' }[file.type];
		const name = (file.name && /\.[a-z0-9]+$/i.test(file.name) ? file.name.replace(/\.[a-z0-9]+$/i, '') : 'image-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')) + '.' + ext;
		status.textContent = 'Uploading ' + name + '…';
		try {
			const r = await fetch('/api/v1/upload?name=' + encodeURIComponent(name), { method: 'POST', headers: { 'Content-Type': file.type, 'X-CSRF-Token': me.csrf || '' }, body: file, credentials: 'same-origin' });
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error || 'Upload failed (' + r.status + ')');
			const s = ta.selectionStart; ta.setRangeText(j.embed + '\n', s, ta.selectionEnd, 'end'); ta.focus(); ta.dispatchEvent(new Event('input'));
			status.textContent = 'Added ' + j.path + ' (saved with the note when you save)';
		} catch (e) { status.textContent = ''; toast(e.message); }
	};
	$('#edFile').addEventListener('change', (e) => { for (const f of e.target.files) upload(f); e.target.value = ''; });
	ta.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); upload(f); } });
	ta.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === 'file')) e.preventDefault(); });
	ta.addEventListener('drop', (e) => { const fs = [...(e.dataTransfer?.files || [])].filter((x) => x.type.startsWith('image/')); if (fs.length) { e.preventDefault(); fs.forEach(upload); } });
	ta.addEventListener('keydown', (e) => {
		if (ac.el && !ac.el.hidden) {
			if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); ac.sel = (ac.sel + (e.key === 'ArrowDown' ? 1 : -1) + ac.items.length) % ac.items.length; acDraw(); return; }
			if (e.key === 'Enter' || e.key === 'Tab') { if (ac.items.length) { e.preventDefault(); acPick(ac.items[ac.sel]); return; } }
			if (e.key === 'Escape') { e.preventDefault(); acHide(); return; }
		}
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); wrap('**'); }
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); wrap('*'); }
	});
	const save = async ({ allowRedact = false, force = false } = {}) => {
		if (saving) return; saving = true; $('#edSave').disabled = true; status.textContent = 'Saving…';
		const target = $('#edPath').value.trim().replace(/^\/+/, '');
		try {
			const r = await api('/api/v1/note', { method: 'PUT', body: { path: target, content: ta.value, baseHash: force ? undefined : (n?.hash ?? ''), allowRedact } });
			dirty = false; store.del(draftKey); window.onbeforeunload = null; leaveGuard = null;
			toast(r.redacted ? `Saved; ${r.redacted} secret-looking string${r.redacted === 1 ? ' was' : 's were'} redacted` : 'Saved');
			navigate(noteUrl(r.path));
		} catch (e) {
			saving = false; $('#edSave').disabled = false; status.textContent = '';
			if (e.status === 422 && e.data?.secrets) {
				const ok = await confirmDialog('This looks like it has secrets', `${e.data.secrets} string${e.data.secrets === 1 ? '' : 's'} look like keys or passwords. Notes are readable by AI tools, so they are saved with those parts replaced by [REDACTED].`, [{ label: 'Keep editing', value: false }, { label: 'Save redacted', value: true, primary: true }]);
				if (ok) save({ allowRedact: true, force });
			} else if (e.status === 409) {
				const ch = await confirmDialog('Changed somewhere else', 'This note was saved elsewhere since you opened it. Your text is kept as a draft on this device.', [{ label: 'Keep editing', value: 'stay' }, { label: 'Overwrite with mine', value: 'force', primary: true }]);
				if (ch === 'force') save({ allowRedact, force: true });
			} else status.innerHTML = `<span class="err">${esc(e.message)}</span>`;
		}
	};
	$('#edSave').addEventListener('click', () => save());
	main.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); } });
	$('#edDel')?.addEventListener('click', async () => {
		if (!(await confirmDialog('Delete this note?', 'It stays in the history, so it can be brought back.', [{ label: 'Cancel', value: false }, { label: 'Delete', value: true, primary: true }]))) return;
		await api('/api/v1/note/delete', { method: 'POST', body: { path: p } });
		dirty = false; leaveGuard = null; store.del(draftKey); toast('Deleted'); navigate('/');
	});
	$('#edMove')?.addEventListener('click', async () => {
		const m = openModal(`<h2>Move or rename</h2><p>New path (folder/name.md):</p><input id="mvTo" class="mv-input" value="${esc(p)}" spellcheck="false" autocapitalize="off" aria-label="New path"><div class="actions mt"><button class="btn" id="mvC">Cancel</button><button class="btn primary" id="mvOk">Move</button></div>`, { cls: 'dialog', label: 'Move or rename' });
		const inp = $('#mvTo', m.box); inp.focus();
		$('#mvC', m.box).addEventListener('click', () => m.close());
		$('#mvOk', m.box).addEventListener('click', async () => {
			try { const r = await api('/api/v1/note/rename', { method: 'POST', body: { from: p, to: inp.value.trim() } }); m.close(); dirty = false; leaveGuard = null; toast('Moved. Links that used the old name may need updating.'); navigate('/edit/' + enc(r.path), { replace: true }); renderSide(); } catch (e) { toast(e.message); }
		});
	});
	// [[ autocomplete
	const ac = { el: null, items: [], sel: 0, start: 0, t: 0 };
	function acHide() { if (ac.el) ac.el.hidden = true; }
	function acDraw() {
		ac.el.innerHTML = ac.items.map((it, i) => `<button type="button" role="option" aria-selected="${i === ac.sel}" data-i="${i}">${esc(it.title)}<small>${esc(it.path)}</small></button>`).join('') || '<button type="button" disabled>No match: a new note will be linked</button>';
	}
	function acPick(it) {
		const name = it.path.split('/').pop().replace(/\.md$/i, '');
		const end = ta.selectionStart;
		const close = ta.value.slice(end, end + 2) === ']]' ? '' : ']]';
		ta.setRangeText(name + close, ac.start, end, 'end');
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
	if (!p) { const inp = $('#edPath'); inp.focus(); inp.setSelectionRange(inp.value.lastIndexOf('/') + 1, inp.value.length - 3); } else ta.focus();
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

// ---- Settings ----
async function viewSettings() {
	document.title = 'Settings · dnaie_md';
	const [prefs, tokens, src, people, inst, host, usage] = await Promise.all([
		api('/api/v1/prefs'), me.editor ? api('/api/v1/tokens') : { tokens: [] }, me.editor ? api('/api/v1/sources') : { sources: [] },
		me.people ? api('/api/v1/people').catch(() => null) : null, me.owner && !me.hosted ? api('/api/v1/install').catch(() => null) : null,
		me.hosted ? api('/api/hosted/me').catch(() => null) : null, me.editor ? api('/api/v1/usage').catch(() => null) : null,
	]);
	const hub = (me.issuer || '').replace(/^https:\/\//, '');
	const quota = host?.quota || usage?.quota || 0, used = usage?.used ?? host?.used ?? 0;
	const pct = quota ? Math.min(100, Math.round((used / quota) * 100)) : 0;
	const account = me.hosted
		? `<p class="help">Signed in with your ${esc(host?.providerName || 'dnaie.com')} account as <strong>${esc(me.name || host?.name || '')}</strong>. This workspace is yours alone.</p><div class="row"><button class="btn" id="signOut">Sign out</button></div>`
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
		<div class="row"><a class="btn" href="/api/v1/export" download>${icon('download')} Download everything (zip)</a>${me.history && me.owner ? ' <button class="btn" id="histClear">Clear history</button>' : ''}${me.hosted && host && !host.pinned ? ' <button class="btn danger" id="wsDelete">Delete workspace</button>' : ''}</div>
		<p class="help">The zip holds your notes and images as plain files${me.hosted ? ', ready for any markdown app or a self-hosted dnaie_md' : ''}.${me.history && me.owner ? ' Clearing the history keeps every note as it is now and forgets older versions, which frees their space.' : ''}${me.hosted ? ` <a href="${esc(host?.terms || '/terms')}">Terms</a>${host?.privacy ? ` · <a href="${esc(host.privacy)}">Privacy</a>` : ''}.` : ''}</p></section>` : '';
	const agents = me.hosted && host ? `<section><h2>Connect an AI agent</h2><p class="help">Claude Code (or any app that speaks MCP over HTTP) connects with one line; your browser opens, you sign in and choose what it may do.</p>
		<div class="secret-box" id="mcpCmd">claude mcp add --transport http dnaie-notes ${esc(host.mcpUrl)}</div><div class="row"><button class="btn small" id="mcpCopy">${icon('copy')} Copy</button></div>
		<h3 class="sub-h">Connected apps</h3>
		${host.apps.length ? `<div class="table-wrap"><table><thead><tr><th>App</th><th>May</th><th>Last used</th><th></th></tr></thead><tbody>${host.apps.map((a) => `<tr><td>${esc(a.name)}<br><small class="muted">returns to ${esc(a.returnsTo || 'an app')} · allowed ${fmtDate(a.created)}</small></td><td>${a.scope.write ? 'Read and write' : 'Read only'}${a.scope.personal ? ' + Personal' : ''}</td><td>${a.lastUsed ? fmtDate(a.lastUsed) : 'Not yet'}</td><td><button class="btn small danger" data-unapp="${esc(a.id)}">Remove</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None yet.</p>'}</section>` : '';
	const MODE_LABEL = { hidden: 'Hidden entirely', name: 'Section name only', titles: 'File titles only', team: 'Readable by the team', public: 'Public (when public pages are on)' };
	const theme = document.documentElement.dataset.theme || '';
	main.innerHTML = `<div class="settings"><h1 class="page-title">Settings</h1>
	<section><h2>Account</h2>${account}</section>
	${storage}${agents}
	${people ? `<section><h2>People</h2><p class="help">Who else can sign in here${me.mode === 'local' ? ' (with a user name and password they choose from your invite link)' : ''}. Editors can read and edit everything except other people's Personal folders; readers see notes marked <code>team</code> or <code>public</code>.</p>
		<div class="table-wrap"><table><thead><tr><th>Person</th><th>Access</th><th>Last signed in</th><th></th></tr></thead><tbody>
		<tr><td>${esc(me.name || 'You')}</td><td>Owner</td><td>Now</td><td></td></tr>
		${people.members.filter((m) => m.uid !== me.uid).map((m) => `<tr><td>${esc(m.name || 'Someone')}<br><small class="muted">added ${fmtDate(m.added)}</small></td><td><select data-role="${esc(m.uid)}" aria-label="Access for ${esc(m.name || 'this person')}"><option value="editor" ${m.role === 'editor' ? 'selected' : ''}>Editor</option><option value="team" ${m.role === 'team' ? 'selected' : ''}>Reader</option></select></td><td>${m.seen ? fmtDate(m.seen) : 'Not yet'}</td><td><button class="btn small danger" data-remove="${esc(m.uid)}">Remove</button></td></tr>`).join('')}
		</tbody></table></div>
		${people.invites.length ? `<h3 class="sub-h">Open invites</h3><ul class="plain-list">${people.invites.map((i) => `<li>${i.role === 'editor' ? 'Editor' : 'Reader'}${i.note ? ' · ' + esc(i.note) : ''} · ends ${new Date(i.expires).toLocaleDateString('en-GB')} <button class="btn small" data-uninvite="${esc(i.id)}">Cancel</button></li>`).join('')}</ul>` : ''}
		<h3 class="sub-h">Invite someone</h3>
		<div class="row"><select id="invRole" aria-label="Access"><option value="team">Reader</option><option value="editor">Editor</option></select><input type="text" id="invNote" placeholder="Note to self, e.g. their name" aria-label="Note"><button class="btn primary" id="invMake">Make invite link</button></div>
		<p class="help">The link works once, for 7 days. ${me.mode === 'local' ? 'They pick a user name and password on it.' : 'They sign in with their account and approve this install.'}</p><div id="invOut"></div></section>` : ''}
	<section><h2>Appearance</h2><p class="help">${me.hubSync ? 'Follows your account on every site.' : 'Saved in this browser.'}</p><div class="row" role="radiogroup" aria-label="Colour scheme">${[['', 'Follow this device'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<label class="radio"><input type="radio" name="theme" value="${v}" ${theme === v ? 'checked' : ''}> ${l}</label>`).join('')}</div></section>
	${me.personalRoots.length ? `<section><h2>Personal area</h2><p class="help">What other people (the team, once it has access) can see of your Personal area. You always see everything; agent tokens see nothing here unless a token is made for it. Most private choice first.</p>
		<div class="table-wrap"><table><thead><tr><th>Section</th><th>Others see</th></tr></thead><tbody>${prefs.sections.map((s) => `<tr><td>${esc(s.root)}${s.section ? ' / ' + esc(s.section) : ' (files at the top)'}</td><td><select data-sec="${esc(s.section)}" aria-label="What others see of ${esc(s.section || 'the top level')}">${prefs.modes.map((m) => `<option value="${m}" ${s.mode === m ? 'selected' : ''}>${MODE_LABEL[m]}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>
		<div class="row"><label for="secDefault">New sections start as</label><select id="secDefault">${prefs.modes.map((m) => `<option value="${m}" ${prefs.prefs.sectionDefault === m ? 'selected' : ''}>${MODE_LABEL[m]}</option>`).join('')}</select></div>
		<p class="help mt">When a shared note links to one of your personal notes, others see:</p>
		<div class="row" role="radiogroup" aria-label="Links into Personal"><label class="radio"><input type="radio" name="plinks" value="stub" ${prefs.prefs.personalLinks === 'stub' ? 'checked' : ''}> A "private note" stub (no title)</label><label class="radio"><input type="radio" name="plinks" value="hidden" ${prefs.prefs.personalLinks === 'hidden' ? 'checked' : ''}> Nothing (the link is hidden)</label></div>
		${!prefs.publicEnabled ? '<p class="help">Public pages are switched off for the whole vault, so "Public" acts like "Readable by the team" for now.</p>' : ''}
		<button class="btn primary" id="savePrefs">Save personal settings</button></section>` : ''}
	${me.editor ? `<section><h2>Agent tokens</h2><p class="help">Keys for scripts and agents to read (and, if you allow it, write) notes through the API, the MCP server or <a href="/llms.txt">llms.txt</a>.${me.hosted ? ' Connected apps (above) appear here too.' : ''} Only a hash is stored; the key is shown once.</p>
		<div class="table-wrap"><table><thead><tr><th>Name</th><th>Can read</th><th>Last used</th><th></th></tr></thead><tbody>${tokens.tokens.map((t) => `<tr><td>${esc(t.name)}<br><small class="muted">${esc(t.id)}${t.expires ? ' · expires ' + new Date(t.expires).toLocaleDateString('en-GB') : ''}</small></td><td>${t.scopes.read?.length ? t.scopes.read.map((x) => esc(x || (me.personalRoots.length ? 'Everything (not Personal)' : 'Everything'))).join(', ') : 'Nothing'}${t.scopes.personal?.length ? ' + ' + t.scopes.personal.map(esc).join(', ') : ''}${t.scopes.write?.length ? '<br>writes: ' + t.scopes.write.map((x) => esc(x || 'everywhere it can read')).join(', ') : ''}${t.scopes.import?.length ? '<br>imports: ' + t.scopes.import.map(esc).join(', ') : ''}</td><td>${t.last_used ? fmtDate(t.last_used) : 'Never'}</td><td>${t.revoked ? '<span class="muted">Revoked</span>' : `<button class="btn small danger" data-revoke="${esc(t.id)}">Revoke</button>`}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No tokens yet.</td></tr>'}</tbody></table></div>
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
	const m = openModal(`<div class="sw-input">${icon('search')}<input type="search" id="swq" placeholder="Jump to a note, or search everything" aria-label="Find a note" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="swl" enterkeyhint="go"><button class="icon-btn" id="swx" aria-label="Close">${icon('close')}</button></div><ul class="sw-list" id="swl" role="listbox"></ul><div class="sw-foot"><span><kbd>&uarr;</kbd> <kbd>&darr;</kbd> choose</span><span><kbd>Enter</kbd> open</span><span><kbd>Ctrl</kbd> <kbd>Enter</kbd> search everywhere</span><span><kbd>Esc</kbd> close</span></div>`, { label: 'Find a note' });
	const q = $('#swq', m.box), list = $('#swl', m.box);
	let items = [], sel = 0, t = 0, seq = 0;
	const draw = () => {
		const val = q.value.trim();
		list.innerHTML = items.map((e, i) => `<li><a href="${noteUrl(e.path)}" role="option" aria-selected="${i === sel}" class="${e.locked ? 'lk' : ''}">${icon(e.locked ? 'lock' : e.kind === 'file' ? 'file' : 'note')}<span>${esc(e.title)}</span><span class="p">${esc(e.path)}</span></a></li>`).join('')
			+ (val ? `<li><a href="/search?q=${encodeURIComponent(val)}" role="option" aria-selected="${sel === items.length}">${icon('search')}<span>Search everywhere for "${esc(val)}"</span></a></li>` : '');
		list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
	};
	const load = () => { clearTimeout(t); t = setTimeout(async () => { const my = ++seq; const r = await api('/api/v1/switch?q=' + encodeURIComponent(q.value)); if (my !== seq) return; items = r.items; sel = 0; draw(); }, 90); };
	q.addEventListener('input', load);
	q.addEventListener('keydown', (e) => {
		const max = items.length + (q.value.trim() ? 1 : 0);
		if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % Math.max(1, max); draw(); }
		if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + max) % Math.max(1, max); draw(); }
		if (e.key === 'Enter') {
			e.preventDefault();
			const to = (e.ctrlKey || e.metaKey) || sel >= items.length ? (q.value.trim() ? '/search?q=' + encodeURIComponent(q.value.trim()) : null) : noteUrl(items[sel].path);
			if (to) { m.close(); navigate(to); }
		}
	});
	list.addEventListener('click', (e) => { if (e.target.closest('a')) m.close(); });
	$('#swx', m.box).addEventListener('click', () => m.close());
	q.focus(); load();
}
$('#switchBtn').addEventListener('click', openSwitcher);
document.addEventListener('keydown', (e) => {
	const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
	if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSwitcher(); return; }
	if (typing || e.ctrlKey || e.metaKey || e.altKey || $('.modal-back')) return;
	if (e.key === '/') { e.preventDefault(); openSwitcher(); }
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
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });
window.addEventListener('focus', checkVersion);

// ---- Start ----
(async function start() {
	try { me = await api('/api/v1/me'); } catch (e) { if (e.message !== 'Signed out') main.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
	if (!me.editor) $('#newBtn')?.remove();
	if (me.exposed) {
		const b = document.createElement('div'); b.className = 'warn-banner'; b.setAttribute('role', 'alert');
		b.innerHTML = '<strong>No sign-in, and this page was opened from another computer.</strong> Anyone who can reach this address can read and change your notes. Keep it to this computer, or switch to accounts with passwords (Settings).';
		document.body.prepend(b);
	}
	renderSide();
	render();
	if (new URLSearchParams(location.search).get('welcome')) { history.replaceState(null, '', location.pathname); toast('All set. This install is yours.'); }
	checkVersion();
})();
