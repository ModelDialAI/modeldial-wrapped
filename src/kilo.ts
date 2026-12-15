import { dirname, isAbsolute, join } from 'node:path';
import { AgentStore, millis, usageRecord, validCounts, type AgentEnv } from './agent-stores.js';
import { parseMetadata } from './metadata.js';
import { sqliteModule, warning } from './sqlite.js';
import type { SourceStats, UsageRecord } from './types.js';

function kiloRecord(d: any, id: string, time: unknown, s: SourceStats): UsageRecord | undefined {
  if (d.role && d.role !== 'assistant' || !d.tokens) return;
  const t = d.tokens;
  const input = t.input ?? 0, read = t.cache?.read ?? 0, write = t.cache?.write ?? 0, output = t.output ?? 0, reasoning = t.reasoning ?? 0;
  if (!validCounts(s, input, read, write, output, reasoning) || t.total != null && !validCounts(s, t.total)) return;
  const base = input + read + write + output;
  const extra = typeof t.total === 'number' ? Math.min(reasoning, Math.max(0, t.total - base)) : reasoning;
  return usageRecord('kilo-code', d.modelID ?? d.model?.id ?? d.model?.modelID, millis(d.time?.created ?? time), `kilo-code|id:${id}`,
    { input, cacheRead: read, cacheWrite: write, output: output + extra }, s);
}
const names = (db: any): Set<string> => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r: any) => r.name));
const columns = (db: any, table: string): Set<string> => new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((r: any) => r.name));
const has = (cols: Set<string>, required: string[]) => required.every(c => cols.has(c));

const numSql = (expr: string) => `CASE WHEN json_type(data, '${expr}') IN ('integer', 'real') THEN json_extract(data, '${expr}') ELSE NULL END`;
const strSql = (expr: string) => `CASE WHEN json_type(data, '${expr}') = 'text' THEN json_extract(data, '${expr}') ELSE NULL END`;
const badNumSql = (expr: string) => `(json_type(data, '${expr}') IS NOT NULL AND json_type(data, '${expr}') NOT IN ('null', 'integer', 'real'))`;
const badObjSql = (expr: string) => `(json_type(data, '${expr}') IS NOT NULL AND json_type(data, '${expr}') NOT IN ('null', 'object'))`;

// Type-checked scalar SQLite projections ensure non-scalar objects (e.g. forged
// body payloads inside numeric/text slots) never cross from SQLite into JS memory.
const projection = `CASE WHEN ${badObjSql('$.tokens')}
  OR (json_type(data, '$.tokens') = 'object' AND (
    ${badNumSql('$.tokens.input')} OR ${badNumSql('$.tokens.output')} OR ${badNumSql('$.tokens.reasoning')} OR ${badNumSql('$.tokens.total')}
    OR ${badObjSql('$.tokens.cache')}
    OR (json_type(data, '$.tokens.cache') = 'object' AND (${badNumSql('$.tokens.cache.read')} OR ${badNumSql('$.tokens.cache.write')}))
  ))
  OR ${badNumSql('$.cost')}
  OR ${badObjSql('$.time')}
  OR (json_type(data, '$.time') = 'object' AND (${badNumSql('$.time.created')} OR ${badNumSql('$.time.completed')}))
  THEN 1 ELSE 0 END AS bad_shape,
  json_object('role', ${strSql('$.role')},
  'modelID', coalesce(${strSql('$.modelID')}, ${strSql('$.model.id')}, ${strSql('$.model.modelID')}),
  'messageID', ${strSql('$.messageID')},
  'cost', ${numSql('$.cost')},
  'tokens', CASE WHEN json_type(data, '$.tokens') = 'object' THEN json_object(
    'input', ${numSql('$.tokens.input')}, 'output', ${numSql('$.tokens.output')},
    'reasoning', ${numSql('$.tokens.reasoning')}, 'total', ${numSql('$.tokens.total')},
    'cache', CASE WHEN json_type(data, '$.tokens.cache') = 'object' THEN json_object(
      'read', ${numSql('$.tokens.cache.read')}, 'write', ${numSql('$.tokens.cache.write')}) ELSE NULL END) ELSE NULL END,
  'time', json_object('created', ${numSql('$.time.created')}, 'completed', ${numSql('$.time.completed')})) AS usage`;

