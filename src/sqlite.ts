import { basename } from 'node:path';
import { parseMetadata } from './metadata.js';
import { AntigravityIndex, antigravityIds, antigravityRecord, normalizeAntigravityId, openCodeRecord, retainHighest } from './parsers.js';
import { MAX_DATE_MS, type SourceStats, type UsageRecord } from './types.js';
import { antigravityModel, parseGeneration, parseStep, parseTrajectoryTime, type AgMetadata } from './antigravity-proto.js';

export async function sqliteModule(): Promise<any | undefined> {
  try { return await import('node:sqlite'); } catch { return undefined; }
}
export function warning(stats: SourceStats, key: string, n = 1): void { stats.warnings[key] = (stats.warnings[key] ?? 0) + n; }
function tables(db: any): Set<string> {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row: any) => row.name));
}
function hasColumns(db: any, table: string, required: string[]): boolean {
  const names = new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((row: any) => row.name));
  return required.every(name => names.has(name));
}

export async function readOpenCodeDatabase(path: string, stats: SourceStats): Promise<UsageRecord[]> {
  const sqlite = await sqliteModule();
  if (!sqlite) { warning(stats, 'sqlite-unavailable'); stats.skipped++; return []; }
  let db: any;
  const out = new Map<string, UsageRecord>();
  try {
    db = new sqlite.DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA query_only = ON; BEGIN DEFERRED TRANSACTION');
    const names = tables(db);
    const cutoffs = new Map<string, number>();
    if (names.has('session_v2') && names.has('session_message')
      && hasColumns(db, 'session_v2', ['id', 'fork_session_id', 'fork_boundary'])
      && hasColumns(db, 'session_message', ['id', 'session_id', 'seq'])) {
      for (const fork of db.prepare('SELECT id, fork_session_id, fork_boundary FROM session_v2 WHERE fork_session_id IS NOT NULL AND fork_boundary IS NOT NULL').iterate()) {
        try {
          const boundary = parseMetadata(fork.fork_boundary);
          const row = db.prepare('SELECT seq FROM session_message WHERE session_id = ? AND id = ? LIMIT 1').get(fork.fork_session_id, boundary.messageID);
          if (!row || !['through', 'before'].includes(boundary.type)) { warning(stats, 'fork-boundary-unresolved'); continue; }
          const cutoff = boundary.type === 'through' ? row.seq
            : db.prepare('SELECT MAX(seq) AS seq FROM session_message WHERE session_id = ? AND seq < ?').get(fork.fork_session_id, row.seq)?.seq;
          if (typeof cutoff === 'number') cutoffs.set(fork.id, cutoff);
        } catch { warning(stats, 'fork-boundary-unresolved'); }
      }
    }
    for (const table of ['message', 'session_message']) {
      if (!names.has(table) || !hasColumns(db, table, ['id', 'session_id', 'data', 'time_created'])) continue;
      // SQLite projects ONLY metadata; no message body enters the JS runtime.
      const hasSeq = hasColumns(db, table, ['seq']); const hasType = hasColumns(db, table, ['type']);
      const query = `SELECT id, session_id, time_created, ${hasSeq ? 'seq' : 'NULL'} AS seq, ${hasType ? 'type' : 'NULL'} AS row_type,
        json_object('role', json_extract(data, '$.role'),
        'modelID', json_extract(data, '$.modelID'), 'model', json_extract(data, '$.model'),
        'tokens', json_extract(data, '$.tokens'), 'time', json_extract(data, '$.time'), 'status', json_extract(data, '$.status')) AS usage
        FROM "${table}" WHERE json_valid(data) AND json_type(data, '$.tokens') = 'object'`;
      for (const row of db.prepare(query).iterate()) {
        const cutoff = cutoffs.get(row.session_id);
        if (typeof row.seq === 'number' && cutoff !== undefined && row.seq <= cutoff) continue;
        if (hasType && !['assistant', 'compaction'].includes(row.row_type)) continue;
        const data = parseMetadata(row.usage);
        if (row.row_type === 'compaction' && data.status !== 'completed') continue;
        retainHighest(out, openCodeRecord(data, row.id, row.session_id, row.time_created));
      }
    }
    db.exec('ROLLBACK');
  } catch { warning(stats, 'sqlite-read-failed'); stats.skipped++; }
  finally { db?.close(); }
  return [...out.values()];
}

