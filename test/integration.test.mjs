import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm, readFile, stat, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { scan } from '../dist/scan.js';
import { buildReport } from '../dist/report.js';
import { largestFirst, readLines } from '../dist/io.js';
import { scanCodexFiles } from '../dist/pool.js';
import { sqliteModule } from '../dist/sqlite.js';

const when = '2026-05-01T12:00:00Z';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'modeldial-wrapped-test-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  return root;
}
async function json(root, path, data, lines = true) {
  const file = join(root, path); await mkdir(dirname(file), { recursive: true });
  await writeFile(file, (lines ? data.map(d => JSON.stringify(d)).join('\n') : JSON.stringify(data)) + '\n');
  return file;
}
const codex = (id, n) => [{ type: 'session_meta', timestamp: when, payload: { id } }, { type: 'turn_context', payload: { model: 'gpt-fixture' } }, { type: 'event_msg', timestamp: when, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: n, cached_input_tokens: 20, output_tokens: 10, reasoning_output_tokens: 5 } } } }];

test('nine source discovery is read-only and operates on synthetic stores only', async t => {
  const root = await fixture(t);
  await json(root, '.codex/sessions/current.jsonl', codex('current', 100));
  await json(root, '.codex/archived_sessions/archived.jsonl', codex('archived', 200));
  await json(root, 'custom-codex/sessions/environment.jsonl', codex('environment', 40));
  await json(root, '.claude/projects/project/log.jsonl', [{ type: 'assistant', timestamp: when, requestId: 'request', message: { id: 'message', model: 'claude-fixture', usage: { input_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 4, output_tokens: 5 }, content: 'SYNTHETIC_BODY' } }]);
  await json(root, '.config/claude/projects/project/copy.jsonl', [{ type: 'assistant', timestamp: when, requestId: 'request', message: { id: 'message', model: 'claude-fixture', usage: { input_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 4, output_tokens: 7 } } }]);
  const transcript = { step_index: 1, created_at: when, model: 'gemini-fixture', input_tokens: 5, cache_read_tokens: 20, output_tokens: 3, thinking: 'SYNTHETIC_BODY'.repeat(500) };
  await json(root, '.t3/userdata/providers/antigravity/account/antigravity-acp/brain/trajectory/.system_generated/logs/transcript.jsonl', [transcript]);
  await json(root, '.t3/userdata/providers/antigravity/account-copy/antigravity-acp/brain/trajectory/.system_generated/logs/transcript.jsonl', [transcript]);
  await json(root, '.grok/sessions/project/session/updates.jsonl', [{ timestamp: Date.parse(when) / 1000, params: { _meta: { eventId: 'event' }, update: { sessionUpdate: 'turn_completed', usage: { modelUsage: { 'grok-fixture': { inputTokens: 40, cachedReadTokens: 20, outputTokens: 5, reasoningTokens: 4 } } } } } }]);
  await json(root, '.gemini/tmp/project/chats/session.json', { sessionId: 'gemini-session', startTime: when, messages: [{ type: 'gemini', timestamp: when, id: 'message', model: 'gemini-fixture', tokens: { input: 20, cached: 10, output: 4, thoughts: 2, total: 26 } }] }, false);
  await json(root, '.local/share/opencode/storage/message/session/message.json', { id: 'message', sessionID: 'session', modelID: 'gpt-fixture', time: { created: Date.parse(when) }, tokens: { input: 10, output: 4, reasoning: 2, cache: { read: 10 } } }, false);
  const claw = [{ type: 'session', id: 'claw-session' }, { type: 'message', id: 'message', timestamp: when, message: { role: 'assistant', model: 'gpt-fixture', usage: { input: 10, cacheRead: 20, output: 3, totalTokens: 33 } } }];
  await json(root, '.openclaw/agents/agent/sessions/session.jsonl', claw);
  await json(root, '.openclaw/agents/agent/sessions/session.jsonl.reset.synthetic', claw);
  await json(root, '.openclaw/agents/agent/sessions/session.trajectory.jsonl', [{ type: 'model.completed', content: 'SYNTHETIC_BODY' }]);
  const piMessage = (id, stamp, usage) => ({ type: 'message', id, timestamp: stamp, message: { role: 'assistant', model: 'gpt-fixture', content: [{ type: 'text', text: 'SYNTHETIC_BODY' }], usage } });
  const piUsage = { input: 10, output: 4, cacheRead: 20, cacheWrite: 0, totalTokens: 34 };
  const piSession = id => [{ type: 'session', version: 3, id, timestamp: when, cwd: 'SYNTHETIC_BODY' }, { type: 'model_change', id: 'change', timestamp: when, modelId: 'gpt-fixture' }, piMessage('pi-entry', when, piUsage)];
  await json(root, '.pi/agent/sessions/project/session.jsonl', piSession('pi-session'));
  const ompSession = id => [{ type: 'title', v: 1, title: 'SYNTHETIC_BODY' }, { type: 'session', version: 3, id, timestamp: when }, piMessage('omp-entry', when, { input: 5, output: 3, cacheRead: 6, cacheWrite: 0, totalTokens: 14 }), { type: 'model_usage', id: 'omp-entry', timestamp: when, role: 'judge', purpose: 'title', model: 'gpt-fixture', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 } }];
  // OMP copies ancestor entries verbatim into forked sessions and stores real
  // sub-sessions in nested folders of a session; changes.jsonl has no header.
  await json(root, '.omp/agent/sessions/project/session.jsonl', ompSession('omp-session'));
  await json(root, '.omp/agent/sessions/project/child/DelegatedTask.jsonl', [{ type: 'title', v: 1, title: 'SYNTHETIC_BODY' }, { type: 'session', version: 3, id: 'omp-child', timestamp: when, parentSession: '/private/placeholder' }, piMessage('omp-child-entry', when, { input: 7, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 8 })]);
  await json(root, '.omp/agent/sessions/project/session/changes.jsonl', [{ type: 'change', path: '/private/placeholder', after: 'SYNTHETIC_BODY' }]);
  await json(root, '.omp/profiles/alt/agent/sessions/project/profile.jsonl', [{ type: 'session', version: 3, id: 'omp-profile', timestamp: when }, piMessage('profile-entry', when, { input: 4, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 5 })]);
  const before = await stat(join(root, '.codex/sessions/current.jsonl'));
  const result = await scan({ home: root, env: { CODEX_HOME: join(root, 'custom-codex') }, workers: 2 });
  const report = buildReport(result.records, { year: 2026, tz: 'UTC', now: new Date('2027-01-01') });
  assert.equal(report.agentsCount, 9); assert.deepEqual(report.sources, ['antigravity', 'claude-code', 'codex', 'gemini-cli', 'grok', 'omp', 'openclaw', 'opencode', 'pi']);
  assert.equal(report.totals.tokens, 370 + 34 + 28 + 45 + 26 + 26 + 33 + 34 + 14 + 2 + 8 + 5);
  const after = await stat(join(root, '.codex/sessions/current.jsonl'));
  assert.equal(before.mtimeMs, after.mtimeMs); assert.equal(before.size, after.size);
  assert.equal(JSON.stringify(report).includes('SYNTHETIC_BODY'), false);
  assert.equal(result.stats.codex.files, 3); assert.equal(result.stats.openclaw.records, 1);
  assert.equal(result.stats.pi.files, 1); assert.equal(result.stats.pi.records, 1); assert.equal(result.stats.pi.tokens, 34);
  // The fork copy, nested sub-session, and profile session each count once;
  // the duplicated model_usage entry (same id and timestamp) counts once too.
  assert.equal(result.stats.omp.files, 4); assert.equal(result.stats.omp.records, 4); assert.equal(result.stats.omp.tokens, 14 + 2 + 8 + 5);
  assert.equal(JSON.stringify(result.records).includes('placeholder'), false);
});

