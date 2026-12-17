import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { scan } from '../dist/scan.js';
import { buildReport, assertReport } from '../dist/report.js';
import { sqliteModule } from '../dist/sqlite.js';
import { coverageNotice } from '../dist/cli.js';

const iso = '2026-05-01T12:00:00.000Z';
const time = Date.parse(iso);
const buckets = r => [r.input, r.cacheRead, r.cacheWrite, r.output];
const opts = { year: 2026, tz: 'UTC', now: new Date('2027-01-01') };

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'modeldial-wrapped-adapters-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function file(root, path, data, lines = false) {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  const nl = String.fromCharCode(10);
  const payload = Buffer.isBuffer(data) || typeof data === 'string' ? data : lines ? data.map(d => JSON.stringify(d)).join(nl) + nl : JSON.stringify(data);
  await writeFile(target, payload);
  return target;
}

test('ZCode reads model_usage read-only with inclusive cache subtraction, attempts and coverage warnings', async t => {
  const sqlite = await sqliteModule(); if (!sqlite) { t.skip('node:sqlite unavailable'); return; }
  const root = await fixture(t);
  const dbPath = join(root, '.zcode/cli/db/db.sqlite'); await mkdir(dirname(dbPath), { recursive: true });
  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(`CREATE TABLE message (id TEXT, data TEXT);
    CREATE TABLE model_usage (id TEXT, logical_request_id TEXT, attempt_index INTEGER DEFAULT 0, session_id TEXT,
      model_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER,
      input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER);
    INSERT INTO message VALUES ('m', 'SYNTHETIC_BODY');`);
  const insert = db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  // Provider-inclusive input: 100 input = 55 uncached + 40 cacheRead + 5 cacheWrite, output 10 -> 110 tokens.
  insert.run('u1', 'req1', 0, 's1', 'marvis/Hy4', 'completed', time, time + 5, 100, 10, 40, 5);
  // A second billable attempt keeps its own ID/buckets.
  insert.run('u2', 'req2', 0, 's1', 'trae-cn/deepseek-v4.1-flash-max', 'completed', time + 1, time + 2, 20, 2, 0, 0);
  // Invalid inclusive arithmetic is skipped with a visible warning.
  insert.run('u3', 'req3', 0, 's1', 'marvis/Hy4', 'completed', time + 2, time + 3, 5, 1, 10, 0);
  // Zero-token rows (error/cancelled) are ignored silently.
  insert.run('u4', 'req4', 0, 's1', 'marvis/Hy4', 'error', time + 3, time + 4, 0, 0, 0, 0);
  // Missing started_at falls back to completed_at.
  insert.run('u5', 'req5', 0, 's1', 'openminds/gpt-6.1-sol', 'completed', null, time + 4, 6, 1, 0, 0);
  // Missing identity surfaces a warning rather than inventing a key.
  insert.run(null, 'req6', 0, 's1', 'marvis/Hy4', 'completed', time + 5, time + 6, 3, 1, 0, 0);
  db.close();
  const before = await readFile(dbPath);
  const result = await scan({ home: root, env: {}, sources: ['zcode'] });
  assert.equal(result.stats.zcode.files, 1);
  assert.equal(result.stats.zcode.records, 3);
  assert.equal(result.stats.zcode.tokens, 110 + 22 + 7);
  assert.equal(result.stats.zcode.warnings['usage-bucket-anomaly'], 1);
  assert.equal(result.stats.zcode.warnings['usage-id-missing'], 1);
  assert.match(coverageNotice('zcode', result.stats.zcode), /partial scan coverage/);
  assert.equal(JSON.stringify(result.records).includes('SYNTHETIC_BODY'), false);
  assert.deepEqual(await readFile(dbPath), before);
  const byKey = Object.fromEntries(result.records.map(r => [r.key, r]));
  assert.deepEqual(buckets(byKey['zcode|usage:u1']), [55, 40, 5, 10]);
  assert.deepEqual(buckets(byKey['zcode|usage:u2']), [20, 0, 0, 2]);
  assert.deepEqual(buckets(byKey['zcode|usage:u5']), [6, 0, 0, 1]);
  assert.equal(byKey['zcode|usage:u5'].timestamp, time + 4);
  assert.equal(byKey['zcode|usage:u1'].model, 'marvis/Hy4');

  const report = buildReport(result.records, opts);
  assert.deepEqual(report.sources, ['zcode']);
  assert.equal(report.totals.tokens, 139);
  assert.equal(report.topModels.find(m => m.model === 'unknown').tokens, 110);
  assert.equal(report.topModels.find(m => m.model === 'deepseek-v4.1-flash-max').tokens, 22);
  assert.equal(report.topModels.find(m => m.model === 'gpt-6.1-sol').tokens, 7);
  assertReport(report);
});

