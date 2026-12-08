// SPDX-License-Identifier: Apache-2.0
// dnaie_md logo "B · Hash" (brand asset, not covered by the code licence; see NOTICE).
// Inline SVG so colours follow the page theme through CSS (.lk-ink, .lk-md, .caret) and the caret can blink
// (off under prefers-reduced-motion). Wordmark rule: where the name is written out, the lockup stands alone.
// Code by JustSimplyDnaie (https://dnaie.com).
const HASH = 'M8,-96h16v8h-16zM40,-96h16v8h-16zM8,-88h16v8h-16zM40,-88h16v8h-16zM8,-80h16v8h-16zM40,-80h16v8h-16zM0,-72h64v8h-64zM0,-64h64v8h-64zM8,-56h16v8h-16zM40,-56h16v8h-16zM8,-48h16v8h-16zM40,-48h16v8h-16zM0,-40h64v8h-64zM0,-32h64v8h-64zM8,-24h16v8h-16zM40,-24h16v8h-16zM8,-16h16v8h-16zM40,-16h16v8h-16zM8,-8h16v8h-16zM40,-8h16v8h-16z';
const DNAIE = 'M48,-96h16v8h-16zM48,-88h16v8h-16zM48,-80h16v8h-16zM48,-72h16v8h-16zM8,-64h56v8h-56zM0,-56h64v8h-64zM0,-48h16v8h-16zM48,-48h16v8h-16zM0,-40h16v8h-16zM48,-40h16v8h-16zM0,-32h16v8h-16zM48,-32h16v8h-16zM0,-24h16v8h-16zM48,-24h16v8h-16zM0,-16h64v8h-64zM8,-8h56v8h-56z'
	+ 'M80,-64h56v8h-56zM80,-56h64v8h-64zM80,-48h16v8h-16zM128,-48h16v8h-16zM80,-40h16v8h-16zM128,-40h16v8h-16zM80,-32h16v8h-16zM128,-32h16v8h-16zM80,-24h16v8h-16zM128,-24h16v8h-16zM80,-16h16v8h-16zM128,-16h16v8h-16zM80,-8h16v8h-16zM128,-8h16v8h-16z'
	+ 'M168,-64h48v8h-48zM160,-56h64v8h-64zM208,-48h16v8h-16zM168,-40h56v8h-56zM160,-32h64v8h-64zM160,-24h16v8h-16zM208,-24h16v8h-16zM160,-16h64v8h-64zM168,-8h56v8h-56z'
	+ 'M240,-96h16v8h-16zM240,-88h16v8h-16zM240,-64h16v8h-16zM240,-56h16v8h-16zM240,-48h16v8h-16zM240,-40h16v8h-16zM240,-32h16v8h-16zM240,-24h16v8h-16zM240,-16h16v8h-16zM240,-8h16v8h-16z'
	+ 'M280,-64h48v8h-48zM272,-56h64v8h-64zM272,-48h16v8h-16zM320,-48h16v8h-16zM272,-40h64v8h-64zM272,-32h64v8h-64zM272,-24h16v8h-16zM272,-16h64v8h-64zM280,-8h56v8h-56z';
const MD = 'M416,-64h88v8h-88zM416,-56h96v8h-96zM416,-48h16v8h-16zM456,-48h16v8h-16zM496,-48h16v8h-16zM416,-40h16v8h-16zM456,-40h16v8h-16zM496,-40h16v8h-16zM416,-32h16v8h-16zM456,-32h16v8h-16zM496,-32h16v8h-16zM416,-24h16v8h-16zM456,-24h16v8h-16zM496,-24h16v8h-16zM416,-16h16v8h-16zM456,-16h16v8h-16zM496,-16h16v8h-16zM416,-8h16v8h-16zM456,-8h16v8h-16zM496,-8h16v8h-16z'
	+ 'M576,-96h16v8h-16zM576,-88h16v8h-16zM576,-80h16v8h-16zM576,-72h16v8h-16zM536,-64h56v8h-56zM528,-56h64v8h-64zM528,-48h16v8h-16zM576,-48h16v8h-16zM528,-40h16v8h-16zM576,-40h16v8h-16zM528,-32h16v8h-16zM576,-32h16v8h-16zM528,-24h16v8h-16zM576,-24h16v8h-16zM528,-16h64v8h-64zM536,-8h56v8h-56z';

/** Lockup (hash + "dnaie_md"; the underscore is the caret). height in px; width follows (704:112). */
export function lockup(h = 26, cls = 'lockup') {
	const w = Math.round(h * 704 / 112);
	return `<svg class="${cls}" viewBox="-8 -104 704 112" width="${w}" height="${h}" role="img" aria-label="dnaie_md"><path class="lk-ink" d="${HASH}"/><g transform="translate(96,0)"><path class="lk-ink" d="${DNAIE}"/><rect class="caret" x="352" y="-16" width="48" height="16"/><path class="lk-md" d="${MD}"/></g></svg>`;
}

/** Mark only (hash + caret), for places where the name is not written out (the phone top bar). */
export function mark(h = 28, label = 'dnaie_md') {
	return `<svg class="mark" viewBox="0 0 16 16" width="${h}" height="${h}" role="img" aria-label="${label}"><path class="lk-ink" d="M3,2h2v1h-2zM7,2h2v1h-2zM3,3h2v1h-2zM7,3h2v1h-2zM3,4h2v1h-2zM7,4h2v1h-2zM2,5h8v1h-8zM2,6h8v1h-8zM3,7h2v1h-2zM7,7h2v1h-2zM3,8h2v1h-2zM7,8h2v1h-2zM2,9h8v1h-8zM2,10h8v1h-8zM3,11h2v1h-2zM7,11h2v1h-2zM3,12h2v1h-2zM7,12h2v1h-2zM3,13h2v1h-2zM7,13h2v1h-2z"/><path class="caret" d="M11,12h4v1h-4zM11,13h4v1h-4z"/></svg>`;
}