test('empty roots and unknown optional SQLite availability do not invent usage', async t => {
  const root = await fixture(t); const result = await scan({ home: root, env: {} });
  assert.equal(result.records.length, 0);
  assert.equal(buildReport(result.records, { year: 2026, tz: 'UTC' }).totals.tokens, 0);
});

test('streaming JSONL skips large bodies and handles CRLF and an unterminated final line', async t => {
  const root = await fixture(t); const path = join(root, 'synthetic.jsonl');
  await writeFile(path, `${JSON.stringify({ type: 'body', content: 'SYNTHETIC'.repeat(200000) })}\r\n{"type":"usage","input":5}`);
  const found = [];
  await readLines(path, line => found.push(JSON.parse(line)), prefix => prefix.includes('"usage"'));
  assert.deepEqual(found, [{ type: 'usage', input: 5 }]);
});

test('native and pure-JS Zstandard paths produce identical synthetic metadata', async t => {
  const root = await fixture(t); const data = Buffer.from('{"type":"usage","input":7}\n');
  // A fixed, synthetic zstd frame also runs on Node versions without zstd APIs.
  const encoded = Buffer.from('KLUv/SAb2QAAeyJ0eXBlIjoidXNhZ2UiLCJpbnB1dCI6N30K', 'base64');
  const path = join(root, 'fixture.jsonl.zst'); await writeFile(path, encoded);
  const native = [], pure = [];
  await readLines(path, line => native.push(line)); await readLines(path, line => pure.push(line), undefined, 'js');
  assert.deepEqual(native, [data.toString().trim()]); assert.deepEqual(pure, native);
});

