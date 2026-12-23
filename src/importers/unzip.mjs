// SPDX-License-Identifier: Apache-2.0
// A small zip reader (stored + deflate, zip64 for exports over 4 GB, no encryption). Names are returned as they are: callers must never
// use them as paths. Code by JustSimplyDnaie (https://dnaie.com).
import fs from 'node:fs';
import zlib from 'node:zlib';
import { pipeline, Readable } from 'node:stream';
const STEP = 256 * 1024;
/** maxFile: the largest file read() gives in one go; stream() has no such limit. maxTotal: everything unpacked. */
export function openZip(file, { maxFile = 1024 ** 3, maxTotal = 8 * 1024 ** 3 } = {}) {
	const fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size;
	const at = (pos, len) => { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); if (n !== len) throw new Error('The zip is cut short'); return b; };
	const tl = Math.min(size, 65557); const tail = at(size - tl, tl); const e = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
	if (e < 0) throw new Error('Not a complete zip file');
	let count = tail.readUInt16LE(e + 10), cdLen = tail.readUInt32LE(e + 12), cdAt = tail.readUInt32LE(e + 16);
	const big = (b, p) => { const n = b.readBigUInt64LE(p); if (n > BigInt(size) * 2000n) throw new Error('The zip is damaged'); return Number(n); };
	if (count === 0xffff || cdLen === 0xffffffff || cdAt === 0xffffffff) {
		const l = e >= 20 && tail.readUInt32LE(e - 20) === 0x07064b50 ? at(big(tail, e - 12), 56) : null; if (l) { if (l.readUInt32LE(0) !== 0x06064b50) throw new Error('The zip is damaged'); count = big(l, 32); cdLen = big(l, 40); cdAt = big(l, 48); }
	}
	if (count > 500000 || cdLen > 128 * 1024 * 1024) throw new Error('The zip has too many files in it');
	const cd = at(cdAt, cdLen); const list = new Map(); let p = 0, total = 0;
	for (let i = 0; i < count; i++) {
		if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('The zip is damaged');
		const n = cd.readUInt16LE(p + 28), x = cd.readUInt16LE(p + 30), c = cd.readUInt16LE(p + 32);
		const f = { flags: cd.readUInt16LE(p + 8), method: cd.readUInt16LE(p + 10), crc: cd.readUInt32LE(p + 16), packed: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), pos: cd.readUInt32LE(p + 42) };
		// Zip64: sizes and place that don't fit in 32 bits are in an extra field, in this order.
		if ([f.size, f.packed, f.pos].includes(0xffffffff)) for (let q = p + 46 + n; q + 4 <= p + 46 + n + x; q += 4 + cd.readUInt16LE(q + 2)) if (cd.readUInt16LE(q) === 1) { let z = q + 4; for (const k of ['size', 'packed', 'pos']) if (f[k] === 0xffffffff) { f[k] = big(cd, z); z += 8; } break; }
		const name = cd.toString('utf8', p + 46, p + 46 + n); p += 46 + n + x + c;
		if (name.endsWith('/')) continue;
		if (f.flags & 1) throw new Error('The zip is encrypted');
		total += f.size; if (total > maxTotal) throw new Error('The zip unpacks to more than the limit');
		list.set(name, f);
	}
	const open = (name) => {
		const f = list.get(name); if (!f) throw new Error('Not in the zip'); if (f.method !== 0 && f.method !== 8) throw new Error('Unsupported zip compression');
		const h = at(f.pos, 30); return { f, start: f.pos + 30 + h.readUInt16LE(26) + h.readUInt16LE(28) };
	};
	return {
		names: [...list.keys()], size: (n) => list.get(n).size, close: () => fs.closeSync(fd),
		read(name) {
			const { f, start } = open(name); if (f.size > maxFile) throw new Error('The zip unpacks to more than the limit');
			const raw = at(start, f.packed); const b = f.method ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, f.size) }) : raw;
			if (b.length !== f.size || (zlib.crc32 && zlib.crc32(b) !== f.crc)) throw new Error('A file in the zip is damaged');
			return b;
		},
		/** The same file in pieces, checked at the end. */
		async *stream(name) {
			const { f, start } = open(name); let n = 0, crc = 0;
			const raw = (function* () { for (let q = 0; q < f.packed; q += STEP) yield at(start + q, Math.min(STEP, f.packed - q)); })(); let out = raw;
			if (f.method) { out = zlib.createInflateRaw({ chunkSize: STEP }); pipeline(Readable.from(raw, { objectMode: false }), out, () => {}); }
			try { for await (const b of out) { n += b.length; if (n > f.size) break; if (zlib.crc32) crc = zlib.crc32(b, crc); yield b; } } catch (x) { throw /^Z_|ERR_STREAM/.test(x.code) ? new Error('A file in the zip is damaged') : x; }
			if (n !== f.size || (zlib.crc32 && crc !== f.crc)) throw new Error('A file in the zip is damaged');
		},
	};
}
/** The same interface over an unpacked folder. */
export function openFolder(dir) {
	const names = fs.readdirSync(dir, { recursive: true }).map(String).filter((n) => fs.lstatSync(dir + '/' + n).isFile());
	return { names, size: (n) => fs.statSync(dir + '/' + n).size, read: (n) => fs.readFileSync(dir + '/' + n), stream: (n) => fs.createReadStream(dir + '/' + n), close() {} };
}
