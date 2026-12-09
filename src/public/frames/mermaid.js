// SPDX-License-Identifier: Apache-2.0
// Mermaid runs here, in a sandboxed frame (opaque origin: no cookies, no access to the app), because it writes inline
// styles the app's CSP blocks. The page sends diagram text; this answers with SVG text, which the page shows as an
// <img src="blob:…"> (scripts in an SVG image never run). Code by JustSimplyDnaie (https://dnaie.com).
/* global mermaid */
let theme = '';
let queue = Promise.resolve();
window.addEventListener('message', (e) => {
	if (e.source !== window.parent) return;
	const m = e.data || {};
	if (typeof m.id !== 'string' || typeof m.code !== 'string') return;
	queue = queue.then(async () => {
		const th = m.theme === 'dark' ? 'dark' : 'default';
		if (th !== theme) { mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: th, htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: 'ui-sans-serif, system-ui, sans-serif' }); theme = th; }
		try {
			const r = await mermaid.render('d' + m.id.replace(/[^a-z0-9]/gi, ''), m.code.slice(0, 50000), document.getElementById('out'));
			window.parent.postMessage({ dnaieMermaid: true, id: m.id, svg: r.svg }, '*');
		} catch (err) {
			window.parent.postMessage({ dnaieMermaid: true, id: m.id, error: String(err && err.message || err).slice(0, 300) }, '*');
		}
		document.getElementById('out').textContent = '';
	});
});
window.parent.postMessage({ dnaieMermaid: true, ready: true }, '*');
