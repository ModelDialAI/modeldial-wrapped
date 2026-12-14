import { parentPort } from 'node:worker_threads';
import { CodexParser, isCodexMetadata } from './codex.js';
import { readLines } from './io.js';

parentPort!.on('message', async ({ index, path }: { index: number; path: string }) => {
  try {
    const parser = new CodexParser(path);
    await readLines(path, line => parser.line(line), isCodexMetadata);
    parentPort!.postMessage({ index, session: parser.finish() });
  } catch {
    // File names and exception strings can contain private paths.
    parentPort!.postMessage({ index, error: 'unreadable-or-invalid-zstandard' });
  }
});