export async function readZcodeDatabase(path: string, stats: SourceStats): Promise<UsageRecord[]> {
  const sqlite = await sqliteModule();
  if (!sqlite) { warning(stats, 'sqlite-unavailable'); stats.skipped++; return []; }
  let db: any;
  const out = new Map<string, UsageRecord>();
  try {
    db = new sqlite.DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA query_only = ON; BEGIN DEFERRED TRANSACTION');
    const names = tables(db);
    if (!names.has('model_usage') || !hasColumns(db, 'model_usage', ['id', 'model_id', 'input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'])) {
      warning(stats, 'sqlite-unsupported-schema'); stats.skipped++; return [];
    }
    const hasStarted = hasColumns(db, 'model_usage', ['started_at']);
    const hasCompleted = hasColumns(db, 'model_usage', ['completed_at']);
    if (!hasStarted && !hasCompleted) { warning(stats, 'sqlite-unsupported-schema'); stats.skipped++; return []; }
    // SQLite projects ONLY usage metadata; message bodies, prompts and error text never enter the JS runtime.
    const query = `SELECT id, model_id, input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, ${hasStarted ? 'started_at' : 'NULL AS started_at'}, ${hasCompleted ? 'completed_at' : 'NULL AS completed_at'} FROM model_usage`;
    for (const row of db.prepare(query).iterate()) {
      const input = row.input_tokens ?? 0, output = row.output_tokens ?? 0;
      const read = row.cache_read_input_tokens ?? 0, write = row.cache_creation_input_tokens ?? 0;
      if ([input, output, read, write].some(n => typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)) {
        warning(stats, 'usage-bucket-anomaly'); continue;
      }
      // ZCode stores provider-style inclusive input_tokens (total = input + output).
      if (input < read + write) { warning(stats, 'usage-bucket-anomaly'); continue; }
      const uncached = input - read - write; const total = uncached + read + write + output;
      if (!total) continue;
      let time = typeof row.started_at === 'number' && row.started_at > 0 ? row.started_at : NaN;
      if (!Number.isFinite(time)) time = typeof row.completed_at === 'number' && row.completed_at > 0 ? row.completed_at : NaN;
      if (Number.isFinite(time) && time > 0 && time < 1e11) time *= 1000;
      if (!Number.isSafeInteger(time) || time <= 0 || time > MAX_DATE_MS) { warning(stats, 'usage-timestamp-missing'); continue; }
      const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : undefined;
      if (!id) { warning(stats, 'usage-id-missing'); continue; }
      const key = `zcode|usage:${id}`;
      if (out.has(key)) { warning(stats, 'usage-id-duplicate'); continue; }
      const model = typeof row.model_id === 'string' && row.model_id.trim() ? row.model_id : 'unknown';
      out.set(key, { source: 'zcode', model, timestamp: time, key, input: uncached, cacheRead: read, cacheWrite: write, output });
    }
    db.exec('ROLLBACK');
  } catch { warning(stats, 'sqlite-read-failed'); stats.skipped++; }
  finally { db?.close(); }
  return [...out.values()];
}