test('ZCode honors ZCODE_HOME/ZCODE_DB and reports unsupported schemas without scanning decoys', async t => {
  const sqlite = await sqliteModule(); if (!sqlite) { t.skip('node:sqlite unavailable'); return; }
  const root = await fixture(t);
  function dbAt(path, withTable = true) {
    mkdirSync(dirname(path), { recursive: true });
    const db = new sqlite.DatabaseSync(path);
    if (withTable) {
      db.exec('CREATE TABLE model_usage (id TEXT, model_id TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, started_at INTEGER)');
      db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?)').run('x', 'marvis/Hy4', 10, 2, 0, 0, time);
    } else db.exec('CREATE TABLE unrelated(id TEXT)');
    db.close();
  }
  const customDb = join(root, 'custom/db.sqlite'); dbAt(customDb);
  let result = await scan({ home: root, env: { ZCODE_DB: customDb }, sources: ['zcode'] });
  assert.equal(result.stats.zcode.tokens, 12); assert.equal(result.stats.zcode.files, 1);
  const homeRoot = join(root, 'zcode-home/cli/db/db.sqlite'); dbAt(homeRoot);
  result = await scan({ home: root, env: { ZCODE_HOME: join(root, 'zcode-home') }, sources: ['zcode'] });
  assert.equal(result.stats.zcode.tokens, 12);
  const bad = join(root, 'bad/db.sqlite'); dbAt(bad, false);
  result = await scan({ home: root, env: { ZCODE_DB: bad }, sources: ['zcode'] });
  assert.equal(result.stats.zcode.records, 0); assert.equal(result.stats.zcode.skipped, 1);
  assert.equal(result.stats.zcode.warnings['sqlite-unsupported-schema'], 1);
  result = await scan({ home: join(root, 'empty-home'), env: { ZCODE_HOME: join(root, 'missing') }, sources: ['zcode'] });
  assert.equal(result.stats.zcode.records, 0); assert.equal(result.stats.zcode.files, 0); assert.equal(result.stats.zcode.skipped, 0);

  // A completed_at-only schema and a zero started_at fallback are both supported; duplicate IDs are visible.
  const completedOnly = join(root, 'completed/db.sqlite'); mkdirSync(dirname(completedOnly), { recursive: true });
  let db = new sqlite.DatabaseSync(completedOnly);
  db.exec('CREATE TABLE model_usage (id TEXT, model_id TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, completed_at INTEGER)');
  db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?)').run('c1', 'glm-5.3-flash', 10, 2, 0, 0, time);
  db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?)').run('c1', 'glm-5.3-flash', 10, 2, 0, 0, time);
  db.close();
  result = await scan({ home: root, env: { ZCODE_DB: completedOnly }, sources: ['zcode'] });
  assert.equal(result.stats.zcode.records, 1); assert.equal(result.stats.zcode.tokens, 12);
  assert.equal(result.stats.zcode.warnings['usage-id-duplicate'], 1);
  const zeroStarted = join(root, 'zero/db.sqlite'); mkdirSync(dirname(zeroStarted), { recursive: true });
  db = new sqlite.DatabaseSync(zeroStarted);
  db.exec('CREATE TABLE model_usage (id TEXT, model_id TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, started_at INTEGER, completed_at INTEGER)');
  db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('z1', 'glm-5.3-flash', 4, 1, 0, 0, 0, time + 6);
  db.close();
  result = await scan({ home: root, env: { ZCODE_DB: zeroStarted }, sources: ['zcode'] });
  assert.equal(result.stats.zcode.records, 1); assert.equal(result.stats.zcode.tokens, 5);
  assert.equal(result.records[0].timestamp, time + 6);
  const noTime = join(root, 'notime/db.sqlite'); mkdirSync(dirname(noTime), { recursive: true });
  db = new sqlite.DatabaseSync(noTime);
  db.exec('CREATE TABLE model_usage (id TEXT, model_id TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER)');
  db.close();
  result = await scan({ home: root, env: { ZCODE_DB: noTime }, sources: ['zcode'] });
  assert.equal(result.stats.zcode.warnings['sqlite-unsupported-schema'], 1);
  assert.equal(result.stats.zcode.skipped, 1);
});

