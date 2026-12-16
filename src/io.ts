import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import * as zlib from 'node:zlib';

export async function walk(root: string, accept: (name: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  const queue = [root];
  for (let cursor = 0; cursor < queue.length;) {
    const batch = queue.slice(cursor, cursor + 32); cursor += batch.length;
    const results = await Promise.all(batch.map(async dir => {
      try { return { dir, entries: await readdir(dir, { withFileTypes: true }) }; }
      catch (error: any) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { dir, entries: [] };
        throw error;
      }
    }));
    for (const { dir, entries } of results) for (const item of entries) {
      const p = join(dir, item.name);
      // Agent workspaces can contain entire project checkouts. Dependency and
      // VCS internals never contain native agent usage stores.
      if (item.isDirectory() && !['node_modules', '.git'].includes(item.name)) queue.push(p);
      else if (item.isFile() && accept(item.name)) out.push(p);
    }
  }
  return out.sort();
}

async function* decoded(path: string, force?: 'js' | 'system'): AsyncGenerator<Buffer> {
  if (!/\.zst(?:d)?$/.test(path)) { yield* createReadStream(path, { highWaterMark: 1024 * 1024 }); return; }
  const zstd = (zlib as any).createZstdDecompress;
  if (zstd && !force) {
    const file = createReadStream(path, { highWaterMark: 4 * 1024 * 1024 });
    const stream = file.pipe(zstd({ chunkSize: 8 * 1024 * 1024 }));
    file.on('error', error => stream.destroy(error));
    try { yield* stream; } finally { file.destroy(); stream.destroy(); }
    return;
  }
  if (force !== 'js') {
    const child = spawn('zstd', ['-q', '-d', '-c', '--', path], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const done = new Promise<number | null>((resolve, reject) => {
      child.once('error', reject); child.once('close', resolve);
    });
    // Observe rejection immediately, even while stdout is being consumed.
    void done.catch(() => {});
    let emitted = false;
    try {
      for await (const chunk of child.stdout!) { emitted = true; yield chunk as Buffer; }
      if (await done !== 0) throw new Error('Zstandard decompression failed');
      return;
    } catch (error: any) {
      if (emitted || error.code !== 'ENOENT') throw error;
    } finally { if (child.exitCode === null) child.kill(); }
  }
  const { Decompress } = await import('fzstd');
  let chunks: Uint8Array[] = [];
  const decoder = new Decompress(chunk => { chunks.push(chunk); });
  for await (const compressed of createReadStream(path, { highWaterMark: 256 * 1024 })) {
    decoder.push(compressed as Buffer);
    for (const chunk of chunks) yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    chunks = [];
  }
  decoder.push(new Uint8Array(), true);
  for (const chunk of chunks) yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
}

// Codex bodies can be hundreds of megabytes. Classify from a bounded prefix
// and discard non-metadata lines without decoding or retaining their bodies.
export async function readLines(
  path: string,
  visit: (line: string) => void,
  acceptPrefix?: (prefix: string) => boolean,
  force?: 'js' | 'system',
): Promise<void> {
  let pieces: Buffer[] = [];
  let length = 0;
  let discard = false;
  let classified = false;
  for await (const chunk of decoded(path, force)) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      if (!discard) {
        const part = chunk.subarray(start, end);
        pieces.push(part); length += part.length;
        if (acceptPrefix && !classified && length >= 768) {
          const prefix = pieces.length === 1 ? part.subarray(0, 768) : Buffer.concat(pieces, length).subarray(0, 768);
          classified = true;
          const text = prefix.toString('utf8');
          if (acceptPrefix && !acceptPrefix(text)) { pieces = []; length = 0; discard = true; }
        }
      }
      if (newline >= 0) {
        if (!discard && length > 0) {
          const line = pieces.length === 1 ? pieces[0].toString('utf8') : Buffer.concat(pieces, length).toString('utf8');
          if (!acceptPrefix || acceptPrefix(line.slice(0, 768))) visit(line);
        }
        pieces = []; length = 0; discard = false; classified = false;
      }
      start = end + 1;
    }
  }
  if (!discard && length > 0) {
    const line = Buffer.concat(pieces, length).toString('utf8');
    if (!acceptPrefix || acceptPrefix(line.slice(0, 768))) visit(line);
  }
}

export async function largestFirst(paths: string[]): Promise<{ paths: string[]; skipped: number }> {
  let skipped = 0;
  const items: Array<{ path: string; size: number }> = [];
  await Promise.all(paths.map(async path => {
    try { items.push({ path, size: (await stat(path)).size }); }
    catch { skipped++; }
  }));
  return {
    paths: items.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path)).map(x => x.path),
    skipped,
  };
}