const PRIORITY_V2 = 3;
const PRIORITY_V1 = 2;
const PRIORITY_JSON = 1;
const PRIORITY_PART_SQLITE = 1;
const PRIORITY_PART_JSON = 0;

interface KiloEntry {
  priority: number;
  id: string;
  sessionId?: string;
  cost?: number;
  timeCompleted?: number;
  partTime?: number;
  messageTime?: number;
  record: UsageRecord;
}
interface KiloMessageMeta {
  priority: number;
  sessionId?: string;
  data: any;
}
interface KiloPart {
  priority: number;
  id: string;
  message: string;
  sessionId?: string;
  data: any;
  time: unknown;
}
interface KiloIndex {
  entries: Map<string, KiloEntry>;
  messages: Map<string, KiloMessageMeta>;
  covered: Set<string>;
  excluded: Set<string>;
  sessionCreated: Map<string, number>;
  parts: KiloPart[];
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function recordSessionCreated(map: Map<string, number>, sessionId: unknown, created: unknown): void {
  if (typeof sessionId !== 'string' || !sessionId) return;
  const ts = finiteNumber(created);
  if (ts === undefined || ts <= 0) return;
  const prev = map.get(sessionId);
  if (prev === undefined || ts < prev) map.set(sessionId, ts);
}
const MOD36 = 0x1000000000n;
const HALF36 = 0x800000000n;
const MASK48 = 0xffffffffffffn;
// Kilo/OpenCode Identifier.create encodes (BigInt(ms) * 0x1000n + counter) in
// 6 bytes (48 bits), truncating above 36 ms-bits (~2.18 yr); descending IDs bitwise-invert it.
function kiloIdDeltaMs(id: string, referenceMs: number, descending = false): number | undefined {
  const match = descending
    ? /^ses_([0-9a-f]{12})[0-9A-Za-z]{14}$/.exec(id)
    : /^(?:msg|prt)_([0-9a-f]{12})[0-9A-Za-z]{14}$/.exec(id);
  if (!match || !Number.isSafeInteger(referenceMs) || referenceMs < 0) return undefined;
  let encoded = BigInt(`0x${match[1]}`);
  if (descending) encoded = (~encoded) & MASK48;
  const idLow = encoded >> 12n;
  const refLow = BigInt(referenceMs) & (MOD36 - 1n);
  let diff = (idLow - refLow + MOD36) % MOD36;
  if (diff >= HALF36) diff -= MOD36;
  return Number(diff);
}
function addMessage(index: KiloIndex, d: any, id: string, time: unknown, s: SourceStats, priority: number, sessionId?: string): void {
  if (index.excluded.has(id) || d.role && d.role !== 'assistant') return;
  const sid = typeof sessionId === 'string' && sessionId ? sessionId : typeof d.sessionID === 'string' && d.sessionID ? d.sessionID : undefined;
  const prevMeta = index.messages.get(id);
  if (!prevMeta || priority > prevMeta.priority) {
    index.messages.set(id, { priority, sessionId: sid ?? prevMeta?.sessionId, data: { ...d, time: { created: d.time?.created ?? time, completed: d.time?.completed } } });
  }
  const r = kiloRecord(d, id, time, s);
  if (!r) return;
  const prev = index.entries.get(r.key);
  if (!prev || priority > prev.priority) {
    index.entries.set(r.key, {
      priority,
      id,
      sessionId: sid ?? prev?.sessionId,
      cost: finiteNumber(d.cost),
      timeCompleted: finiteNumber(d.time?.completed),
      record: r,
    });
  }
  index.covered.add(id);
}

// Kilo's Session.fork() copies pre-fork messages/parts with brand-new IDs,
// preserves timestamps/model/tokens verbatim, and zeroes cost (cost = 0).
// Identify provable fork copies without blindly discarding free-model work.
function deduplicateForkCopies(index: KiloIndex, s: SourceStats): void {
  const groups = new Map<string, KiloEntry[]>();
  for (const entry of index.entries.values()) {
    const r = entry.record;
    const sig = `${r.timestamp}|${entry.timeCompleted ?? ''}|${r.model}|${r.input},${r.cacheRead},${r.cacheWrite},${r.output}`;
    const list = groups.get(sig) ?? [];
    list.push(entry);
    groups.set(sig, list);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const sessions = new Set(group.map(e => e.sessionId).filter((id): id is string => !!id));
    if (sessions.size < 2) continue;
    const hasOriginalCost = group.some(e => e.cost === undefined || e.cost > 0);
    const hasPromptId = group.some(e => {
      const d = kiloIdDeltaMs(e.id, e.record.timestamp, false);
      return d !== undefined && d <= 50;
    });
    const originals: KiloEntry[] = [];
    const copies: KiloEntry[] = [];
    let resolvedEvidence = 0;
    for (const e of group) {
      const sessionStart = e.sessionId ? index.sessionCreated.get(e.sessionId) : undefined;
      const sesDelta = sessionStart === undefined && e.sessionId ? kiloIdDeltaMs(e.sessionId, e.record.timestamp, true) : undefined;
      const predatesSession = sessionStart !== undefined
        ? e.record.timestamp < sessionStart
        : sesDelta !== undefined && sesDelta > 50;
      const idDelta = kiloIdDeltaMs(e.id, e.record.timestamp, false);
      const mintedLater = idDelta !== undefined && (idDelta > 1000 || (hasPromptId && idDelta > 50));
      const partCopiedLater = e.partTime !== undefined && e.messageTime !== undefined && e.partTime > e.messageTime + 1000;
      if (sessionStart !== undefined || sesDelta !== undefined || idDelta !== undefined || (e.partTime !== undefined && e.messageTime !== undefined)) {
        resolvedEvidence++;
      }
      if (e.cost === 0 && (predatesSession || mintedLater || partCopiedLater || hasOriginalCost)) {
        copies.push(e);
      } else {
        originals.push(e);
      }
    }
    if (copies.length > 0) {
      if (originals.length > 0) {
        for (const copy of copies) index.entries.delete(copy.record.key);
        warning(s, 'fork-replay-records-removed', copies.length);
      } else {
        // Parent session was deleted, leaving multiple surviving forks: keep one copy.
        copies.sort((a, b) => {
          const sa = (a.sessionId ? index.sessionCreated.get(a.sessionId) : undefined) ?? Infinity;
          const sb = (b.sessionId ? index.sessionCreated.get(b.sessionId) : undefined) ?? Infinity;
          return sa - sb || a.id.localeCompare(b.id);
        });
        for (const extra of copies.slice(1)) index.entries.delete(extra.record.key);
        if (copies.length > 1) warning(s, 'fork-replay-records-removed', copies.length - 1);
      }
    } else if (group.filter(e => e.cost === 0).length >= 2 && resolvedEvidence < group.length) {
      warning(s, 'fork-boundary-unresolved');
    }
  }
}

export async function readKiloDatabase(path: string, s: SourceStats, index: KiloIndex): Promise<void> {
  const sqlite = await sqliteModule();
  if (!sqlite) { s.skipped++; warning(s, 'sqlite-unavailable'); return; }
  let db: any;
  try {
    db = new sqlite.DatabaseSync(path, { readOnly: true }); db.exec('PRAGMA query_only = ON; BEGIN DEFERRED TRANSACTION');
    const tables = names(db); const cutoffs = new Map<string, number>(); let supported = false;
    if (tables.has('session')) {
      const cols = columns(db, 'session');
      if (has(cols, ['id', 'time_created'])) {
        for (const row of db.prepare('SELECT id, time_created FROM session WHERE id IS NOT NULL AND time_created IS NOT NULL').iterate()) {
          recordSessionCreated(index.sessionCreated, row.id, row.time_created);
        }
      }
    }
    if (tables.has('session_v2')) {
      const cols = columns(db, 'session_v2');
      if (has(cols, ['id', 'fork_session_id'])) {
        const boundaryCol = cols.has('fork_boundary') ? 'fork_boundary' : 'NULL AS fork_boundary';
        for (const fork of db.prepare(`SELECT id, fork_session_id, ${boundaryCol} FROM session_v2 WHERE fork_session_id IS NOT NULL`).iterate()) {
          try {
            if (!tables.has('session_message') || !has(columns(db, 'session_message'), ['id', 'session_id', 'seq'])) throw new Error('No parent boundary');
            const boundary = parseMetadata(fork.fork_boundary);
            const row = db.prepare('SELECT seq FROM session_message WHERE session_id = ? AND id = ? LIMIT 1').get(fork.fork_session_id, boundary.messageID);
            if (typeof row?.seq !== 'number' || !['before', 'through'].includes(boundary.type)) throw new Error('No parent boundary');
            const cutoff = boundary.type === 'through' ? row.seq : db.prepare('SELECT MAX(seq) AS seq FROM session_message WHERE session_id = ? AND seq < ?').get(fork.fork_session_id, row.seq)?.seq;
            cutoffs.set(fork.id, typeof cutoff === 'number' ? cutoff : -Infinity);
          } catch { warning(s, 'fork-boundary-unresolved'); }
        }
      }
    }
    // New projection (v2) outranks v1 and JSON globally across databases.
    for (const [table, priority] of [['session_message', PRIORITY_V2], ['message', PRIORITY_V1]] as const) {
      if (!tables.has(table)) continue; const cols = columns(db, table);
      if (!has(cols, ['id', 'session_id', 'data', 'time_created'])) continue; supported = true;
      s.malformed += db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE NOT json_valid(data)`).get().n;
      const query = `SELECT id, session_id, time_created, ${cols.has('seq') ? 'seq' : 'NULL'} AS seq,
        ${cols.has('type') ? 'type' : 'NULL'} AS row_type, ${strSql('$.role')} AS row_role, ${projection} FROM "${table}"
        WHERE json_valid(data)`;
      for (const row of db.prepare(query).iterate()) {
        const cutoff = cutoffs.get(row.session_id);
        if (cutoff !== undefined && typeof row.seq === 'number' && row.seq <= cutoff) { index.excluded.add(row.id); continue; }
        if (cutoff !== undefined && row.seq === null) warning(s, 'fork-boundary-unresolved');
        if (cols.has('type') && row.row_type !== 'assistant') continue;
        if (row.row_role && row.row_role !== 'assistant') continue;
        if (row.bad_shape) { warning(s, 'usage-bucket-anomaly'); continue; }
        addMessage(index, parseMetadata(row.usage), row.id, row.time_created, s, priority, row.session_id);
      }
    }
    if (tables.has('part')) {
      const cols = columns(db, 'part');
      if (has(cols, ['id', 'message_id', 'data'])) {
        supported = true;
        s.malformed += db.prepare('SELECT COUNT(*) AS n FROM part WHERE NOT json_valid(data)').get().n;
        const sessionCol = cols.has('session_id') ? 'session_id' : 'NULL AS session_id';
        const timeCol = cols.has('time_created') ? 'time_created' : 'NULL AS time_created';
        for (const row of db.prepare(`SELECT id, message_id, ${sessionCol}, ${timeCol}, ${projection}
          FROM part WHERE json_valid(data) AND json_extract(data, '$.type') = 'step-finish' AND json_type(data, '$.tokens') IS NOT NULL`).iterate()) {
          if (row.bad_shape) { warning(s, 'usage-bucket-anomaly'); continue; }
          index.parts.push({ priority: PRIORITY_PART_SQLITE, id: row.id, message: row.message_id, sessionId: row.session_id ?? undefined, data: parseMetadata(row.usage), time: row.time_created });
        }
      }
    }
    if (!supported) { warning(s, 'sqlite-unsupported-schema'); s.skipped++; }
    db.exec('ROLLBACK');
  } catch { s.skipped++; warning(s, 'sqlite-read-failed'); }
  finally { db?.close(); }
}

export async function scanKilo(home: string, env: AgentEnv, s: SourceStats): Promise<UsageRecord[]> {
  const root = join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'kilo'); const store = new AgentStore(s);
  const databases = (await store.files([root], n => /^kilo(?:-.*)?\.db$/.test(n))).filter(path => dirname(path) === root);
  if (env.KILO_DB && env.KILO_DB !== ':memory:') {
    const custom = isAbsolute(env.KILO_DB) ? env.KILO_DB : join(root, env.KILO_DB);
    if (!databases.includes(custom)) databases.unshift(custom);
  }
  s.files += databases.length;
  const index: KiloIndex = { entries: new Map(), messages: new Map(), covered: new Set(), excluded: new Set(), sessionCreated: new Map(), parts: [] };
  for (const path of databases) await readKiloDatabase(path, s, index);
  const sessions = await store.files([join(root, 'storage', 'session')], n => n.endsWith('.json'));
  for (const path of sessions) {
    const d = await store.json(path);
    if (d) recordSessionCreated(index.sessionCreated, d.id, d.time?.created);
  }
  const messages = await store.files([join(root, 'storage', 'message')], n => n.endsWith('.json')); s.files += messages.length;
  for (const path of messages) {
    const d = await store.json(path);
    if (d && typeof d.id === 'string') addMessage(index, d, d.id, d.time?.created, s, PRIORITY_JSON, d.sessionID);
  }
  const parts = await store.files([join(root, 'storage', 'part')], n => n.endsWith('.json')); s.files += parts.length;
  for (const path of parts) {
    const d = await store.json(path);
    if (d?.type === 'step-finish' && typeof d.id === 'string' && typeof d.messageID === 'string') {
      index.parts.push({ priority: PRIORITY_PART_JSON, id: d.id, message: d.messageID, sessionId: typeof d.sessionID === 'string' ? d.sessionID : undefined, data: d, time: d.time?.created });
    }
  }
  for (const part of index.parts) {
    if (index.covered.has(part.message) || index.excluded.has(part.message)) continue;
    const parent = index.messages.get(part.message);
    const messageTime = finiteNumber(parent?.data?.time?.created);
    const partTime = finiteNumber(part.time);
    const r = kiloRecord({ ...part.data, modelID: part.data.modelID ?? parent?.data?.modelID ?? parent?.data?.model?.id ?? parent?.data?.model?.modelID }, part.id, messageTime ?? part.time, s);
    if (!r) continue;
    const prev = index.entries.get(r.key);
    if (!prev || part.priority > prev.priority) {
      index.entries.set(r.key, {
        priority: part.priority,
        id: part.id,
        sessionId: part.sessionId ?? parent?.sessionId,
        cost: finiteNumber(part.data.cost),
        timeCompleted: finiteNumber(parent?.data?.time?.completed ?? part.data.time?.completed),
        partTime,
        messageTime,
        record: r,
      });
    }
  }
  // A copied v2 fork row may have been seen in another database first.
  for (const id of index.excluded) index.entries.delete(`kilo-code|id:${id}`);
  deduplicateForkCopies(index, s);
  return [...index.entries.values()].map(e => e.record);
}
