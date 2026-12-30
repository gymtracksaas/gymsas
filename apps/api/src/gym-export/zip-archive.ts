import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw } from 'node:zlib';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';

const VERSION = 20;
const UTF8_NAMES = 0x0800;
const DEFLATE = 8;

function dosTime(date: Date) {
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    day: ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

export class ZipArchive {
  private readonly parts: Buffer[] = [];
  private readonly directory: Buffer[] = [];
  private size = 0;

  constructor(private readonly createdAt: Date, private readonly maxBytes: number) {}

  private push(part: Buffer): void {
    this.size += part.length;
    if (this.size > this.maxBytes) throw new CustomerDomainError('GYM_EXPORT_TOO_LARGE');
    this.parts.push(part);
  }

  async add(name: string, content: AsyncIterable<string> | Iterable<string>): Promise<void> {
    const packed: Buffer[] = [];
    let checksum = 0;
    let length = 0;
    let packedLength = 0;
    const maxPacked = this.maxBytes - this.size;
    async function* bytes() {
      for await (const text of content) {
        const chunk = Buffer.from(text);
        checksum = crc32(chunk, checksum);
        length += chunk.length;
        yield chunk;
      }
    }
    await pipeline(Readable.from(bytes()), createDeflateRaw({ level: 3 }), async (source: AsyncIterable<Buffer>) => {
      for await (const chunk of source) {
        packedLength += chunk.length;
        if (packedLength > maxPacked) throw new CustomerDomainError('GYM_EXPORT_TOO_LARGE');
        packed.push(chunk);
      }
    });

    const encodedName = Buffer.from(name);
    const { time, day } = dosTime(this.createdAt);
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(VERSION, 0);
    shared.writeUInt16LE(UTF8_NAMES, 2);
    shared.writeUInt16LE(DEFLATE, 4);
    shared.writeUInt16LE(time, 6);
    shared.writeUInt16LE(day, 8);
    shared.writeUInt32LE(checksum, 10);
    shared.writeUInt32LE(packedLength, 14);
    shared.writeUInt32LE(length, 18);
    shared.writeUInt16LE(encodedName.length, 22);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(VERSION, 4);
    shared.copy(entry, 6);
    entry.writeUInt32LE(this.size, 42);
    this.directory.push(entry, encodedName);

    const signature = Buffer.alloc(4);
    signature.writeUInt32LE(0x04034b50, 0);
    for (const part of [signature, shared, encodedName, ...packed]) this.push(part);
  }

  finish(): Buffer[] {
    const start = this.size;
    for (const part of this.directory) this.push(part);
    const entries = this.directory.length / 2;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries, 8);
    end.writeUInt16LE(entries, 10);
    end.writeUInt32LE(this.size - start, 12);
    end.writeUInt32LE(start, 16);
    this.push(end);
    return this.parts;
  }
}