test('read-only SQLite projects OpenCode numeric/model metadata without conversation bodies', async t => {
  const sqlite = await sqliteModule(); if (!sqlite) { t.skip('node:sqlite unavailable on this Node version'); return; }
  const root = await fixture(t); const path = join(root, '.local/share/opencode/opencode.db'); await mkdir(dirname(path), { recursive: true });
  const db = new sqlite.DatabaseSync(path);
  db.exec('CREATE TABLE message(id TEXT, session_id TEXT, time_created INTEGER, data TEXT)');
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('message', 'session', Date.parse(when), JSON.stringify({ role: 'assistant', modelID: 'gpt-fixture', content: 'SYNTHETIC_BODY', tokens: { input: 8, output: 2, reasoning: 1, cache: { read: 10 } } })); db.close();
  const before = await readFile(path);
  const result = await scan({ home: root, env: {}, sources: ['opencode'] });
  assert.equal(result.stats.opencode.tokens, 21); assert.deepEqual(await readFile(path), before);
});

test('Antigravity SQLite JSON metadata and partial transcript merge at step granularity without dropping unmatched DB steps', async t => {
  const sqlite = await sqliteModule(); if (!sqlite) { t.skip('node:sqlite unavailable on this Node version'); return; }
  const root = await fixture(t); const file = join(root, '.gemini/antigravity/conversations/trajectory.db'); await mkdir(dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  db.exec('CREATE TABLE trajectory_meta(trajectory_id TEXT); CREATE TABLE gen_metadata(idx INTEGER, data BLOB)');
  db.prepare('INSERT INTO trajectory_meta VALUES (?)').run('trajectory');
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, Buffer.from(JSON.stringify({ timestamp: when, model: 'gemini-fixture', input_tokens: 10, cache_read_tokens: 20, output_tokens: 5 })));
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(2, Buffer.from(JSON.stringify({ timestamp: when, model: 'gemini-fixture', input_tokens: 10, cache_read_tokens: 20, output_tokens: 5 })));
  db.close();
  let result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.tokens, 70);
  // Partial transcript containing only step 1 must deduplicate step 1 while preserving step 2 from SQLite.
  await json(root, '.t3/userdata/providers/antigravity/account/antigravity-acp/brain/trajectory/.system_generated/logs/transcript.jsonl', [
    { step_index: 1, created_at: when, model: 'gemini-fixture', input_tokens: 10, cache_read_tokens: 20, output_tokens: 5 },
  ]);
  result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.tokens, 70);
  assert.equal(result.stats.antigravity.warnings['duplicate-conversation-step'], 1);
});

