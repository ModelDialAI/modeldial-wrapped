import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { CodexParser, isCodexMetadata, reconcileCodex } from '../dist/codex.js';
import { readLines } from '../dist/io.js';
import { geminiRecords, openCodeRecord, retainHighest } from '../dist/parsers.js';
import { assertReport, buildReport, familyOf, normalizeModel } from '../dist/report.js';
import * as cli from '../dist/cli.js';
import { scan } from '../dist/scan.js';
import { sqliteModule } from '../dist/sqlite.js';
import { tokenSum } from '../dist/types.js';

const when = '2026-06-01T12:00:00Z';
const at = seconds => new Date(Date.parse(when) + seconds * 1000).toISOString();
const sum = records => records.reduce((n, r) => n + tokenSum(r), 0);
const permutations = values => values.length ? values.flatMap((v, i) => permutations(values.filter((_, j) => i !== j)).map(rest => [v, ...rest])) : [[]];
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'modeldial-wrapped-audit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function jsonl(root, path, values) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, values.map(value => JSON.stringify(value)).join('\n') + '\n');
}
const raw = { input_tokens: 100, output_tokens: 10, total_tokens: 110 };
const codexEvents = {
  usage: { type: 'token_usage_record', payload: { response_id: 'response', model: 'gpt-test', usage: raw, thread_token_usage: raw } },
  compacted: { type: 'compacted', payload: { compaction_response_id: 'response' } },
  snapshot: { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: raw, last_token_usage: raw } } },
};
for (const order of permutations(['usage', 'compacted', 'snapshot'])) {
  test(`H1 Codex ${order.join(' -> ')} counts one response even with different event timestamps`, () => {
    const parser = new CodexParser();
    order.forEach((kind, index) => parser.observe({ ...codexEvents[kind], timestamp: at(index) }));
    const { records } = reconcileCodex([parser.finish()]);
    assert.equal(sum(records), 110);
    assert.equal(records.length, 1);
    assert.equal(records[0].key, 'response');
  });
}
test('H1 standalone ordinary usage records require a snapshot or a compaction marker', () => {
  // Matches ccusage's pending-only ordinary records, rather than treating
  // every token_usage_record as an independently billable compaction.
  const parser = new CodexParser();
  parser.observe({ ...codexEvents.usage, timestamp: when });
  assert.equal(sum(reconcileCodex([parser.finish()]).records), 0);
});
test('H1 a compaction snapshot cannot consume the next identical independent request', () => {
  const parser = new CodexParser();
  ['usage', 'compacted', 'snapshot'].forEach((kind, index) => parser.observe({ ...codexEvents[kind], timestamp: at(index) }));
  parser.observe({ ...codexEvents.snapshot, timestamp: at(3), payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 200, output_tokens: 20, total_tokens: 220 }, last_token_usage: raw } } });
  const { records } = reconcileCodex([parser.finish()]);
  assert.equal(records.length, 2);
  assert.equal(sum(records), 220);
});

const claudeNode = (uuid, parentUuid, output, seconds, id = 'message') => ({ type: 'assistant', sessionId: 'session', uuid, parentUuid, timestamp: at(seconds), message: { id, model: 'claude-test', usage: { input_tokens: 50, output_tokens: output } } });
for (const order of permutations(['A', 'B', 'C'])) {
  test(`H2 requestless cross-file Claude chain ${order.join(', ')} merges every connected bucket`, async t => {
    const root = await fixture(t);
    const nodes = { A: claudeNode('A', 'user-before', 1, 0), B: claudeNode('B', 'A', 2, 1), C: claudeNode('C', 'B', 3, 2) };
    for (let i = 0; i < order.length; i++) await jsonl(root, `.claude/projects/test/${i}.jsonl`, [nodes[order[i]]]);
    const result = await scan({ home: root, env: {}, sources: ['claude-code'] });
    assert.equal(result.stats['claude-code'].records, 1);
    assert.equal(result.stats['claude-code'].tokens, 53);
    assert.equal(result.records[0].timestamp, Date.parse(when));
  });
}
test('H2 a reused Claude message ID after a user turn stays separate across partial copies', async t => {
  const root = await fixture(t);
  await jsonl(root, '.claude/projects/test/full.jsonl', [claudeNode('A', 'user-before', 1, 0), claudeNode('B', 'A', 2, 1), { type: 'user', uuid: 'user-after' }, claudeNode('D', 'user-after', 4, 4)]);
  await jsonl(root, '.claude/projects/test/copy.jsonl', [claudeNode('B', 'A', 2, 1), claudeNode('C', 'B', 3, 2)]);
  const result = await scan({ home: root, env: {}, sources: ['claude-code'] });
  assert.equal(result.stats['claude-code'].records, 2);
  assert.equal(result.stats['claude-code'].tokens, 107);
});

