// SPDX-License-Identifier: Apache-2.0
// A small streaming zip writer (deflate, UTF-8 names, no zip64: under 4 GB and 65,000 files).
// Code by JustSimplyDnaie (https://dnaie.com).
import zlib from 'node:zlib';

function dos(ms) {
	const d = new Date(ms || Date.now());
	const y = Math.max(1980, d.getFullYear());
	return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}
/** write(buffer) receives the zip in order. Call add() per file, then end(). */
export function zipWriter(write) {
	const entries = []; let offset = 0;
	const put = (b) => { write(b); offset += b.length; };
	return {
		add(name, data, mtime) {
			if (entries.length >= 65000) throw new Error('too many files for one zip');
			const nameBuf = Buffer.from(name, 'utf8');
			const crc = zlib.crc32(data) >>> 0;
			const comp = data.length > 64 ? zlib.deflateRawSync(data) : null;
			const useComp = !!comp && comp.length < data.length;
			const body = useComp ? comp : data;
			const { time, date } = dos(mtime);
			const h = Buffer.alloc(30);
			h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(useComp ? 8 : 0, 8);
			h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22);
			h.writeUInt16LE(nameBuf.length, 26); h.writeUInt16LE(0, 28);
			entries.push({ nameBuf, crc, method: useComp ? 8 : 0, time, date, csize: body.length, size: data.length, offset });
			put(h); put(nameBuf); put(body);
		},
		end() {
			const start = offset;
			for (const e of entries) {
				const c = Buffer.alloc(46);
				c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(e.method, 10);
				c.writeUInt16LE(e.time, 12); c.writeUInt16LE(e.date, 14); c.writeUInt32LE(e.crc, 16); c.writeUInt32LE(e.csize, 20); c.writeUInt32LE(e.size, 24);
				c.writeUInt16LE(e.nameBuf.length, 28); c.writeUInt32LE(e.offset, 42);
				put(c); put(e.nameBuf);
			}
			const z = Buffer.alloc(22);
			z.writeUInt32LE(0x06054b50, 0); z.writeUInt16LE(entries.length, 8); z.writeUInt16LE(entries.length, 10); z.writeUInt32LE(offset - start, 12); z.writeUInt32LE(start, 16);
			put(z);
			return entries.length;
		},
	};
}