test('Claude partial log copies without requestId deduplicate across files even when copy only has streaming chunk #2', async t => {
  const root = await fixture(t);
  const chunk1 = {
    type: 'assistant',
    sessionId: 'sess-a',
    uuid: 'u-chunk-1',
    parentUuid: 'u-user-2',
    timestamp: '2026-05-01T12:05:00Z',
    message: { id: 'msg-shared', role: 'assistant', model: 'claude-fixture', usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 2 } },
  };
  const chunk2 = {
    type: 'assistant',
    sessionId: 'sess-a',
    uuid: 'u-chunk-2',
    parentUuid: 'u-chunk-1',
    timestamp: '2026-05-01T12:05:01Z',
    message: { id: 'msg-shared', role: 'assistant', model: 'claude-fixture', usage: { input_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 5 } },
  };
  await json(root, '.claude/projects/project/full.jsonl', [
    { type: 'assistant', sessionId: 'sess-a', uuid: 'u-earlier', parentUuid: 'u-user-1', timestamp: when, message: { id: 'msg-earlier', role: 'assistant', model: 'claude-fixture', usage: { input_tokens: 6, output_tokens: 4 } } },
    { type: 'user', uuid: 'u-user-2', timestamp: '2026-05-01T12:04:00Z' },
    chunk1,
    chunk2,
  ]);
  // Copy contains ONLY streaming chunk #2 (in both scan orders)
  await json(root, '.config/claude/projects/project/partial-copy.jsonl', [chunk2]);
  const result = await scan({ home: root, env: {}, sources: ['claude-code'] });
  // msg-earlier (10) + msg-shared merged once (15) = 25
  assert.equal(result.stats['claude-code'].tokens, 25);
  assert.equal(result.stats['claude-code'].records, 2);
});

test('Antigravity protobuf response:<id> deduplicates against transcript raw response_id without step_index', async t => {
  const sqlite = await sqliteModule(); if (!sqlite) { t.skip('node:sqlite unavailable on this Node version'); return; }
  const root = await fixture(t);
  const file = join(root, '.gemini/antigravity/conversations/proto-traj.db');
  await mkdir(dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  db.exec('CREATE TABLE trajectory_meta(trajectory_id TEXT); CREATE TABLE gen_metadata(idx INTEGER, data BLOB)');
  db.prepare('INSERT INTO trajectory_meta VALUES (?)').run('proto-traj');
  // Minimal protobuf helpers matching antigravity-proto.ts schema:
  const varint = n => { const out = []; let v = BigInt(n); while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; } out.push(Number(v)); return Buffer.from(out); };
  const fVar = (n, v) => Buffer.concat([varint((n << 3) | 0), varint(v)]);
  const fBytes = (n, b) => Buffer.concat([varint((n << 3) | 2), varint(b.length), b]);
  const makeGenBlob = (stepIdx, respId, secs, inp, read, outTok) => {
    const usageMsg = Buffer.concat([fVar(2, inp), fVar(3, outTok), fVar(5, read), fBytes(11, Buffer.from(respId))]);
    const tsMsg = fVar(1, secs);
    const genMsg = fBytes(4, tsMsg);
    const chatMsg = Buffer.concat([fBytes(4, usageMsg), fBytes(9, genMsg), fBytes(19, Buffer.from('gemini-fixture'))]);
    return Buffer.concat([fBytes(1, chatMsg), fVar(2, stepIdx)]);
  };
  const secs = Math.floor(Date.parse(when) / 1000);
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, makeGenBlob(1, 'resp-1', secs, 10, 20, 5));
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(2, makeGenBlob(2, 'resp-2', secs + 5, 10, 20, 5));
  db.close();
  // Transcript only has resp-1 with response_id (no step_index): must keep resp-2 from protobuf DB -> 2 records / 70 tokens!
  await json(root, '.t3/userdata/providers/antigravity/account/antigravity-acp/brain/proto-traj/.system_generated/logs/transcript.jsonl', [
    { response_id: 'resp-1', created_at: when, model: 'gemini-fixture', input_tokens: 10, cache_read_tokens: 20, output_tokens: 5 },
  ]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.tokens, 70);
  assert.equal(result.stats.antigravity.records, 2);
});

