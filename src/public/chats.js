// SPDX-License-Identifier: Apache-2.0
// Chats: imported ChatGPT conversations, browsed like a chat app. The list takes the sidebar's place; each chat opens at its
// end, older messages load as you scroll up. Read-only: the notes stay the source. Code by JustSimplyDnaie (https://dnaie.com).
const PAGE = 30; let list = null, X = null, open = '', seq = 0, watch = null, searchT = 0, deep = { q: '', ids: null };
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const PRIVATE = 'Private'; const norm = (s) => s.toLowerCase();
const day = (s) => new Date(s.slice(0, 10) + 'T12:00:00');
function bucket(s) {
	if (!/^\d{4}/.test(s)) return 'No date'; const d = day(s), n = new Date(); n.setHours(12, 0, 0, 0); const age = Math.round((n - d) / 864e5);
	return age <= 0 ? 'Today' : age === 1 ? 'Yesterday' : age <= 7 ? 'Previous 7 days' : age <= 30 ? 'Previous 30 days' : d.toLocaleDateString('en-GB', d.getFullYear() === n.getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' });
}
const nice = (s) => (/^\d{4}/.test(s) ? day(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + s.slice(10) : '');

export async function viewChats(id, ctx) {
	X = ctx; const my = ++seq; document.title = 'Chats · dnaie_md'; watch?.disconnect();
	if (!list || !id) list = (await X.api('/api/v1/chats')).chats;
	open = id; side();
	if (!id) {
		const n = list.filter((c) => c.group !== PRIVATE).length;
		X.main.innerHTML = `<div class="chat-empty">${X.icon('note', 'big')}<h1>Your chats</h1>${list.length ? `<p class="muted">${n.toLocaleString('en-GB')} chats. Pick one from the list, or search what was said.</p><p><button class="btn only-narrow" id="chShow">Show the list</button></p>` : `<p class="muted">Nothing here yet. Bring in your ChatGPT history from Settings.</p><p><a class="btn primary" href="/settings#chatgpt">Import from ChatGPT</a></p>`}</div>`;
		$('#chShow')?.addEventListener('click', () => X.drawer(true)); if (X.narrow() && list.length) X.drawer(true); return;
	}
	const q = new URLSearchParams(location.search).get('q') || '';
	const c = await X.api(`/api/v1/chat?id=${encodeURIComponent(id)}&q=${encodeURIComponent(q)}`); if (my !== seq) return;
	document.title = c.title + ' · Chats'; conversation(c, q, my);
}

// ---- The list ----
function side() {
	const box = $('#chatSide'); const f = X.store.get('chatGroup', '');
	const groups = [...new Set(list.map((c) => c.group).filter((g) => g && g !== PRIVATE))].sort((a, b) => a.localeCompare(b)); const has = list.some((c) => c.group === PRIVATE);
	if (!box.dataset.ready) {
		box.dataset.ready = '1';
		box.innerHTML = `<div class="cs-top"><input type="search" id="csQ" placeholder="Search chats" aria-label="Search chats" autocomplete="off"><button class="icon-btn only-wide" id="csHide" aria-label="Hide the list" title="Hide the list">${X.icon('split')}</button></div><div class="cs-filter" id="csF"></div><nav class="cs-list" id="csL" aria-label="Chats"></nav>`;
		$('#csQ').addEventListener('input', (e) => { clearTimeout(searchT); const v = e.target.value.trim(); rows(); searchT = setTimeout(() => find(v), 300); });
		$('#csHide').addEventListener('click', () => { document.body.classList.add('cs-hidden'); X.store.set('chatHide', true); }); if (X.store.get('chatHide', false)) document.body.classList.add('cs-hidden');
	}
	$('#csF').innerHTML = groups.length || has ? `<select id="csG" aria-label="Topic"><option value="">All topics</option>${groups.map((g) => `<option${g === f ? ' selected' : ''}>${X.esc(g)}</option>`).join('')}${has ? `<option value="${PRIVATE}"${f === PRIVATE ? ' selected' : ''}>Private chats</option>` : ''}</select>` : '';
	$('#csG')?.addEventListener('change', (e) => { X.store.set('chatGroup', e.target.value); rows(); $('#csL').scrollTop = 0; });
	rows(); $('#csL [aria-current]')?.scrollIntoView({ block: 'nearest' });
}
async function find(q) {
	if (q.length < 3) { deep = { q: '', ids: null }; return; }
	try { const r = await X.api('/api/v1/chats?q=' + encodeURIComponent(q)); if ($('#csQ')?.value.trim() !== q) return; deep = { q, ids: new Set(r.ids) }; rows(); } catch { /* titles still work */ }
}
function rows() {
	const q = $('#csQ').value.trim(); let g = X.store.get('chatGroup', ''); if (g && !list.some((c) => c.group === g)) g = '';
	// Private chats only show when they are asked for.
	const pool = list.filter((c) => (g ? c.group === g : c.group !== PRIVATE)); const w = norm(q).split(/\s+/).filter(Boolean);
	const link = (c, s = '') => `<a class="cs-i" href="/chats/${c.id}${s}"${c.id === open ? ' aria-current="page"' : ''} title="${X.esc(c.title)}">${X.esc(c.title)}</a>`; let html = '';
	if (w.length) {
		const t = pool.filter((c) => w.every((x) => norm(c.title).includes(x))), seen = new Set(t.map((c) => c.id)), m = deep.q === q && deep.ids ? pool.filter((c) => deep.ids.has(c.id) && !seen.has(c.id)) : []; const s = '?q=' + encodeURIComponent(q);
		html = (t.length ? `<h2>Titles</h2>${t.slice(0, 200).map((c) => link(c)).join('')}` : '') + (m.length ? `<h2>In messages</h2>${m.map((c) => link(c, s)).join('')}` : '') || `<p class="muted pad">${q.length > 2 && deep.q !== q ? 'Searching…' : 'No chats found.'}</p>`;
	} else { let b = ''; for (const c of pool) { const k = bucket(c.updated); if (k !== b) html += `<h2>${(b = k)}</h2>`; html += link(c); } }
	$('#csL').innerHTML = html || '<p class="muted pad">No chats here.</p>';
}

// ---- One conversation ----
function conversation(c, q, my) {
	const meta = new Map(c.msgs.map((m) => [m.n, m])), html = new Map(), pick = new Map(); const next = new Map(), alt = new Map(), add = (k, n) => alt.set(k, [...(alt.get(k) || []), n]), seg = new Map();
	for (const s of c.segs) { s.msgs.forEach((n, i) => { seg.set(n, s); if (i) next.set(s.msgs[i - 1], n); }); if (s.key !== 'main' && s.msgs.length) add(s.from, s.msgs[0]); }
	const first = c.segs[0].msgs[0]; const opts = (n) => { const nat = n ? next.get(n) : first; return [...(alt.get(n) || []), ...(nat ? [nat] : [])]; };
	const chosen = (n) => { const o = opts(n); return o.length ? pick.get(n) || o.at(-1) : null; };
	const show = (n) => { let s = seg.get(n); while (s && s.key !== 'main') { pick.set(s.from, s.msgs[0]); s = s.from ? seg.get(s.from) : null; } const p = prev.get(n); if (p !== undefined && alt.has(p) && !pick.has(p)) pick.set(p, n); };
	const prev = new Map(); for (const [a, b] of next) prev.set(b, a);
	const path = () => { const o = []; let n = chosen(''), before = ''; while (n && o.length < 1e5) { o.push({ n, before }); before = n; n = chosen(n); } return o; };
	let P = path(), from = 0, hit = c.hits.length ? 0 : -1;
	X.main.innerHTML = `<div class="chat"><header class="chat-head"><button class="icon-btn only-wide" id="chSide" aria-label="Show the list" title="Show the list">${X.icon('split')}</button><div class="chat-t"><h1>${X.esc(c.title)}</h1><p class="muted">${X.esc(nice(c.created))}${c.group ? ' · ' + X.esc(c.group) : ''}</p></div>
		${c.handover ? `<a class="btn small" href="/n/${X.enc(c.handover)}">Summary</a>` : ''}<a class="btn small" href="/n/${X.enc(c.path)}">Open as note</a></header>
		${c.hits.length ? `<div class="chat-hits" role="status"><span id="chHit"></span><button class="btn small" data-h="-1" aria-label="Previous match">↑</button><button class="btn small" data-h="1" aria-label="Next match">↓</button></div>` : ''}
		<div id="chTop" class="chat-more" aria-hidden="true"></div><div id="chL" class="chat-l"></div></div>`;
	const L = $('#chL'); $('#chSide').addEventListener('click', () => { document.body.classList.remove('cs-hidden'); X.store.set('chatHide', false); });
	const think = (n) => /thinking/.test(meta.get(n).who), mine = (n) => meta.get(n).who === 'You';
	async function load(ns) { const need = ns.filter((n) => !html.has(n)); for (let i = 0; i < need.length; i += PAGE) { const r = await X.api(`/api/v1/chat?id=${encodeURIComponent(c.id)}&n=${need.slice(i, i + PAGE).join(',')}`); for (const [n, m] of Object.entries(r.messages)) html.set(n, m); } }
	function block({ n, before }) {
		const m = meta.get(n), h = html.get(n) || { html: '', sources: '' }, o = opts(before); const sw = o.length > 1 ? `<span class="chat-sw"><button data-sw="-1" data-at="${before}" data-n="${n}" aria-label="Previous version"${o.indexOf(n) ? '' : ' disabled'}>‹</button><span>${o.indexOf(n) + 1}/${o.length}</span><button data-sw="1" data-at="${before}" data-n="${n}" aria-label="Next version"${o.indexOf(n) < o.length - 1 ? '' : ' disabled'}>›</button></span>` : '';
		const body = h.html || '<p class="muted">Empty message</p>', src = h.sources ? `<details class="chat-src"><summary>Sources (${h.count})</summary>${h.sources}</details>` : '';
		if (think(n)) return `<article class="cm think" data-m="${n}">${sw}<details><summary>Thinking</summary><div class="prose">${body}</div></details></article>`;
		return `<article class="cm ${mine(n) ? 'me' : 'ai'}" data-m="${n}" aria-label="${X.esc(m.who)}"><div class="cm-b prose">${body}${src}</div><div class="cm-f">${sw}<button data-copy="${n}">Copy</button><time>${X.esc(nice(m.at))}</time></div></article>`;
	}
	function top() { $('#chTop').textContent = from > 0 ? 'Loading earlier messages…' : ''; watch?.disconnect(); if (from > 0) { watch = new IntersectionObserver((e) => { if (e[0].isIntersecting) earlier(); }, { rootMargin: '600px' }); watch.observe($('#chTop')); } }
	let busy = false; async function earlier() { if (busy || !from) return; busy = true; try { const a = Math.max(0, from - PAGE), part = P.slice(a, from); await load(part.map((x) => x.n)); if (my !== seq) return; const h0 = document.documentElement.scrollHeight, y = scrollY; L.insertAdjacentHTML('afterbegin', part.map(block).join('')); from = a; scrollTo(0, y + document.documentElement.scrollHeight - h0); top(); } catch (e) { X.toast(e.message); } finally { busy = false; } }
	async function draw({ at = null, end = false } = {}) {
		const i = at ? Math.max(0, P.findIndex((x) => x.n === at)) : P.length; from = Math.max(0, Math.min(i, P.length) - PAGE); const part = P.slice(from); await load(part.map((x) => x.n)); if (my !== seq) return; L.innerHTML = part.map(block).join(''); top();
		if (at) { const el = L.querySelector(`[data-m="${CSS.escape(at)}"]`); el?.querySelector('details')?.setAttribute('open', ''); el?.scrollIntoView({ block: 'start' }); return el; } if (end) { const down = () => { if (my === seq) scrollTo(0, document.documentElement.scrollHeight); }; down(); let moved = false; const grow = new ResizeObserver(() => { if (!moved && my === seq) down(); }); const stop = () => { moved = true; grow.disconnect(); }; grow.observe(L); addEventListener('pointerdown', stop, { once: true }); setTimeout(stop, 10000); addEventListener('wheel', stop, { once: true, passive: true }); addEventListener('touchstart', stop, { once: true, passive: true }); addEventListener('keydown', stop, { once: true }); $$('img', L).slice(-6).forEach((g) => { g.loading = 'eager'; }); }
	}
	async function toHit(d) { hit = (hit + d + c.hits.length) % c.hits.length; const n = c.hits[hit]; show(n); P = path(); $('#chHit').textContent = `“${q}”: ${hit + 1} of ${c.hits.length}`; const el = await draw({ at: n }); el?.classList.add('flash'); }
	$('.chat').addEventListener('click', async (e) => {
		const b = e.target.closest('button'); if (!b) return;
		if (b.dataset.copy) { try { await navigator.clipboard.writeText(html.get(b.dataset.copy).text); X.toast('Copied'); } catch { X.toast('Select the text and copy it'); } }
		else if (b.dataset.h) toHit(Number(b.dataset.h));
		else if (b.dataset.sw) { const k = b.dataset.at, o = opts(k), n = o[o.indexOf(b.dataset.n) + Number(b.dataset.sw)]; if (!n) return; const y = b.getBoundingClientRect().top; pick.set(k, n); P = path(); const i = P.findIndex((x) => x.n === n); await load(P.slice(i).slice(0, PAGE * 4).map((x) => x.n)); const keep = P.findIndex((x) => x.n === L.firstElementChild?.dataset.m); from = keep >= 0 && keep <= i ? keep : i; await load(P.slice(from).map((x) => x.n)); if (my !== seq) return; L.innerHTML = P.slice(from).map(block).join(''); top(); const nb = L.querySelector(`[data-m="${CSS.escape(n)}"] [data-sw="${b.dataset.sw}"]`); if (nb) { scrollBy(0, nb.getBoundingClientRect().top - y); (nb.disabled ? nb.parentElement.querySelector('button:not(:disabled)') : nb)?.focus({ preventScroll: true }); } }
	});
	(hit === 0 ? toHit(0) : draw({ end: true })).catch((e) => X.toast(e.message));
}