function varint(value) { const bytes = []; let n = BigInt(value); do { bytes.push(Number(n & 127n) | (n > 127n ? 128 : 0)); n >>= 7n; } while (n); return bytes; }
const vi = (tag, value) => [...varint(tag * 8), ...varint(value)];
const blob = (tag, bytes) => [...varint(tag * 8 + 2), ...varint(bytes.length), ...bytes];
const text = (tag, value) => blob(tag, [...Buffer.from(value)]);
const agUsage = id => [...vi(2, 10), ...vi(3, 5), ...vi(5, 20), ...(id ? text(11, id) : [])];
async function agDatabase(root, { idless = false, retry = true } = {}) {
  const sqlite = await sqliteModule();
  assert.ok(sqlite, 'SQLite is required for the audit regression suite');
  const file = join(root, '.gemini/antigravity/conversations/trajectory.db');
  await mkdir(dirname(file), { recursive: true });
  const db = new sqlite.DatabaseSync(file);
  try {
    db.exec('CREATE TABLE trajectory_meta(trajectory_id TEXT); CREATE TABLE gen_metadata(idx INTEGER, data BLOB)');
    db.prepare('INSERT INTO trajectory_meta VALUES (?)').run('trajectory');
    const chat = [...blob(4, agUsage(idless ? undefined : 'resp-1')), ...(retry ? blob(17, blob(2, agUsage('resp-2'))) : []), ...blob(9, blob(4, vi(1, Date.parse(when) / 1000))), ...text(19, 'gemini-test')];
    db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, Buffer.from([...blob(1, chat), ...vi(2, 1)]));
  } finally { db.close(); }
  return file;
}
const transcriptPath = '.t3/userdata/providers/antigravity/account/antigravity-acp/brain/trajectory/logs/transcript.jsonl';
const agTranscript = { step_index: 1, created_at: when, model: 'gemini-test', input_tokens: 10, cache_read_tokens: 20, output_tokens: 5 };
test('H3 protobuf resp-1 and resp-2 on the SAME step preserve the retry when a transcript covers only resp-1', async t => {
  const root = await fixture(t);
  await agDatabase(root);
  await jsonl(root, transcriptPath, [{ ...agTranscript, response_id: 'resp-1' }]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.tokens, 70);
  assert.equal(result.stats.antigravity.records, 2);
  assert.equal(result.stats.antigravity.warnings['duplicate-conversation-step'], 1);
});
test('H3 ID-less transcript steps still deduplicate protobuf steps that have response IDs', async t => {
  const root = await fixture(t);
  await agDatabase(root, { retry: false });
  await jsonl(root, transcriptPath, [agTranscript]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.tokens, 35);
  assert.equal(result.stats.antigravity.records, 1);
});
test('H3 ID-less protobuf steps still deduplicate transcript steps that have response IDs', async t => {
  const root = await fixture(t);
  await agDatabase(root, { idless: true, retry: false });
  await jsonl(root, transcriptPath, [{ ...agTranscript, response_id: 'response:resp-1' }]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.tokens, 35);
  assert.equal(result.stats.antigravity.records, 1);
});
test('H3 transcript retries on one step retain distinct normalized response identities', async t => {
  const root = await fixture(t);
  await agDatabase(root);
  await jsonl(root, transcriptPath, [{ ...agTranscript, response_id: 'resp-1' }, { ...agTranscript, response_id: 'response:resp-2' }]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.tokens, 70);
  assert.equal(result.stats.antigravity.records, 2);
});
for (const namedFirst of [false, true]) {
  test(`H3 identified and ID-less transcript copies deduplicate with named copy ${namedFirst ? 'first' : 'last'}`, async t => {
    const root = await fixture(t);
    const named = { ...agTranscript, response_id: 'resp-1' };
    const rows = namedFirst ? [named, agTranscript] : [agTranscript, named];
    for (let i = 0; i < rows.length; i++) await jsonl(root, `.t3/userdata/providers/antigravity/account/antigravity-acp/brain/trajectory/${i}/transcript.jsonl`, [rows[i]]);
    const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
    assert.equal(result.stats.antigravity.records, 1);
    assert.equal(result.stats.antigravity.tokens, 35);
  });
}
test('H3 merging an ID-less transcript copy does not consume a later distinct transcript retry', async t => {
  const root = await fixture(t);
  await jsonl(root, transcriptPath, [agTranscript, { ...agTranscript, response_id: 'resp-1' }, { ...agTranscript, response_id: 'resp-2' }]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.records, 2);
  assert.equal(result.stats.antigravity.tokens, 70);
});

