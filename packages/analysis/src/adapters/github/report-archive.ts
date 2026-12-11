import { inflateRawSync, crc32 } from 'node:zlib';
/** Extract one named JSON entry in memory. Never write an archive entry to disk. */
export function readReportArchive(archive: Uint8Array, filename: string, maximum = 4000000): unknown {
  const bytes = Buffer.from(archive);
  if (bytes.length > 8000000 || bytes.length < 22 || !/^[A-Za-z0-9_.-]+\.json$/.test(filename) || !Number.isSafeInteger(maximum) || maximum < 1 || maximum > 4000000) throw new Error('Report archive/configuration exceeds its supported bounds.');
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break; }
  if (end < 0 || bytes.readUInt16LE(end + 4) !== 0 || bytes.readUInt16LE(end + 6) !== 0 || bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10)) throw new Error('Invalid or multi-disk report archive.');
  const count = bytes.readUInt16LE(end + 10), directorySize = bytes.readUInt32LE(end + 12), directory = bytes.readUInt32LE(end + 16);
  if (count < 1 || count > 100 || directory + directorySize !== end || directory > bytes.length || directorySize > bytes.length || count === 0xffff) throw new Error('Unsupported ZIP64 or oversized archive directory.');
  let offset = directory, found: Buffer | undefined; const names = new Set<string>();
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('Invalid archive directory entry.');
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10), checksum = bytes.readUInt32LE(offset + 16), compressed = bytes.readUInt32LE(offset + 20), uncompressed = bytes.readUInt32LE(offset + 24), nameSize = bytes.readUInt16LE(offset + 28), extraSize = bytes.readUInt16LE(offset + 30), commentSize = bytes.readUInt16LE(offset + 32), attributes = bytes.readUInt32LE(offset + 38), local = bytes.readUInt32LE(offset + 42), next = offset + 46 + nameSize + extraSize + commentSize;
    if (next > end || flags & 1 || ![0, 8].includes(method) || compressed === 0xffffffff || uncompressed === 0xffffffff || local === 0xffffffff || ((attributes >>> 16) & 0xf000) === 0xa000) throw new Error('Unsupported/encrypted/symlink archive entry.');
    const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset + 46, offset + 46 + nameSize));
    if (!name || name.startsWith('/') || /[\\\x00-\x1f]/.test(name) || name.split('/').some((p, i, parts) => p === '..' || p === '.' || !p && i !== parts.length - 1) || names.has(name)) throw new Error('Unsafe or duplicate archive entry path.'); names.add(name);
    if (local + 30 > directory || bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 6) !== flags || bytes.readUInt16LE(local + 8) !== method) throw new Error('Archive local metadata mismatch.');
    const localNameSize = bytes.readUInt16LE(local + 26), data = local + 30 + localNameSize + bytes.readUInt16LE(local + 28), localName = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(local + 30, local + 30 + localNameSize));
    if (localName !== name || data + compressed > directory || data < local + 30) throw new Error('Archive content bounds/name mismatch.');
    if (name.split('/').at(-1) === filename) {
      if (found || uncompressed < 1 || uncompressed > maximum || compressed > 8000000) throw new Error('Ambiguous or oversized report entry.');
      const encoded = bytes.subarray(data, data + compressed), decoded = method === 0 ? Buffer.from(encoded) : inflateRawSync(encoded, { maxOutputLength: maximum });
      if (decoded.length !== uncompressed || decoded.length > maximum || crc32(decoded) !== checksum) throw new Error('Report content size/checksum mismatch.'); found = decoded;
    }
    offset = next;
  }
  if (offset !== end || !found) throw new Error('The configured report JSON is absent from this bounded archive.');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(found));
}