const stepEnd = (messageId, usage, extra = {}) => ({
  type: 'context.append_loop_event', agentId: 'main', time: time + 10,
  event: { type: 'step.end', uuid: `uuid-${messageId}`, turnId: '1', step: 1, finishReason: 'tool_use', usage, messageId, ...extra },
});
const usageRecord = (model, usage, scope, at = time + 15) => ({
  type: 'usage.record', agentId: 'main', model, usage, usageScope: scope, time: at,
});

test('Kimi Code pairs step.end with usage.record, keeps prediction/session scopes and deduplicates copied steps', async t => {
  const root = await fixture(t);
    await file(root, '.kimi-code/sessions/ws/session/agents/main/wire.jsonl', [
    // Prompt body must never be decoded into output.
    { type: 'turn.prompt', agentId: 'main', time: time - 1, input: [{ type: 'text', text: 'SYNTHETIC_BODY=' + 'x'.repeat(100) }], turnId: 1 },
    // Old step.end lacks model; identical turn usage.record supplies model and must count once.
    stepEnd('m1', { inputOther: 10, output: 2, inputCacheRead: 5, inputCacheCreation: 3 }),
    usageRecord('magpie/marvis/Hy4', { inputOther: 10, output: 2, inputCacheRead: 5, inputCacheCreation: 3 }, 'turn', time + 15),
    // Newer step.end carries its own model and has no partner.
    stepEnd('m2', { inputOther: 4, output: 1, inputCacheRead: 0, inputCacheCreation: 0 }, { model: 'auto/gpt-6.1-sol' }),
    // prediction and session scopes are independent billable calls.
    usageRecord('magpie/casa/gpt-6.1-sol', { inputOther: 7, output: 3, inputCacheRead: 0, inputCacheCreation: 0 }, 'prediction', time + 20),
    usageRecord('magpie/openminds/gpt-6.3-astra', { inputOther: 6, output: 0, inputCacheRead: 0, inputCacheCreation: 0 }, 'session', time + 21),
    // Unmatched turn ledger entry remains billable.
    usageRecord('magpie/marvis/Hy4', { inputOther: 2, output: 1, inputCacheRead: 0, inputCacheCreation: 0 }, 'turn', time + 22),
    // Zero-token and invalid-bucket entries: zero drops silently, negative warns.
    usageRecord('magpie/marvis/Hy4', { inputOther: 0, output: 0, inputCacheRead: 0, inputCacheCreation: 0 }, 'turn', time + 23),
    usageRecord('magpie/marvis/Hy4', { inputOther: -1, output: 1, inputCacheRead: 0, inputCacheCreation: 0 }, 'turn', time + 24),
  ], true);
  // A copied session file repeats m2; the global message key must keep it once.
  await file(root, '.kimi-code/sessions/ws/copy/agents/main/wire.jsonl', [
    stepEnd('m2', { inputOther: 4, output: 1, inputCacheRead: 0, inputCacheCreation: 0 }, { model: 'auto/gpt-6.1-sol' }),
  ], true);
  // Legacy Kimi CLI trees must stay untouched by the kimi-code adapter.
  await file(root, '.kimi/sessions/legacy/wire.jsonl', [{ timestamp: time / 1000, message: { type: 'StatusUpdate', payload: { token_usage: { input_other: 9999, output: 1 } } } }], true);
  // Subagent wires are scanned as independent files.
  await file(root, '.kimi-code/sessions/ws/session/agents/agent-0/wire.jsonl', [
    stepEnd('m3', { inputOther: 3, output: 1, inputCacheRead: 0, inputCacheCreation: 0 }, { model: 'magpie/auto/kimi-k3.1-pro' }),
  ], true);
  const result = await scan({ home: root, env: {}, sources: ['kimi-code'] });
  assert.equal(result.stats['kimi-code'].files, 3);
  assert.equal(result.stats['kimi-code'].records, 6);
  assert.equal(result.stats['kimi-code'].tokens, 20 + 5 + 10 + 6 + 3 + 4);
  assert.equal(result.stats['kimi-code'].warnings['usage-bucket-anomaly'], 1);
  assert.equal(JSON.stringify(result.records).includes('SYNTHETIC_BODY'), false);
  const byKey = Object.fromEntries(result.records.map(r => [r.key, r]));
  assert.deepEqual(buckets(byKey['kimi-code|message:m1']), [10, 5, 3, 2]);
  assert.equal(byKey['kimi-code|message:m1'].model, 'magpie/marvis/Hy4');
  assert.equal(byKey['kimi-code|message:m2'].model, 'auto/gpt-6.1-sol');
  assert.equal(byKey['kimi-code|message:m3'].model, 'magpie/auto/kimi-k3.1-pro');
  assert.equal(result.records.filter(r => r.key === 'kimi-code|message:m2').length, 1);
  const report = buildReport(result.records, opts);
  assert.deepEqual(report.sources, ['kimi-code']);
  assert.equal(report.totals.tokens, 48);
  assertReport(report);
});