export async function readAntigravityDatabase(path: string, knownSteps: AntigravityIndex, stats: SourceStats): Promise<UsageRecord[]> {
  const sqlite = await sqliteModule();
  if (!sqlite) { warning(stats, 'sqlite-unavailable'); stats.skipped++; return []; }
  let db: any;
  try {
    db = new sqlite.DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA query_only = ON; BEGIN DEFERRED TRANSACTION');
    const names = tables(db);
    let conversation = basename(path, '.db');
    if (names.has('trajectory_meta') && hasColumns(db, 'trajectory_meta', ['trajectory_id'])) {
      conversation = db.prepare('SELECT trajectory_id FROM trajectory_meta LIMIT 1').get()?.trajectory_id ?? conversation;
    }
    if (!names.has('gen_metadata') || !hasColumns(db, 'gen_metadata', ['idx', 'data'])) { warning(stats, 'sqlite-unsupported-schema'); stats.skipped++; return []; }
    const out = new Map<string, UsageRecord>();
    const newlySeen: Array<{ steps: Array<string | number>; ids: string[]; key: string }> = [];
    const metadata: Array<{ index: number; generation: boolean; data: AgMetadata }> = [];
    let undecoded = 0; let trajectoryTime: number | undefined;
    if (names.has('trajectory_metadata_blob') && hasColumns(db, 'trajectory_metadata_blob', ['data'])) {
      for (const row of db.prepare('SELECT data FROM trajectory_metadata_blob').iterate()) {
        try { trajectoryTime ??= parseTrajectoryTime(row.data); } catch { /* optional timestamp only */ }
      }
    }
    for (const row of db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').iterate()) {
      const bytes = typeof row.data === 'string' ? Buffer.from(row.data) : Buffer.from(row.data ?? []);
      if (bytes[0] === 123) {
        try {
          const parsed = parseMetadata(bytes.toString('utf8'));
          const r = antigravityRecord({ ...parsed, step_index: row.idx }, conversation);
          if (r) {
            const ids = antigravityIds(parsed);
            if (knownSteps.has(conversation, [row.idx], ids)) {
              warning(stats, 'duplicate-conversation-step');
            } else {
              retainHighest(out, r);
              newlySeen.push({ steps: [row.idx], ids, key: r.key });
            }
          }
        }
        catch { stats.malformed++; }
      } else {
        try { metadata.push({ index: row.idx, generation: true, data: parseGeneration(bytes) }); }
        catch { undecoded++; }
      }
    }
    if (names.has('steps') && hasColumns(db, 'steps', ['idx', 'metadata'])) {
      for (const row of db.prepare('SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx').iterate()) {
        try { metadata.push({ index: row.idx, generation: false, data: parseStep(row.metadata) }); }
        catch { undecoded++; }
      }
    }
    const stepTimes = new Map<number, number>();
    for (const row of metadata) if (row.data.timestamp) {
      for (const index of row.generation ? row.data.steps : [row.index]) stepTimes.set(index, Math.min(stepTimes.get(index) ?? Infinity, row.data.timestamp));
    }
    const defaultModel = [...metadata].reverse().find(row => row.data.model)?.data.model;
    for (const row of metadata) {
      const linkedSteps = row.generation ? row.data.steps : [row.index];
      const time = row.data.timestamp ?? linkedSteps.map(step => stepTimes.get(step)).find(Boolean) ?? trajectoryTime;
      if (!time) { if (row.data.usages.length) warning(stats, 'generation-timestamp-missing'); continue; }
      row.data.usages.forEach((u, attempt) => {
        const output = Math.max(u.output, u.visible + u.reasoning);
        if (!u.input && !u.read && !u.write && !output) return;
        const fallback = `${conversation}|${linkedSteps.length ? `step:${linkedSteps[0]}` : `generation:${row.index}`}|attempt:${attempt}`;
        const key = u.ids.length ? `${conversation}|id:${normalizeAntigravityId(u.ids[0])}` : fallback;
        if (knownSteps.has(conversation, linkedSteps, u.ids)) {
          warning(stats, 'duplicate-conversation-step');
          return;
        }
        retainHighest(out, { source: 'antigravity', timestamp: time, model: antigravityModel(u.modelId ?? row.data.modelId, row.data.model ?? defaultModel), key,
          input: u.input, cacheRead: u.read, cacheWrite: u.write, output });
        newlySeen.push({ steps: linkedSteps, ids: u.ids, key });
      });
    }
    if (undecoded) { warning(stats, 'protobuf-metadata-skipped', undecoded); stats.skipped++; }
    for (const seen of newlySeen) knownSteps.add(conversation, seen.steps, seen.ids, seen.key);
    return [...out.values()];
  } catch { warning(stats, 'sqlite-read-failed'); stats.skipped++; return []; }
  finally { db?.close(); }
}
