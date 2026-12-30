import { crc32, inflateRawSync } from 'node:zlib';

export function zipEntries(bytes: Buffer): Map<string, string> {
  const end = bytes.length - 22;
  if (bytes.readUInt32LE(end) !== 0x06054b50) throw new Error('Missing ZIP end record');
  const entries = new Map<string, string>();
  let offset = bytes.readUInt32LE(end + 16);
  for (let index = 0; index < bytes.readUInt16LE(end + 10); index += 1) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('Damaged ZIP directory');
    const nameLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLength);
    const local = bytes.readUInt32LE(offset + 42);
    if (bytes.readUInt32LE(local) !== 0x04034b50) throw new Error(`Damaged ZIP entry ${name}`);
    if (!bytes.subarray(local + 4, local + 30).equals(bytes.subarray(offset + 6, offset + 32))) throw new Error(`ZIP headers differ for ${name}`);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const content = inflateRawSync(bytes.subarray(start, start + bytes.readUInt32LE(offset + 20)));
    if (content.length !== bytes.readUInt32LE(offset + 24) || crc32(content) !== bytes.readUInt32LE(offset + 16)) {
      throw new Error(`Damaged ZIP content ${name}`);
    }
    entries.set(name, content.toString('utf8'));
    offset += 46 + nameLength;
  }
  if (offset !== end) throw new Error('Unexpected ZIP directory length');
  return entries;
}

export function csvRecords(csv: string): Array<Record<string, string>> {
  if (!csv.startsWith('\uFEFF')) throw new Error('Missing byte order mark');
  const rows: string[][] = [[]];
  for (const [, cell = '', separator] of csv.slice(1).matchAll(/"((?:[^"]|"")*)"(;|\r\n)/g)) {
    rows.at(-1)?.push(cell.replaceAll('""', '"'));
    if (separator === '\r\n') rows.push([]);
  }
  const [columns = [], ...records] = rows.slice(0, -1);
  return records.map((cells) => {
    if (cells.length !== columns.length) throw new Error(`Expected ${columns.length} cells, received ${cells.length}`);
    return Object.fromEntries(columns.map((column, index) => [column, cells[index] ?? '']));
  });
}