test('H4 one-character and 1000-character bodies preserve trailing model, cache writes and response ID', async t => {
  const root = await fixture(t); const results = [];
  for (const size of [1, 1000, 1024 * 1024 + 1]) {
    await jsonl(root, transcriptPath, [{ step_index: 1, created_at: when, input_tokens: 10, cache_read_tokens: 20, output_tokens: 5, body: 'x'.repeat(size), model: 'gemini-3', cache_write_tokens: 8, response_id: 'resp-trailing' }]);
    const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
    assert.equal(result.records[0]?.model, 'gemini-3');
    assert.equal(result.stats.antigravity.tokens, 43);
    results.push(result.records);
  }
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[1], results[2]);
  assert.match(results[2][0].key, /resp-trailing/);
});
test('H4 timestamp and ID after a large body are also retained', async t => {
  const root = await fixture(t);
  await jsonl(root, transcriptPath, [{ step_index: 1, input_tokens: 10, cache_read_tokens: 20, output_tokens: 5, body: 'x'.repeat(1000), model: 'gemini-3', cache_write_tokens: 8, id: 'id-trailing', created_at: when }]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.tokens, 43);
  assert.equal(result.records[0]?.timestamp, Date.parse(when));
  assert.match(result.records[0].key, /id-trailing/);
});

test('H5 Gemini stats.models with a shared result ID keeps both models and deduplicates repeated snapshots', () => {
  const map = new Map();
  const snapshot = { type: 'result', id: 'shared-result', timestamp: when, stats: { models: { 'gemini-a': { tokens: { input: 90, output: 10 } }, 'gemini-b': { tokens: { input: 35, output: 5 } } } } };
  for (let i = 0; i < 2; i++) for (const r of geminiRecords(snapshot, 'session')) retainHighest(map, r);
  assert.equal(map.size, 2);
  assert.equal(sum([...map.values()]), 140);
  assert.deepEqual([...map.values()].map(r => [r.model, tokenSum(r)]), [['gemini-a', 100], ['gemini-b', 40]]);
});
for (const [kind, total, expected] of [['inclusive', 120, 120], ['separate', 125, 125], ['absent', undefined, 125]]) {
  test(`H6 OpenCode ${kind} total counts reasoning once (${expected})`, () => {
    const r = openCodeRecord({ id: 'message', modelID: 'gpt-test', time: { created: Date.parse(when) }, tokens: { input: 100, output: 20, reasoning: 5, ...(total === undefined ? {} : { total }) } });
    assert.equal(tokenSum(r), expected);
  });
}

const reportRecord = model => ({ source: 'codex', model, timestamp: Date.parse(when), key: 'synthetic', input: 100, cacheRead: 0, cacheWrite: 0, output: 0 });
const opts = { year: 2026, tz: 'UTC', now: new Date('2027-01-01') };
test('H7 legitimate model versions and colon aliases stay intact throughout the MD26 contract', () => {
  for (const model of ['gpt-5.6-sol', 'gpt-x:fast', 'qwen3:32b', 'gemini-4-neon-high', 'claude-opus-5-5', 'qwen3.8-max', 'glm-5.3']) {
    const report = buildReport([reportRecord(model)], opts);
    assert.equal(normalizeModel(model), model);
    assert.equal(report.peakModel, model);
    assert.equal(report.topModels[0].model, model);
    assert.equal(report.recentHighlight.model, model);
    assertReport(report);
  }
});
test('H9 private internal host aliases, domains, wildcards and IPv4 never leak through any model field', () => {
  const labels = ['employee-123.corp.internal', 'employee.local', 'employee.corp', 'employee.lan', 'employee.intra', 'employee.priv', 'employee.localdomain', 'employee.svc', 'employee.cluster', 'employee.com', 'employee.net', 'employee.org', 'employee.io', 'employee.cn', 'employee.dev', 'employee.ai', 'employee.example', '*.corp.internal', '192.168.1.10', '10.0.0.1:8080', 'gpt-employee.corp.internal'];
  for (const model of labels) {
    const report = buildReport([reportRecord(model)], opts);
    const safe = normalizeModel(model);
    assert.match(safe, /^private-model-[a-f0-9]{12}$/);
    assert.equal(normalizeModel(model), safe);
    assert.equal(familyOf(safe), 'other');
    assert.equal(report.peakModel, safe);
    assert.deepEqual(report.topModels, [{ model: safe, family: 'other', tokens: 100 }]);
    assert.equal(report.recentHighlight.model, safe);
    assert.equal(report.recentHighlight.family, 'other');
    assert.equal(JSON.stringify(report).includes(model), false);
    assertReport(report);
    for (const field of ['peakModel', 'topModels', 'recentHighlight']) {
      const copy = structuredClone(report);
      if (field === 'peakModel') copy.peakModel = model;
      else if (field === 'topModels') copy.topModels[0].model = model;
      else copy.recentHighlight.model = model;
      assert.throws(() => assertReport(copy));
    }
  }
});

