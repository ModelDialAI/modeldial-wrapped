import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import * as zlib from 'node:zlib';

// fzstd deliberately skips frame checksums. Keep a streaming XXH64 for its
// fallback so corrupt complete frames fail just as they do with native zstd.
const mask = (1n << 64n) - 1n;
const p1 = 11400714785074694791n, p2 = 14029467366897019727n;
const p3 = 1609587929392839161n, p4 = 9650029242287828579n, p5 = 2870177450012600261n;
const rot = (n: bigint, bits: bigint) => ((n << bits) | (n >> (64n - bits))) & mask;
const round = (acc: bigint, n: bigint) => (rot((acc + n * p2) & mask, 31n) * p1) & mask;
class Checksum {
  private lanes = [(p1 + p2) & mask, p2, 0n, (-p1) & mask];
  private pending = Buffer.alloc(0);
  private length = 0;
  push(bytes: Buffer): void {
    this.length += bytes.length;
    const data = this.pending.length ? Buffer.concat([this.pending, bytes]) : bytes;
    let i = 0;
    for (; i + 32 <= data.length; i += 32) for (let lane = 0; lane < 4; lane++) {
      this.lanes[lane] = round(this.lanes[lane], data.readBigUInt64LE(i + lane * 8));
    }
    this.pending = Buffer.from(data.subarray(i));
  }
  digest(): number {
    let h = this.length >= 32 ? this.lanes.reduce((n, lane, i) => (n + rot(lane, [1n, 7n, 12n, 18n][i])) & mask, 0n) : p5;
    if (this.length >= 32) for (const lane of this.lanes) h = ((h ^ round(0n, lane)) * p1 + p4) & mask;
    h = (h + BigInt(this.length)) & mask;
    const data = this.pending; let i = 0;
    for (; i + 8 <= data.length; i += 8) h = (rot(h ^ round(0n, data.readBigUInt64LE(i)), 27n) * p1 + p4) & mask;
    if (i + 4 <= data.length) { h = (rot(h ^ (BigInt(data.readUInt32LE(i)) * p1 & mask), 23n) * p2 + p3) & mask; i += 4; }
    for (; i < data.length; i++) h = rot(h ^ (BigInt(data[i]) * p5 & mask), 11n) * p1 & mask;
    h ^= h >> 33n; h = h * p2 & mask; h ^= h >> 29n; h = h * p3 & mask; h ^= h >> 32n;
    return Number(h & 0xffffffffn);
  }
}

// Split at actual block boundaries, never by searching for magic bytes inside
// compressed data. A new native decoder per frame avoids Node 25 silently
// ending after the first concatenated frame, while retaining bounded memory.
export async function* zstdChunks(path: string, native = true): AsyncGenerator<Buffer> {
  const file = createReadStream(path, { highWaterMark: 256 * 1024 });
  const input = file[Symbol.asyncIterator](); let buffer: Buffer = Buffer.alloc(0); let offset = 0; let frames = 0;
  async function read(n: number, eof = false): Promise<Buffer | undefined> {
    const pieces: Buffer[] = []; let size = 0;
    while (size < n) {
      if (offset === buffer.length) {
        const chunk = await input.next();
        if (chunk.done) {
          if (eof && size === 0) return undefined;
          throw new Error('Truncated Zstandard frame');
        }
        buffer = chunk.value as Buffer; offset = 0;
      }
      const length = Math.min(n - size, buffer.length - offset);
      pieces.push(buffer.subarray(offset, offset + length)); offset += length; size += length;
    }
    return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces, size);
  }
  try {
    for (;;) {
      const magic = await read(4, true);
      if (!magic) { if (!frames) throw new Error('Empty Zstandard stream'); return; }
      frames++;
      const m = magic.readUInt32LE();
      if ((m & 0xfffffff0) === 0x184d2a50) {
        let remaining = (await read(4))!.readUInt32LE();
        while (remaining) { const size = Math.min(remaining, 131072); await read(size); remaining -= size; }
        continue;
      }
      if (m !== 0xfd2fb528) throw new Error('Invalid Zstandard frame');
      const descriptor = (await read(1))!; const flag = descriptor[0];
      // RFC 8878 §3.1.1.1.3: Reserved_bit (bit 3, 0x08) must be 0; Unused_bit (bit 4, 0x10) must be ignored.
      if (flag & 0x08) throw new Error('Invalid Zstandard frame header');
      const single = !!(flag & 0x20); const contentBytes = [single ? 1 : 0, 2, 4, 8][flag >> 6];
      const rest = (await read((single ? 0 : 1) + [0, 1, 2, 4][flag & 3] + contentBytes))!;
      let contentSize: bigint | undefined;
      if (contentBytes) {
        contentSize = 0n;
        for (let i = rest.length - contentBytes; i < rest.length; i++) contentSize |= BigInt(rest[i]) << BigInt((i - rest.length + contentBytes) * 8);
        if (contentBytes === 2) contentSize += 256n;
      }
      const dictBytes = [0, 1, 2, 4][flag & 3];
      const dictOffset = single ? 0 : 1;
      if (rest.subarray(dictOffset, dictOffset + dictBytes).some(byte => byte !== 0)) throw new Error('Zstandard dictionary unavailable');
      const windowBase = single ? 0 : 2 ** (10 + (rest[0] >> 3));
      const maxBlock = single ? Math.min(131072, Number(contentSize!)) : Math.min(131072, windowBase + windowBase / 8 * (rest[0] & 7));
      let expected: number | undefined;
      async function* frame(): AsyncGenerator<Buffer> {
        yield Buffer.concat([magic!, descriptor, rest]);
        let last = false;
        while (!last) {
          const header = (await read(3))!;
          const block = header.readUIntLE(0, 3); const type = block >> 1 & 3; const size = block >>> 3;
          if (type === 3 || size > maxBlock) throw new Error('Invalid Zstandard block');
          yield header; if (size || type === 1) yield (await read(type === 1 ? 1 : size))!;
          last = !!(block & 1);
        }
        if (flag & 4) { const checksum = (await read(4))!; expected = checksum.readUInt32LE(); yield checksum; }
      }
      let outputSize = 0n;
      const create = (zlib as any).createZstdDecompress;
      if (native && create) {
        const compressed = Readable.from(frame()); const decoder = create();
        compressed.on('error', error => decoder.destroy(error)); compressed.pipe(decoder);
        try {
          for await (const chunk of decoder) { outputSize += BigInt(chunk.length); yield chunk as Buffer; }
        } finally { compressed.destroy(); decoder.destroy(); }
      } else {
        const { Decompress } = await import('fzstd'); const hash = flag & 4 ? new Checksum() : undefined;
        let chunks: Buffer[] = [];
        const decoder = new Decompress(chunk => {
          const bytes = Buffer.from(chunk); outputSize += BigInt(bytes.length); hash?.push(bytes); chunks.push(bytes);
        });
        for await (const chunk of frame()) {
          decoder.push(chunk); for (const bytes of chunks) yield bytes; chunks = [];
        }
        decoder.push(new Uint8Array(), true); for (const bytes of chunks) yield bytes;
        if (hash && hash.digest() !== expected) throw new Error('Zstandard checksum mismatch');
      }
      if (contentSize !== undefined && outputSize !== contentSize) throw new Error('Zstandard content size mismatch');
    }
  } finally { file.destroy(); }
}