test('Codex file rotation or vanished files mid-scan are skipped cleanly without rejecting', async t => {
  const root = await fixture(t);
  const realFile = await json(root, '.codex/sessions/keep.jsonl', codex('keep', 100));
  const missingFile = join(root, '.codex/sessions/rotated-away.jsonl');
  const ordered = await largestFirst([missingFile, realFile]);
  assert.equal(ordered.skipped, 1);
  assert.deepEqual(ordered.paths, [realFile]);
  const scanned = await scanCodexFiles([missingFile, realFile], { workers: 1 });
  assert.equal(scanned.skipped, 1);
  assert.equal(scanned.sessions.length, 1);
});

test('OpenCode copied v2 fork rows are excluded at a sparse parent boundary', async t => {
  const sqlite = await sqliteModule(); if (!sqlite) { t.skip('node:sqlite unavailable on this Node version'); return; }
  const root = await fixture(t); const path = join(root, '.local/share/opencode/opencode.db'); await mkdir(dirname(path), { recursive: true });
  const db = new sqlite.DatabaseSync(path);
  db.exec('CREATE TABLE session_v2(id TEXT, fork_session_id TEXT, fork_boundary TEXT); CREATE TABLE session_message(id TEXT, session_id TEXT, seq INTEGER, type TEXT, time_created INTEGER, data TEXT)');
  const data = JSON.stringify({ model: { id: 'gpt-fixture' }, tokens: { input: 10, output: 2 } });
  const insert = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)');
  insert.run('parent-first', 'parent', 3, 'assistant', Date.parse(when), data);
  insert.run('parent-boundary', 'parent', 9, 'assistant', Date.parse(when), data);
  insert.run('copied', 'fork', 3, 'assistant', Date.parse(when), data);
  insert.run('new', 'fork', 4, 'assistant', Date.parse(when), data);
  insert.run('failed', 'fork', 5, 'compaction', Date.parse(when), JSON.stringify({ model: { id: 'gpt-fixture' }, status: 'failed', tokens: { input: 30 } }));
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?)').run('fork', 'parent', JSON.stringify({ type: 'before', messageID: 'parent-boundary' })); db.close();
  const result = await scan({ home: root, env: {}, sources: ['opencode'] }); assert.equal(result.stats.opencode.tokens, 36); assert.equal(result.stats.opencode.records, 3);
});

test('CLI help, version, and invalid options do not scan native stores', () => {
  assert.match(execFileSync(process.execPath, ['dist/cli.js', '--help'], { encoding: 'utf8' }), /--sources/);
  assert.equal(execFileSync(process.execPath, ['dist/cli.js', '--version'], { encoding: 'utf8' }).trim(), '0.1.0');
  assert.throws(() => execFileSync(process.execPath, ['dist/cli.js', '--unknown'], { stdio: 'pipe' }), error => error.status === 1 && error.stdout.length === 0);
});

test('npm-style symlink starts the CLI main function', { skip: process.platform === 'win32' }, async t => {
  const root = await fixture(t); const bin = join(root, 'modeldial-wrapped');
  await symlink(join(process.cwd(), 'dist/cli.js'), bin);
  assert.equal(execFileSync(process.execPath, [bin, '--version'], { encoding: 'utf8' }), '0.1.0\n');
});