test('M4 every coverage-impacting counter or warning produces a partial-coverage notice without verbose mode', () => {
  const stats = () => ({ files: 1, records: 0, tokens: 0, elapsedMs: 0, skipped: 0, malformed: 0, warnings: {} });
  for (const issue of ['skipped', 'malformed', 'directory-unreadable', 'fork-parent-missing', 'generation-timestamp-missing', 'protobuf-metadata-skipped', 'sqlite-unavailable', 'sqlite-read-failed', 'sqlite-unsupported-schema']) {
    const s = stats();
    if (issue === 'skipped' || issue === 'malformed') s[issue] = 1;
    else s.warnings[issue] = 1;
    assert.match(cli.coverageNotice('antigravity', s), /partial scan coverage/);
    assert.match(cli.coverageNotice('antigravity', s), /0 records found/);
  }
  assert.equal(cli.coverageNotice('antigravity', stats()), undefined);
  const complete = stats(); complete.warnings['duplicate-conversation-step'] = 1;
  assert.equal(cli.coverageNotice('antigravity', complete), undefined);
});
test('M4 actual CLI stderr distinguishes zero complete records from malformed partial coverage', async t => {
  const root = await fixture(t);
  const env = { ...process.env, HOME: root, USERPROFILE: root, CODEX_HOME: '', CLAUDE_CONFIG_DIR: '' };
  const args = ['dist/cli.js', '--sources', 'claude-code', '--json', '--tz', 'UTC'];
  let run = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.equal(JSON.parse(run.stdout).totals.tokens, 0);
  assert.match(run.stderr, /0 records found/);
  assert.doesNotMatch(run.stderr, /partial scan coverage/);
  await jsonl(root, '.claude/projects/test/broken.jsonl', []);
  await writeFile(join(root, '.claude/projects/test/broken.jsonl'), '{broken\n');
  run = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.equal(JSON.parse(run.stdout).totals.tokens, 0);
  assert.match(run.stderr, /0 records found.*partial scan coverage/);
  assert.match(run.stderr, /malformed/);
  assert.equal(run.stderr.includes(root), false);
});
test('H7/H9 CLI file export keeps colon aliases, redacts private models and reports metadata-only privacy honestly', async t => {
  const root = await fixture(t);
  await jsonl(root, '.claude/projects/test/log.jsonl', [claudeNode('A', 'user', 1, 0)]);
  const file = join(root, '.claude/projects/test/log.jsonl');
  const nodes = [claudeNode('A', 'user', 1, 0, 'first'), claudeNode('B', 'A', 3, 1, 'second')];
  nodes[0].message.model = 'gpt-x:fast'; nodes[1].message.model = 'employee-123.corp.internal';
  await writeFile(file, nodes.map(d => JSON.stringify(d)).join('\n'));
  const out = join(root, 'md26.json');
  const run = spawnSync(process.execPath, ['dist/cli.js', '--sources', 'claude-code', '--tz', 'UTC', '--out', out], { env: { ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' }, encoding: 'utf8' });
  assert.equal(run.status, 0);
  const report = JSON.parse(await readFile(out, 'utf8'));
  assert.ok(report.topModels.some(r => r.model === 'gpt-x:fast'));
  assert.equal(run.stdout.includes('employee-123.corp.internal'), false);
  assert.equal(JSON.stringify(report).includes('employee-123.corp.internal'), false);
  assert.match(run.stderr, /scans local logs for usage metadata only; never outputs conversation text/);
  assertReport(report);
});

const total2 = { input_tokens: 200, output_tokens: 20, total_tokens: 220 };
const interleavedCodex = {
  usage1: { ...codexEvents.usage, payload: { ...codexEvents.usage.payload, response_id: 'resp-1' } },
  usage2: { ...codexEvents.usage, payload: { ...codexEvents.usage.payload, response_id: 'resp-2', thread_token_usage: total2 } },
  compacted1: { type: 'compacted', payload: { compaction_response_id: 'resp-1' } },
  snapshot1: codexEvents.snapshot,
  snapshot2: { ...codexEvents.snapshot, payload: { type: 'token_count', info: { total_token_usage: total2, last_token_usage: raw } } },
};
for (const order of [
  ['usage1', 'compacted1', 'usage2', 'snapshot1', 'snapshot2'],
  ['snapshot1', 'snapshot2', 'usage1', 'compacted1', 'usage2'],
  ['usage1', 'usage2', 'snapshot1', 'snapshot2'],
]) {
  test(`Round-2 H1 interleaved Codex ${order.join(' -> ')} counts exactly 220`, () => {
    const parser = new CodexParser();
    order.forEach((kind, i) => parser.observe({ ...interleavedCodex[kind], timestamp: at(i) }));
    const { records } = reconcileCodex([parser.finish()]);
    assert.deepEqual(records.map(r => [r.key, tokenSum(r)]).sort(), [['resp-1', 110], ['resp-2', 110]]);
    assert.equal(sum(records), 220);
  });
}
test('Round-2 H1 all 120 two-request/compaction permutations pair by cumulative identity', () => {
  for (const order of permutations(Object.keys(interleavedCodex))) {
    const parser = new CodexParser();
    order.forEach((kind, i) => parser.observe({ ...interleavedCodex[kind], timestamp: at(i) }));
    const { records } = reconcileCodex([parser.finish()]);
    assert.deepEqual(records.map(r => [r.key, tokenSum(r)]).sort(), [['resp-1', 110], ['resp-2', 110]], order.join(' -> '));
  }
});
test('Round-2 H1 conflicting cumulative values never fall back to identical single-request usage', () => {
  const parser = new CodexParser();
  parser.observe({ ...interleavedCodex.usage2, timestamp: when });
  parser.observe({ type: 'compacted', payload: { compaction_response_id: 'resp-2' } });
  parser.observe({ ...interleavedCodex.snapshot1, timestamp: at(1) });
  parser.observe({ ...interleavedCodex.snapshot2, timestamp: at(2) });
  const { records } = reconcileCodex([parser.finish()]);
  assert.equal(records.length, 2);
  assert.equal(sum(records), 220);
});
for (const snapshotFirst of [false, true]) {
  test(`Round-2 H1 missing cumulative counters use one-to-one FIFO matching (${snapshotFirst ? 'snapshots first' : 'usage first'})`, () => {
    const parser = new CodexParser();
    const usage = id => ({ type: 'token_usage_record', timestamp: when, payload: { response_id: id, usage: raw } });
    const snapshot = { type: 'event_msg', timestamp: at(1), payload: { type: 'token_count', info: { last_token_usage: raw } } };
    const rows = snapshotFirst ? [snapshot, snapshot, usage('resp-1'), usage('resp-2')] : [usage('resp-1'), usage('resp-2'), snapshot, snapshot];
    rows.forEach(d => parser.observe(d));
    const { records } = reconcileCodex([parser.finish()]);
    assert.deepEqual(records.map(r => r.key).sort(), ['resp-1', 'resp-2']);
    assert.equal(sum(records), 220);
  });
}

for (const order of permutations(['A', 'B', 'C'])) {
  for (const crossFile of [false, true]) {
    test(`Round-2 H2 mixed requestId Claude chain ${order.join(', ')} (${crossFile ? 'cross-file' : 'single file'}) counts 53`, async t => {
      const root = await fixture(t);
      const nodes = { A: claudeNode('A', 'user-before', 1, 0), B: { ...claudeNode('B', 'A', 2, 1), requestId: 'r' }, C: claudeNode('C', 'B', 3, 2) };
      if (crossFile) for (let i = 0; i < order.length; i++) await jsonl(root, `.claude/projects/test/${i}.jsonl`, [nodes[order[i]]]);
      else await jsonl(root, '.claude/projects/test/log.jsonl', order.map(id => nodes[id]));
      const result = await scan({ home: root, env: {}, sources: ['claude-code'] });
      assert.equal(result.stats['claude-code'].records, 1);
      assert.equal(result.stats['claude-code'].tokens, 53);
      assert.equal(result.records[0].timestamp, Date.parse(when));
    });
    test(`Round-2 H2 distinct explicit requests stay separate for ${order.join(', ')} (${crossFile ? 'cross-file' : 'single file'})`, async t => {
      const root = await fixture(t);
      const nodes = { A: { ...claudeNode('A', 'user-before', 1, 0), requestId: 'r1' }, B: { ...claudeNode('B', 'A', 2, 1), requestId: 'r2' }, C: claudeNode('C', 'B', 3, 2) };
      if (crossFile) for (let i = 0; i < order.length; i++) await jsonl(root, `.claude/projects/test/${i}.jsonl`, [nodes[order[i]]]);
      else await jsonl(root, '.claude/projects/test/log.jsonl', order.map(id => nodes[id]));
      const result = await scan({ home: root, env: {}, sources: ['claude-code'] });
      assert.deepEqual(result.records.map(r => tokenSum(r)).sort((a, b) => a - b), [51, 53]);
      assert.equal(result.stats['claude-code'].tokens, 104);
    });
  }
}

for (const [name, rows, database] of [
  ['both named transcript responses plus both SQLite responses', [{ ...agTranscript, response_id: 'resp-1' }, { ...agTranscript, response_id: 'resp-2' }], true],
  ['one anonymous transcript slot plus two SQLite responses', [agTranscript], true],
  ['one anonymous slot upgraded to resp-1 plus two SQLite responses', [agTranscript, { ...agTranscript, response_id: 'resp-1' }], true],
  ['two transcript responses sharing a request_id', [{ ...agTranscript, response_id: 'resp-1', request_id: 'r' }, { ...agTranscript, response_id: 'resp-2', request_id: 'r' }], false],
]) {
  test(`Round-2 H3 ${name} preserves two responses / 70 tokens`, async t => {
    const root = await fixture(t);
    if (database) await agDatabase(root);
    await jsonl(root, transcriptPath, rows);
    const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
    assert.equal(result.stats.antigravity.tokens, 70);
    assert.equal(result.stats.antigravity.records, 2);
  });
}
test('Round-2 H3 every anonymous/named transcript order consumes one slot and preserves SQLite retries', async t => {
  for (const rows of permutations([agTranscript, { ...agTranscript, response_id: 'resp-1' }, { ...agTranscript, response_id: 'resp-2' }])) {
    const root = await fixture(t);
    await agDatabase(root);
    await jsonl(root, transcriptPath, rows);
    const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
    assert.equal(result.stats.antigravity.tokens, 70);
    assert.equal(result.stats.antigravity.records, 2);
  }
});
test('Round-2 H3 response_id, message_id and id outrank a shared secondary request identity', async t => {
  for (const primary of ['response_id', 'message_id', 'id']) {
    const root = await fixture(t);
    await jsonl(root, transcriptPath, [{ ...agTranscript, [primary]: 'resp-1', requestId: 'shared' }, { ...agTranscript, [primary]: 'resp-2', requestId: 'shared' }]);
    const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
    assert.equal(result.stats.antigravity.tokens, 70, primary);
  }
});
test('Round-2 H3 a request-only copy upgrades once without merging distinct primary responses', async t => {
  const root = await fixture(t);
  await jsonl(root, transcriptPath, [
    { ...agTranscript, step_index: undefined, request_id: 'shared' },
    { ...agTranscript, step_index: undefined, response_id: 'resp-1', request_id: 'shared' },
    { ...agTranscript, step_index: undefined, response_id: 'resp-2', request_id: 'shared' },
  ]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.records, 2);
  assert.equal(result.stats.antigravity.tokens, 70);
});
test('Round-2 H3 an ID-less SQLite primary consumes an anonymous slot before its named retry', async t => {
  const root = await fixture(t);
  await agDatabase(root, { idless: true });
  await jsonl(root, transcriptPath, [agTranscript]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.records, 2);
  assert.equal(result.stats.antigravity.tokens, 70);
});
test('Round-2 H3 two anonymous transcript slots each cover one SQLite response', async t => {
  const root = await fixture(t);
  await agDatabase(root);
  await jsonl(root, transcriptPath, [agTranscript, { ...agTranscript, created_at: at(1) }]);
  const result = await scan({ home: root, env: {}, sources: ['antigravity'] });
  assert.equal(result.stats.antigravity.records, 2);
  assert.equal(result.stats.antigravity.tokens, 70);
});

test('Round-2 H4 IPv6, localhost and multicolon host aliases are redacted in every report field', () => {
  for (const model of ['fd00::1234', '::1', 'fe80::1', '[fd00::1234]:8443:fast', '2001:db8::1', '10.0.0.5', '10.0.0.5:8080:fast', 'employee-123.corp.internal', 'employee.corp.internal:443:fast', 'gw.local:8080:fast', 'localhost:8080']) {
    const report = buildReport([reportRecord(model)], opts);
    const safe = normalizeModel(model);
    assert.match(safe, /^private-model-[a-f0-9]{12}$/, model);
    assert.equal(report.peakModel, safe);
    assert.equal(report.topModels[0].model, safe);
    assert.equal(report.recentHighlight.model, safe);
    assert.equal(report.families.other, 100);
    assert.equal(JSON.stringify(report).includes(model), false);
    for (const field of ['peakModel', 'topModels', 'recentHighlight']) {
      const copy = structuredClone(report);
      if (field === 'peakModel') copy.peakModel = model;
      else if (field === 'topModels') copy.topModels[0].model = model;
      else copy.recentHighlight.model = model;
      assert.throws(() => assertReport(copy), model);
    }
  }
});
test('Round-2 M1 former 16-bit host-156/host-197 collision keeps two private model totals', () => {
  const hosts = ['host-156.corp.internal', 'host-197.corp.internal'];
  assert.equal(crypto.createHash('sha256').update(hosts[0]).digest('hex').slice(0, 4), crypto.createHash('sha256').update(hosts[1]).digest('hex').slice(0, 4));
  const report = buildReport(hosts.map(reportRecord), opts);
  assert.equal(report.modelsCount, 2);
  assert.equal(new Set(report.topModels.map(r => r.model)).size, 2);
  assert.deepEqual(report.topModels.map(r => r.tokens), [100, 100]);
  report.topModels.forEach(r => assert.match(r.model, /^private-model-[a-f0-9]{12}$/));
});
test('Round-2 M1 even a forced 48-bit collision gets stable distinct suffixes in every model field', t => {
  const hash = '123456789abc'.repeat(6);
  t.mock.method(crypto, 'createHash', () => ({ update() { return this; }, digest() { return hash; } }));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const records = ['a.corp.internal', 'b.corp.internal', 'c.corp.internal'].map((model, i) => ({ ...reportRecord(model), input: (i + 1) * 100 }));
  const report = buildReport(records, opts);
  const base = 'private-model-123456789abc';
  assert.equal(report.modelsCount, 3);
  assert.deepEqual(report.topModels.map(r => [r.model, r.tokens]), [[`${base}-3`, 300], [`${base}-2`, 200], [base, 100]]);
  assert.equal(report.peakModel, `${base}-3`);
  assert.equal(report.recentHighlight.model, `${base}-3`);
  assert.deepEqual(buildReport([...records].reverse(), opts), report);
  assertReport(report);
});
test('Round-2 M2 colon aliases survive, drive/empty labels and email/path aliases become unknown', () => {
  for (const model of ['gpt-x:fast', 'o3:high', 'qwen3:32b', 'llama3.2:latest']) {
    assert.equal(normalizeModel(model), model);
    assertReport(buildReport([reportRecord(model)], opts));
  }
  assert.equal(normalizeModel('openai/gpt-5'), 'gpt-5');
  for (const model of ['x:', 'C:', 'c:\\foo', 'c:/gpt-test', 'X:/claude-test', 'user@corp.net', '/Users/employee/model']) {
    assert.equal(normalizeModel(model), 'unknown', model);
    const report = buildReport([reportRecord(model)], opts);
    assert.equal(report.peakModel, 'unknown');
    assert.equal(JSON.stringify(report).includes(model), false);
    report.peakModel = model;
    assert.throws(() => assertReport(report), model);
  }
});

test('Round-2 M3 malformed Codex lines reach the parser while large irrelevant envelopes stay on the prefix fast path', async t => {
  const root = await fixture(t);
  const path = join(root, 'codex.jsonl');
  const body = 'SYNTHETIC_BODY'.repeat(200000);
  const ignored = [{ type: 'response_item', payload: { content: body } }, { type: 'event_msg', payload: { type: 'agent_message', message: body } }];
  ignored.forEach(d => assert.equal(isCodexMetadata(JSON.stringify(d).slice(0, 768)), false));
  await writeFile(path, ignored.map(d => JSON.stringify(d)).join('\n') + '\n{broken');
  const parser = new CodexParser();
  const visited = [];
  await readLines(path, line => { visited.push(line); parser.line(line); }, isCodexMetadata);
  assert.deepEqual(visited, ['{broken']);
  assert.equal(parser.finish().malformed, 1);
});
test('Round-2 M3 Codex {broken increments malformed and warns on default CLI stderr', async t => {
  const root = await fixture(t);
  await jsonl(root, '.codex/sessions/broken.jsonl', []);
  await writeFile(join(root, '.codex/sessions/broken.jsonl'), '{broken\n');
  const result = await scan({ home: root, env: {}, sources: ['codex'] });
  assert.ok(result.stats.codex.malformed >= 1);
  const run = spawnSync(process.execPath, ['dist/cli.js', '--sources', 'codex', '--tz', 'UTC'], { env: { ...process.env, HOME: root, USERPROFILE: root, CODEX_HOME: '' }, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.match(run.stderr, /codex: 0 records found; partial scan coverage.*malformed/);
  assert.equal(run.stderr.includes(root), false);
});
test('Round-2 M3 a compaction envelope after a large skipped body still emits its response usage', async t => {
  const root = await fixture(t);
  const compacted = { payload: { message: 'SYNTHETIC_BODY'.repeat(10000), compaction_response_id: 'response' }, type: 'compacted', timestamp: at(1) };
  assert.equal(isCodexMetadata(JSON.stringify(compacted).slice(0, 768)), true);
  await jsonl(root, '.codex/sessions/compaction.jsonl', [{ ...codexEvents.usage, timestamp: when }, compacted]);
  const result = await scan({ home: root, env: {}, sources: ['codex'] });
  assert.equal(result.stats.codex.records, 1);
  assert.equal(result.stats.codex.tokens, 110);
  assert.equal(result.stats.codex.malformed, 0);
  assert.equal(JSON.stringify(result.records).includes('SYNTHETIC_BODY'), false);
});
test('Round-2 M4 both READMEs explain export fields, skipped content, clipboard sync and third-party Agent context', async () => {
  const english = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const chinese = await readFile(new URL('../README.zh-CN.md', import.meta.url), 'utf8');
  for (const text of [english, chinese]) {
    assert.match(text, /YYYY-MM-DD/);
    assert.match(text, /--out md26\.json/);
    assert.match(text, /private-model-<12hex>/);
  }
  assert.match(english, /clipboard history/i);
  assert.match(english, /cloud clipboard/i);
  assert.match(english, /third-party AI Agent/i);
  assert.match(english, /conversation context/i);
  assert.match(english, /daily[\s\S]*monthly/i);
  assert.match(chinese, /剪贴板历史/);
  assert.match(chinese, /云剪贴板/);
  assert.match(chinese, /第三方 AI Agent/);
  assert.match(chinese, /对话上下文/);
  assert.match(chinese, /按日.*按月/);
});

test('Round-3 H1 all 480 partially-missing-cumulative Codex permutations pair exact totals before weak FIFO', () => {
  const variants = [
    ['usage2 missing thread_token_usage', {
      ...interleavedCodex,
      usage2: { type: 'token_usage_record', payload: { response_id: 'resp-2', model: 'gpt-test', usage: raw } },
    }],
    ['usage1 missing thread_token_usage', {
      ...interleavedCodex,
      usage1: { type: 'token_usage_record', payload: { response_id: 'resp-1', model: 'gpt-test', usage: raw } },
    }],
    ['snapshot1 missing total_token_usage', {
      ...interleavedCodex,
      snapshot1: { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: raw } } },
    }],
    ['snapshot2 missing total_token_usage', {
      ...interleavedCodex,
      snapshot2: { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: raw } } },
    }],
  ];
  for (const [label, events] of variants) {
    for (const order of permutations(Object.keys(events))) {
      const parser = new CodexParser();
      order.forEach((kind, i) => parser.observe({ ...events[kind], timestamp: at(i) }));
      const { records } = reconcileCodex([parser.finish()]);
      assert.deepEqual(records.map(r => [r.key, tokenSum(r)]).sort(), [['resp-1', 110], ['resp-2', 110]], `${label}: ${order.join(' -> ')}`);
      assert.equal(sum(records), 220, `${label}: ${order.join(' -> ')}`);
    }
  }
});

test('Round-3 H2 route-prefixed private hosts, IPv4, localhost and IPv6 are redacted while legitimate multi-colon model tags survive', () => {
  for (const model of ['route:gpt-5:fast', 'anthropic.claude-3-5-sonnet-20241022-v2:0']) {
    assert.equal(normalizeModel(model), model, model);
    assertReport(buildReport([reportRecord(model)], opts));
  }
  const leaky = [
    'route:employee.corp.internal:443:fast',
    'route:10.0.0.5:8080:fast',
    'route:localhost:8080:fast',
    'route:fd00::1234:fast',
    'route:[fd00::1234]:443:fast',
    'route:fe80::1%eth0:fast',
  ];
  for (const model of leaky) {
    const safe = normalizeModel(model);
    assert.match(safe, /^private-model-[a-f0-9]{12}$/, model);
    const report = buildReport([reportRecord(model)], opts);
    assert.equal(report.peakModel, safe);
    assert.equal(report.topModels[0].model, safe);
    assert.equal(report.recentHighlight.model, safe);
    assert.equal(JSON.stringify(report).includes(model), false);
    assert.equal(JSON.stringify(report).includes('employee.corp.internal'), false);
    assert.equal(JSON.stringify(report).includes('10.0.0.5'), false);
    assert.equal(JSON.stringify(report).includes('fd00::1234'), false);
    for (const field of ['peakModel', 'topModels', 'recentHighlight']) {
      const copy = structuredClone(report);
      if (field === 'peakModel') copy.peakModel = model;
      else if (field === 'topModels') copy.topModels[0].model = model;
      else copy.recentHighlight.model = model;
      assert.throws(() => assertReport(copy), model);
    }
  }
});
