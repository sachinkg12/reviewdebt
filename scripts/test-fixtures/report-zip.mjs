import { deflateRawSync, crc32 } from 'node:zlib';
/** Test data only. The checked-in Python-generated fixture checks independent ZIP compatibility. */
export function reportZip(entries) {
  const records=[], directory=[]; let offset=0;
  for(const entry of entries) {
    const name=Buffer.from(entry.name), raw=Buffer.from(entry.text), compressed=deflateRawSync(raw), checksum=crc32(raw), local=Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);local.writeUInt32LE(checksum,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(raw.length,22);local.writeUInt16LE(name.length,26);
    const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(8,10);central.writeUInt32LE(checksum,16);central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(raw.length,24);central.writeUInt16LE(name.length,28);central.writeUInt32LE(entry.attributes??0,38);central.writeUInt32LE(offset,42);
    records.push(local,name,compressed);directory.push(central,name);offset+=local.length+name.length+compressed.length;
  }
  const end=Buffer.alloc(22), central=Buffer.concat(directory);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...records,central,end]);
}
