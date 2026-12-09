// SPDX-License-Identifier: Apache-2.0
// Clip a web page into markdown, on the person's request. Guarded against SSRF: https only, standard port, public
// addresses only (checked after DNS, and the connection goes to the checked address, so DNS rebinding can't swap it),
// at most 3 redirects (each checked again), 2 MB, 10 s, HTML only, no cookies or credentials sent.
// Readability (Apache-2.0) finds the article, linkedom (ISC) is the DOM, turndown (MIT) writes markdown.
// Code by JustSimplyDnaie (https://dnaie.com).
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';

const MAX = 2 * 1024 * 1024, TIMEOUT = 10000;

/** Is this address public (not loopback, private, link-local, CGNAT, multicast, reserved, or a v4-mapped one of those)? */
export function publicIp(ip) {
	if (net.isIPv4(ip)) {
		const [a, b] = ip.split('.').map(Number);
		if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
		if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
		if (a === 169 && b === 254) return false;
		if (a === 172 && b >= 16 && b <= 31) return false;
		if (a === 192 && (b === 168 || (b === 0 && ip.split('.')[2] === '0') || (b === 0 && ip.split('.')[2] === '2'))) return false;
		if (a === 198 && (b === 18 || b === 19)) return false;
		if (a === 198 && b === 51 && ip.split('.')[2] === '100') return false;
		if (a === 203 && b === 0 && ip.split('.')[2] === '113') return false;
		return true;
	}
	if (net.isIPv6(ip)) {
		const x = ip.toLowerCase();
		const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x); if (m) return publicIp(m[1]);
		if (x === '::' || x === '::1' || /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x) || x.startsWith('64:ff9b:') || x.startsWith('2001:db8') || x.startsWith('100::')) return false;
		return /^[23]/.test(x); // global unicast only
	}
	return false;
}

async function checkedTarget(u) {
	let url; try { url = new URL(u); } catch { throw new Error('That is not a web address'); }
	if (url.protocol !== 'https:') throw new Error('Only https:// pages can be clipped');
	if (url.username || url.password) throw new Error('Addresses with a user name or password are not clipped');
	if (url.port && url.port !== '443') throw new Error('Only the standard https port is allowed');
	const host = url.hostname.replace(/^\[|\]$/g, '');
	if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)) throw new Error('That address is not public');
	const addrs = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.lookup(host, { all: true, verbatim: true }).catch(() => { throw new Error('That site could not be found'); });
	if (!addrs.length || addrs.some((a) => !publicIp(a.address))) throw new Error('That address is not public');
	return { url, address: addrs[0].address, family: addrs[0].family };
}

function fetchOnce(t) {
	return new Promise((resolve, reject) => {
		const req = https.request({ host: t.address, family: t.family, servername: net.isIP(t.url.hostname) ? undefined : t.url.hostname, port: 443, method: 'GET',
			path: t.url.pathname + t.url.search, headers: { Host: t.url.host, 'User-Agent': 'dnaie_md clipper', Accept: 'text/html,application/xhtml+xml', 'Accept-Encoding': 'identity' }, timeout: TIMEOUT }, (res) => {
			if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return resolve({ redirect: new URL(res.headers.location, t.url).href }); }
			if (res.statusCode !== 200) { res.resume(); return reject(new Error(`The page answered ${res.statusCode}`)); }
			const ct = String(res.headers['content-type'] || '');
			if (!/text\/html|application\/xhtml\+xml/i.test(ct)) { res.resume(); return reject(new Error('Only web pages (HTML) can be clipped')); }
			const chunks = []; let n = 0;
			res.on('data', (c) => { n += c.length; if (n > MAX) { req.destroy(); reject(new Error('That page is too large to clip')); } else chunks.push(c); });
			res.on('end', () => { const cs = (/charset=([\w-]+)/i.exec(ct) || [, 'utf-8'])[1]; let text; try { text = new TextDecoder(cs).decode(Buffer.concat(chunks)); } catch { text = Buffer.concat(chunks).toString('utf8'); } resolve({ html: text, url: t.url.href }); });
		});
		req.on('timeout', () => req.destroy(new Error('The page took too long')));
		req.on('error', (e) => reject(new Error(/took too long|too large/.test(e.message) ? e.message : 'The page could not be fetched')));
		req.end();
	});
}

/** Fetch a page and turn its article into markdown: { title, markdown, url, byline, excerpt }. */
export async function clipUrl(u) {
	let cur = u;
	for (let i = 0; i < 4; i++) {
		const t = await checkedTarget(cur);
		const r = await fetchOnce(t);
		if (r.redirect) { cur = r.redirect; continue; }
		return toMarkdown(r.html, r.url);
	}
	throw new Error('Too many redirects');
}

export async function toMarkdown(html, url) {
	const [{ parseHTML }, { Readability }, TD] = await Promise.all([import('linkedom'), import('@mozilla/readability'), import('turndown')]);
	const { document } = parseHTML(html);
	const title0 = (document.querySelector('title')?.textContent || '').trim();
	let art = null; try { art = new Readability(document, { charThreshold: 200 }).parse(); } catch { /* fall back to the body */ }
	const { document: d2 } = parseHTML(`<!doctype html><html><body>${art?.content || ''}</body></html>`);
	// Absolute links and images; scripts, styles, iframes and forms never make it into a note.
	for (const el of d2.querySelectorAll('script, style, iframe, form, object, embed, noscript')) el.remove();
	for (const a of d2.querySelectorAll('a[href]')) { try { a.setAttribute('href', new URL(a.getAttribute('href'), url).href); } catch { a.removeAttribute('href'); } }
	for (const im of d2.querySelectorAll('img[src]')) { try { im.setAttribute('src', new URL(im.getAttribute('src'), url).href); } catch { im.remove(); } }
	const td = new (TD.default || TD)({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
	td.remove(['button', 'input', 'select', 'textarea']);
	let markdown = art?.content ? td.turndown(d2.body) : '';
	markdown = markdown.replace(/\n{3,}/g, '\n\n').trim().slice(0, 500000);
	return { title: String(art?.title || title0 || url).replace(/\s+/g, ' ').trim().slice(0, 200), markdown, url, byline: String(art?.byline || '').slice(0, 200), excerpt: String(art?.excerpt || '').slice(0, 400) };
}
