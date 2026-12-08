// SPDX-License-Identifier: Apache-2.0
// Minimal reader for the release .tar.gz (ustar): regular files and folders only, no links,
// nothing outside the target folder. Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export function untar(gzBuffer, dest) {
	const buf = zlib.gunzipSync(gzBuffer, { maxOutputLength: 400 * 1024 * 1024 });
	const root = path.resolve(dest);
	const str = (o, n) => buf.subarray(o, o + n).toString('utf8').replace(/\0.*$/s, '');
	let off = 0, files = 0, longName = '';
	while (off + 512 <= buf.length) {
		if (buf.subarray(off, off + 512).every((b) => b === 0)) break;
		const size = parseInt(str(off + 124, 12).trim() || '0', 8);
		const type = String.fromCharCode(buf[off + 156] || 48);
		const prefix = str(off + 345, 155);
		let name = longName || (prefix ? prefix + '/' : '') + str(off, 100);
		longName = '';
		const body = buf.subarray(off + 512, off + 512 + size);
		off += 512 + Math.ceil(size / 512) * 512;
		if (type === 'L') { longName = body.toString('utf8').replace(/\0.*$/s, ''); continue; }
		if (type === 'x' || type === 'g') { const m = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8')); if (m && type === 'x') longName = m[1]; continue; }
		name = name.replace(/^\.\//, '');
		if (!name || name === '.') continue;
		const out = path.resolve(root, name);
		if (out !== root && !out.startsWith(root + path.sep)) throw new Error('unsafe path in archive: ' + name);
		if (type === '5') { fs.mkdirSync(out, { recursive: true }); continue; }
		if (type !== '0' && type !== '\0') continue; // links and devices are skipped
		fs.mkdirSync(path.dirname(out), { recursive: true });
		fs.writeFileSync(out, body);
		files++;
	}
	return files;
}
