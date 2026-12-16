import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { walk, readLines } from './io.js';
import { parseMetadata } from './metadata.js';
import { scanCodexFiles } from './pool.js';
import { reconcileCodex } from './codex.js';
import { AntigravityIndex, ClaudeParser, antigravityIds, antigravityRecord, geminiRecords, grokRecords, openClawRecord, openCodeRecord, retainHighest } from './parsers.js';
import { readAntigravityDatabase, readOpenCodeDatabase, warning } from './sqlite.js';
import { codeBuddyUsage, cursorUsage, dshSessionFile, DshSession, kiroCrewUsage, kiroUsage, latestDshSessions } from './local-usage.js';
import { SOURCES, tokenSum, type ScanResult, type Source, type SourceStats, type UsageRecord } from './types.js';

export interface ScanOptions {
  home?: string;
  env?: Record<string, string | undefined>;
  sources?: Source[];
  workers?: number;
  onProgress?: (source: Source, done: number, total: number) => void;
}
export async function scan(options: ScanOptions = {}): Promise<ScanResult> {
  const home = options.home ?? homedir(); const env = options.env ?? process.env;
  const stats = Object.fromEntries(SOURCES.map(s => [s, { files: 0, records: 0, tokens: 0, elapsedMs: 0, skipped: 0, malformed: 0, warnings: {} }])) as Record<Source, SourceStats>;
  const roots = (values: Array<string | undefined>) => [...new Set(values.filter((v): v is string => !!v))];
  const jsonl = (name: string) => name.endsWith('.jsonl');
  const records: UsageRecord[] = [];
  async function files(source: Source, directories: string[], accept: (name: string) => boolean): Promise<string[]> {
    const paths = new Set<string>();
    for (const root of directories) {
      try { for (const p of await walk(root, accept)) paths.add(p); }
      catch { warning(stats[source], 'directory-unreadable'); }
    }
    return [...paths].sort();
  }
  async function lines(path: string, s: SourceStats, visit: (data: any) => void, prefix?: (prefix: string) => boolean): Promise<void> {
    try {
      await readLines(path, line => {
        let data; try { data = parseMetadata(line); } catch { s.malformed++; return; }
        visit(data);
      }, prefix);
    } catch { s.skipped++; warning(s, 'file-unreadable'); }
  }
  async function source(source: Source): Promise<void> {
    const started = performance.now(); const s = stats[source]; const out = new Map<string, UsageRecord>();
    if (source === 'codex') {
      const homes = roots([join(home, '.codex'), env.CODEX_HOME]);
      const paths = await files(source, homes.flatMap(h => [join(h, 'sessions'), join(h, 'archived_sessions')]), n => /\.jsonl(?:\.zst)?$/.test(n));
      s.files = paths.length;
      const result = await scanCodexFiles(paths, { workers: options.workers, progress: (done, total) => options.onProgress?.(source, done, total) });
      s.skipped += result.skipped;
      if (result.skipped) warning(s, 'file-unreadable', result.skipped);
      s.malformed += result.sessions.reduce((n, session) => n + session.malformed, 0);
      const reconciled = reconcileCodex(result.sessions);
      if (reconciled.replayed) warning(s, 'fork-replay-records-removed', reconciled.replayed);
      if (reconciled.missingParents) warning(s, 'fork-parent-missing', reconciled.missingParents);
      for (const r of reconciled.records) out.set(r.key, r);
    } else if (source === 'claude-code') {
      const directories = roots([join(home, '.claude', 'projects'), join(home, '.config', 'claude', 'projects'), env.CLAUDE_CONFIG_DIR && join(env.CLAUDE_CONFIG_DIR, 'projects')]);
      const paths = await files(source, directories, jsonl); s.files = paths.length;
      const sharedClaude = { parents: new Map<string, string>() };
      for (const path of paths) {
        const parser = new ClaudeParser(basename(path, '.jsonl'), sharedClaude, out);
        await lines(path, s, d => retainHighest(out, parser.observe(d)));
      }
    } else if (source === 'antigravity') {
      const knownSteps = new AntigravityIndex();
      const paths = await files(source, [join(home, '.t3', 'userdata', 'providers', 'antigravity')], n => n === 'transcript.jsonl');
      s.files = paths.length;
      for (const path of paths) {
        const conversation = path.match(/[/\\]brain[/\\]([^/\\]+)/)?.[1] ?? basename(dirname(path));
        await lines(path, s, d => {
          const r = antigravityRecord(d, conversation);
          if (r) {
            const step = d.step_index ?? d.idx;
            knownSteps.retainTranscript(out, r, conversation,
              typeof step === 'number' || (typeof step === 'string' && step !== '') ? [step] : [], antigravityIds(d));
          }
        });
      }
      const databases = await files(source, [join(home, '.gemini', 'antigravity', 'conversations'), join(home, '.gemini', 'antigravity-cli', 'conversations')], n => n.endsWith('.db'));
      s.files += databases.length;
      for (const path of databases) for (const r of await readAntigravityDatabase(path, knownSteps, s)) retainHighest(out, r);
    } else if (source === 'grok') {
      const paths = await files(source, [join(home, '.grok', 'sessions')], n => n === 'updates.jsonl'); s.files = paths.length;
      for (const path of paths) {
        let model = 'grok'; let session = basename(dirname(path));
        try {
          const summary = parseMetadata(await readFile(join(dirname(path), 'summary.json'), 'utf8'));
          model = summary.current_model_id ?? model; session = summary.info?.id ?? session;
        } catch { /* summary is optional */ }
        await lines(path, s, d => { for (const r of grokRecords(d, session, model)) retainHighest(out, r); }, prefix => /"turn_completed"/.test(prefix));
      }
    } else if (source === 'gemini-cli') {
      const paths = (await files(source, [join(home, '.gemini', 'tmp')], n => /\.jsonl?$/.test(n))).filter(p => /[/\\]chats[/\\]/.test(p)); s.files = paths.length;
      for (const path of paths) {
        let session = basename(path).replace(/\.jsonl?$/, ''); let time: unknown;
        if (path.endsWith('.json')) {
          try { const d = parseMetadata(await readFile(path, 'utf8')); for (const r of geminiRecords(d, session)) retainHighest(out, r); }
          catch { s.malformed++; }
        } else await lines(path, s, d => {
          session = d.sessionId ?? session; time = d.startTime ?? time;
          for (const r of geminiRecords(d, session, time)) retainHighest(out, r);
        });
      }
    } else if (source === 'opencode') {
      const root = join(home, '.local', 'share', 'opencode');
      const databases = await files(source, [root], n => n === 'opencode.db'); s.files = databases.length;
      for (const path of databases) for (const r of await readOpenCodeDatabase(path, s)) retainHighest(out, r);
      const paths = await files(source, [join(root, 'storage', 'message')], n => n.endsWith('.json')); s.files += paths.length;
      for (const path of paths) {
        try { retainHighest(out, openCodeRecord(parseMetadata(await readFile(path, 'utf8')))); }
        catch { s.malformed++; }
      }
    } else if (source === 'openclaw') {
      const paths = (await files(source, [join(home, '.openclaw', 'agents')], n => /\.jsonl(?:\.(?:deleted|reset)\..+)?$/.test(n) && !n.includes('.trajectory.jsonl'))).filter(p => /[/\\]sessions[/\\]/.test(p)); s.files = paths.length;
      for (const path of paths) {
        let session = basename(path).split('.jsonl')[0]; let model: string | undefined;
        await lines(path, s, d => {
          if (d.type === 'session' && d.id) session = d.id;
          if (d.type === 'model_change') model = d.modelId ?? d.model;
          retainHighest(out, openClawRecord(d, session, model));
        });
      }
    } else if (source === 'codebuddy') {
      const paths = await files(source, [join(home, '.codebuddy', 'projects')], jsonl);
      s.files = paths.length;
      for (const path of paths) await lines(path, s, d => retainHighest(out, codeBuddyUsage(d, basename(path, '.jsonl'))));
    } else if (source === 'cursor') {
      if (env.CURSOR_USAGE_CSV) {
        s.files = 1;
        try {
          const csv = await readFile(env.CURSOR_USAGE_CSV, 'utf8');
          for (const r of cursorUsage(csv)) out.set(r.key, r);
        } catch { s.skipped++; warning(s, 'cursor-export-unreadable'); }
      }
    } else if (source === 'kiro') {
      const paths = await files(source, [join(home, '.kiro', 'sessions', 'cli')], n => n.endsWith('.json'));
      s.files = paths.length;
      for (const path of paths) {
        try {
          const data = parseMetadata(await readFile(path, 'utf8'));
          const usage = kiroUsage(data, path);
          if (!usage.length) warning(s, 'kiro-no-exact-usage');
          for (const r of usage) retainHighest(out, r);
        } catch { s.malformed++; }
      }
    } else if (source === 'kiro-crew') {
      const root = env.KIROCREW_HOME ?? join(home, '.kiro', 'crew');
      const daily = (name: string) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name);
      let paths = await files(source, [join(root, 'usage', 'tokens')], daily);
      if (!paths.length && !env.KIROCREW_HOME) paths = await files(source, [join(home, '.kirocrew', 'usage', 'tokens')], daily);
      s.files = paths.length;
      for (const path of paths) {
        let index = 0;
        await lines(path, s, d => retainHighest(out, kiroCrewUsage(d, `${basename(path)}:${index++}`)));
      }
    } else if (source === 'dsh') {
      const directories = roots([env.DSH_HOME, join(home, '.dsh')]).map(root => join(root, 'sessions'));
      const paths = latestDshSessions(await files(source, directories, n => dshSessionFile.test(n)));
      s.files = paths.length;
      for (const path of paths) {
        const session = new DshSession(path);
        await lines(path, s, d => retainHighest(out, session.observe(d)));
        if (session.awaitingSeedEnd) warning(s, 'dsh-seed-boundary-missing');
      }
    }
    const result = [...out.values()]; s.records = result.length; s.tokens = result.reduce((n, r) => n + tokenSum(r), 0);
    s.elapsedMs = Math.round(performance.now() - started);
    for (const record of result) records.push(record);
  }
  // Keep the native decompression workers busy while small agent stores scan.
  await Promise.all((options.sources ?? [...SOURCES]).map(source));
  return { records, stats };
}
