// SPDX-License-Identifier: Apache-2.0
// A small zip reader (stored + deflate, no zip64, no encryption). Names are returned as they are: callers must never
// use them as paths. Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import zlib from 'node:zlib';
export function openZip(file, { maxFile = 1024 ** 3, maxTotal = 8 * 1024 ** 3 } = {}) {
	const fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size;
	const at = (pos, len) => { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); if (n !== len) throw new Error('The zip is cut short'); return b; };
	const tl = Math.min(size, 65557); const tail = at(size - tl, tl); const e = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
	if (e < 0) throw new Error('Not a complete zip file');
	const count = tail.readUInt16LE(e + 10), cdLen = tail.readUInt32LE(e + 12), cdAt = tail.readUInt32LE(e + 16);
	if (count === 0xffff || cdAt === 0xffffffff) throw new Error('This zip uses zip64, which is not supported yet; unpack it and pass the folder');
	const cd = at(cdAt, cdLen); const list = new Map(); let p = 0, total = 0;
	for (let i = 0; i < count; i++) {
		if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('The zip is damaged');
		const n = cd.readUInt16LE(p + 28), x = cd.readUInt16LE(p + 30), c = cd.readUInt16LE(p + 32);
		const f = { flags: cd.readUInt16LE(p + 8), method: cd.readUInt16LE(p + 10), crc: cd.readUInt32LE(p + 16), packed: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), pos: cd.readUInt32LE(p + 42) };
		const name = cd.toString('utf8', p + 46, p + 46 + n); p += 46 + n + x + c;
		if (name.endsWith('/')) continue;
		if (f.flags & 1) throw new Error('The zip is encrypted');
		total += f.size; if (f.size > maxFile || total > maxTotal) throw new Error('The zip unpacks to more than the limit');
		list.set(name, f);
	}
	return {
		names: [...list.keys()], size: (n) => list.get(n).size, close: () => fs.closeSync(fd),
		read(name) {
			const f = list.get(name); if (!f) throw new Error('Not in the zip');
			const h = at(f.pos, 30); const raw = at(f.pos + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), f.packed);
			if (f.method !== 0 && f.method !== 8) throw new Error('Unsupported zip compression');
			const b = f.method ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, f.size) }) : raw;
			if (b.length !== f.size || (zlib.crc32 && zlib.crc32(b) !== f.crc)) throw new Error('A file in the zip is damaged');
			return b;
		},
	};
}
/** The same interface over an unpacked folder. */
export function openFolder(dir) {
	const names = fs.readdirSync(dir, { recursive: true }).map(String).filter((n) => fs.lstatSync(dir + '/' + n).isFile());
	return { names, size: (n) => fs.statSync(dir + '/' + n).size, read: (n) => fs.readFileSync(dir + '/' + n), close() {} };
}
