// Tiny ZIP writer for ADVERSARIAL fixtures (crafts hostile names, symlinks, lying sizes, bad CRCs).
import { deflateRawSync, crc32 } from 'node:zlib';
export function makeZip(entries, { truncate = 0, eocdComment = '' } = {}) {
  const locals = [], central = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8'), data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? ''); const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(data) : data; const crc = e.crc ?? (crc32(data) >>> 0); const uncomp = e.uncomp ?? data.length, comp = e.comp ?? body.length;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(e.flags ?? 0, 6); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp, 18); lh.writeUInt32LE(uncomp, 22); lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, body);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(((e.host ?? 3) << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(e.flags ?? 0, 8); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp, 20); ch.writeUInt32LE(uncomp, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(((e.mode ?? 0o100644) << 16) >>> 0, 38); ch.writeUInt32LE(off, 42);
    central.push(ch, name); off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central), eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  const all = Buffer.concat([...locals, cd, eocd]); return truncate ? all.subarray(0, all.length - truncate) : all;
}
