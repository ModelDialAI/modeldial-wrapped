import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { largestFirst } from './io.js';
import type { CodexSession } from './codex.js';

export async function scanCodexFiles(paths: string[], options: { workers?: number; progress?: (done: number, total: number) => void } = {}): Promise<{ sessions: CodexSession[]; skipped: number }> {
  const { paths: queue, skipped: statSkipped } = await largestFirst(paths);
  if (!queue.length) return { sessions: [], skipped: statSkipped };
  const workerCount = Math.min(queue.length, options.workers ?? Math.min(availableParallelism(), 8));
  if (!Number.isInteger(workerCount) || workerCount < 1) throw new Error('Invalid worker count');
  const sessions: CodexSession[] = [];
  let cursor = 0; let complete = 0; let skipped = statSkipped;
  const workers: Worker[] = [];
  try {
    await Promise.all(Array.from({ length: workerCount }, () => new Promise<void>((resolve, reject) => {
      const worker = new Worker(new URL('./codex-worker.js', import.meta.url), {
        // Test runners and embedding hosts can supply process-only flags that
        // Worker rejects. The metadata worker needs no inherited CLI flags.
        execArgv: [],
      }); workers.push(worker);
      const next = () => {
        if (cursor === queue.length) { resolve(); return; }
        const index = cursor++; worker.postMessage({ index, path: queue[index] });
      };
      worker.once('error', () => reject(new Error('Codex worker failed')));
      worker.on('message', message => {
        if (message.session) sessions.push(message.session); else skipped++;
        complete++; options.progress?.(complete, queue.length); next();
      });
      next();
    })));
  } finally { await Promise.all(workers.map(worker => worker.terminate())); }
  return { sessions, skipped };
}