test('Kimi Code honors KIMI_CODE_HOME and KIMI_CODE_SHARE_DIR overrides', async t => {
  const root = await fixture(t);
  const wire = (model, tokens) => [stepEnd('k1', { inputOther: tokens, output: 0, inputCacheRead: 0, inputCacheCreation: 0 }, { model })];
  await file(root, 'custom/sessions/a/agents/main/wire.jsonl', wire('magpie/marvis/Hy4', 5), true);
  let result = await scan({ home: root, env: { KIMI_CODE_HOME: join(root, 'custom') }, sources: ['kimi-code'] });
  assert.equal(result.stats['kimi-code'].tokens, 5);
  await file(root, 'share/sessions/a/agents/main/wire.jsonl', wire('magpie/marvis/Hy4', 7), true);
  result = await scan({ home: root, env: { KIMI_CODE_SHARE_DIR: join(root, 'share') }, sources: ['kimi-code'] });
  assert.equal(result.stats['kimi-code'].tokens, 7);
  // The default root is not scanned when an explicit override is set.
  await file(root, '.kimi-code/sessions/a/agents/main/wire.jsonl', wire('magpie/marvis/Hy4', 999), true);
  result = await scan({ home: root, env: { KIMI_CODE_HOME: join(root, 'custom') }, sources: ['kimi-code'] });
  assert.equal(result.stats['kimi-code'].tokens, 5);
});

test('Kimi Code paired steps fall back to the ledger timestamp when the step timestamp is unusable', async t => {
  const root = await fixture(t);
  const usage = { inputOther: 2, output: 1, inputCacheRead: 0, inputCacheCreation: 0 };
  await file(root, '.kimi-code/sessions/ws/session/agents/main/wire.jsonl', [
    { ...stepEnd('m4', usage), time: 0 },
    usageRecord('magpie/marvis/Hy4', usage, 'turn', time + 30),
  ], true);
  const result = await scan({ home: root, env: {}, sources: ['kimi-code'] });
  assert.equal(result.stats['kimi-code'].records, 1);
  assert.equal(result.stats['kimi-code'].tokens, 3);
  assert.equal(result.records[0].timestamp, time + 30);
  assert.equal(result.stats['kimi-code'].warnings['usage-timestamp-missing'], undefined);
});
