import test from 'node:test';
import assert from 'node:assert/strict';
import { CodexParser, reconcileCodex, replayedParentLength } from '../dist/codex.js';
import { parseMetadata } from '../dist/metadata.js';
import { ClaudeParser, antigravityRecord, geminiRecords, grokRecords, openClawRecord, openCodeRecord, piRecord, retainHighest } from '../dist/parsers.js';
import { buildReport, assertReport, normalizeModel, validateTimezone } from '../dist/report.js';
import { formatReport } from '../dist/cli.js';
import { tokenSum } from '../dist/types.js';
import { parseGeneration, parseStep } from '../dist/antigravity-proto.js';

const time = '2026-06-01T12:00:00Z';
const usage = (input, read = 0, output = 0, reasoning = 0) => ({ input_tokens: input, cached_input_tokens: read, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output });
const event = (total, last = total, timestamp = time) => ({ type: 'event_msg', timestamp, payload: { type: 'token_count', info: { total_token_usage: total, ...(last ? { last_token_usage: last } : {}) } } });
function session(id, parent, events, started = time, spawned = false) {
  const p = new CodexParser(`${id}.jsonl`);
  p.observe({ type: 'session_meta', timestamp: started, payload: { id, ...(parent ? spawned ? { source: { subagent: { thread_spawn: { parent_thread_id: parent } } } } : { forked_from_id: parent } : {}) } });
  p.observe({ type: 'turn_context', payload: { model: 'gpt-test' } });
  events.forEach(e => p.observe(e));
  return p.finish();
}
const sum = records => records.reduce((n, r) => n + tokenSum(r), 0);

test('metadata projector skips bodies, instructions, paths and unknown keys', () => {
  const d = parseMetadata(JSON.stringify({ type: 'assistant', timestamp: time, cwd: 'private-placeholder', message: { model: 'claude-test', content: [{ text: 'SYNTHETIC_BODY' }], usage: { input_tokens: 3 } }, base_instructions: 'SYNTHETIC_INSTRUCTIONS', extra: 'ignored' }));
  assert.equal(d.message.usage.input_tokens, 3);
  for (const key of ['content', 'cwd', 'base_instructions', 'extra']) assert.equal(JSON.stringify(d).includes(key), false);
  assert.equal(JSON.stringify(d).includes('SYNTHETIC'), false);
  const collision = parseMetadata(JSON.stringify({ type: 'compacted', payload: { message: 'SYNTHETIC_SUMMARY', prompt: 'SYNTHETIC_PROMPT', output: 'SYNTHETIC_BODY' }, messages: ['SYNTHETIC_MESSAGE', { model: 'gpt-test' }], data: 'SYNTHETIC_TOOL_RESULT' }));
  assert.equal(JSON.stringify(collision).includes('SYNTHETIC'), false);
  assert.equal(collision.messages.length, 1);
});
test('Codex inclusive cache, reasoning, duplicate snapshots and monotonic deltas', () => {
  const s = session('alpha', null, [event(usage(100, 60, 10, 6)), event(usage(100, 60, 10, 6)), event(usage(180, 110, 30, 15), null)]);
  const r = reconcileCodex([s]).records;
  assert.equal(r.length, 2);
  assert.deepEqual(r.map(r => [r.input, r.cacheRead, r.output]), [[40, 60, 10], [30, 50, 20]]);
  assert.equal(sum(r), 210);
});
test('Codex counter reset uses last request and keeps independent real work', () => {
  const s = session('alpha', null, [event(usage(100, 50, 10)), event(usage(25, 5, 3), usage(25, 5, 3))]);
  assert.equal(sum(reconcileCodex([s]).records), 138);
});
test('Codex prefix fork replay is removed and genuine continuation preserved', () => {
  const p = session('parent', null, [event(usage(100, 50, 10)), event(usage(300, 150, 30), usage(200, 100, 20))]);
  const c = session('child', 'parent', [event(usage(100, 50, 10)), event(usage(300, 150, 30), usage(200, 100, 20)), event(usage(340, 170, 34), usage(40, 20, 4), '2026-06-02T12:00:00Z')], '2026-06-02T11:00:00Z');
  const r = reconcileCodex([p, c]);
  assert.equal(r.replayed, 2); assert.equal(r.records.length, 3); assert.equal(sum(r.records), 374);
});
test('Codex suffix replay, total-only baseline, and copied session_meta', () => {
  const p = session('parent', null, [event(usage(100, 50, 10)), event(usage(300, 150, 30), usage(200, 100, 20)), event(usage(600, 300, 60), usage(300, 150, 30))]);
  const c = session('child', 'parent', [{ type: 'session_meta', timestamp: time, payload: { id: 'parent' } }, event({ total_tokens: 1 }, { total_tokens: 1 }), event(usage(300, 150, 30), usage(200, 100, 20)), event(usage(600, 300, 60), usage(300, 150, 30)), event(usage(620, 310, 62), usage(20, 10, 2), '2026-06-03T12:00:00Z')], '2026-06-03T11:00:00Z', true);
  assert.equal(c.id, 'child');
  const result = reconcileCodex([p, c]); assert.equal(result.replayed, 2); assert.equal(sum(result.records), 682);
});
test('Codex pure replay with no new turns contributes zero tokens', () => {
  const p = session('parent', null, [event(usage(80, 30, 8)), event(usage(160, 60, 16), usage(80, 30, 8))]);
  const c = session('child', 'parent', [event(usage(80, 30, 8)), event(usage(160, 60, 16), usage(80, 30, 8))], '2026-06-02T12:00:00Z');
  assert.equal(sum(reconcileCodex([p, c]).records), 176);
});
test('Codex missing parent is observable and usage remains intact', () => {
  const c = session('child', 'missing', [event(usage(100, 25, 10))]);
  const r = reconcileCodex([c]); assert.equal(r.missingParents, 1); assert.equal(sum(r.records), 110);
});
test('Codex ownership markers exclude foreign records while keeping child work', () => {
  const c = session('child', 'missing', [
    { type: 'event_msg', timestamp: time, payload: { type: 'thread_settings_applied', thread_id: 'parent' } },
    event(usage(100, 50, 10)),
    { type: 'event_msg', timestamp: time, payload: { type: 'thread_settings_applied', thread_id: 'child' } },
    event(usage(120, 60, 12), usage(20, 10, 2)),
  ]);
  assert.equal(sum(reconcileCodex([c]).records), 22);
});
test('Codex compaction usage records pair with snapshots and standalone compactions', () => {
  const make = id => ({ type: 'token_usage_record', timestamp: time, payload: { thread_id: 'alpha', response_id: id, model: 'gpt-test', usage: usage(20, 10, 2), thread_token_usage: usage(20, 10, 2) } });
  const paired = session('alpha', null, [make('paired'), event(usage(20, 10, 2)), { type: 'compacted', payload: { compaction_response_id: 'paired' } }]);
  const standalone = session('beta', null, [make('standalone'), { type: 'compacted', payload: { compaction_response_id: 'standalone' } }]);
  assert.equal(sum(reconcileCodex([paired, standalone]).records), 44);
});
test('Codex identical requests in independent sessions remain distinct', () => {
  const a = session('alpha', null, [event(usage(20, 10, 2))]);
  const b = session('beta', null, [event(usage(20, 10, 2))]);
  assert.equal(sum(reconcileCodex([a, b]).records), 44);
  assert.equal(sum(reconcileCodex([a, structuredClone(a)]).records), 22);
});
test('prefix/suffix matching does not delete an independent interior match', () => {
  const a = usage(1), b = usage(2), c = usage(3);
  const raw = u => [u.input_tokens, 0, 0, 0, 0, u.total_tokens];
  assert.equal(replayedParentLength([raw(a), raw(b), raw(c)], [raw(b), raw(c), raw(a)]), 2);
  assert.equal(replayedParentLength([raw(a), raw(b), raw(c)], [raw(b), raw(a)]), 0);
});
test('Claude chunks share request identity and exclusive cache buckets', () => {
  const p = new ClaudeParser('synthetic'); const map = new Map();
  for (const output of [1, 9, 5]) retainHighest(map, p.observe({ type: 'assistant', requestId: 'request', timestamp: time, message: { id: 'message', model: 'claude-test', usage: { input_tokens: 4, cache_read_input_tokens: 60, cache_creation_input_tokens: 20, output_tokens: output } } }));
  assert.equal(map.size, 1); assert.equal(sum([...map.values()]), 93);
});
test('Claude requestless chunks link across timestamps but reused IDs after user turns do not', () => {
  const p = new ClaudeParser('synthetic'); const map = new Map();
  const d = (uuid, parentUuid, stamp, output) => ({ type: 'assistant', uuid, parentUuid, timestamp: stamp, message: { id: 'same', model: 'claude-test', usage: { input_tokens: 2, output_tokens: output } } });
  retainHighest(map, p.observe(d('one', null, time, 1)));
  retainHighest(map, p.observe(d('two', 'one', '2026-06-01T12:00:01Z', 4)));
  p.observe({ type: 'user', uuid: 'user' });
  retainHighest(map, p.observe(d('three', 'user', '2026-06-01T12:00:02Z', 5)));
  assert.equal(map.size, 2); assert.equal(sum([...map.values()]), 13);
});
test('Antigravity transcript buckets are disjoint and conversation/step copies deduplicate', () => {
  const map = new Map(); const d = { step_index: 1, created_at: time, model: 'gemini-test', input_tokens: 10, cache_read_tokens: 60, output_tokens: 5 };
  retainHighest(map, antigravityRecord(d, 'trajectory'));
  retainHighest(map, antigravityRecord(d, 'trajectory'));
  assert.equal(map.size, 1); assert.equal(sum([...map.values()]), 75);
});
test('Grok event IDs, copied sessions, inclusive input and reasoning overlap', () => {
  const d = { timestamp: 1780315200, params: { sessionId: 'session', _meta: { eventId: 'event', promptId: 'prompt' }, update: { sessionUpdate: 'turn_completed', usage: { modelUsage: { 'grok-test': { inputTokens: 100, cachedReadTokens: 60, cacheCreationTokens: 10, outputTokens: 20, reasoningTokens: 15 } } } } } };
  const map = new Map(); grokRecords(d, 'session').forEach(r => retainHighest(map, r)); grokRecords(d, 'copy').forEach(r => retainHighest(map, r));
  assert.equal(map.size, 1); const r = [...map.values()][0]; assert.deepEqual([r.input, r.cacheRead, r.cacheWrite, r.output], [30, 60, 10, 20]);
  d.params._meta.eventId = 'second-event'; grokRecords(d, 'session').forEach(r => retainHighest(map, r)); assert.equal(sum([...map.values()]), 240);
});
test('Gemini session input variants and explicit totals prevent reasoning double count', () => {
  const make = tokens => geminiRecords({ type: 'gemini', timestamp: time, model: 'gemini-test', tokens }, 'session')[0];
  assert.equal(tokenSum(make({ input: 100, cached: 60, output: 10, thoughts: 5, total: 115 })), 115);
  assert.equal(tokenSum(make({ input: 100, cached: 60, output: 10, thoughts: 5, total: 175 })), 175);
  assert.equal(tokenSum(make({ input: 100, cached: 60, output: 15, thoughts: 5, total: 115 })), 115);
  assert.equal(sum(geminiRecords({ type: 'gemini', timestamp: time, model: 'gemini-test', usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 60, candidatesTokenCount: 10, thoughtsTokenCount: 5, totalTokenCount: 115 } }, 'session')), 115);
});
test('OpenCode separate reasoning and OpenClaw included reasoning/remainders', () => {
  assert.equal(tokenSum(openCodeRecord({ id: 'message', modelID: 'gpt-test', time: { created: Date.parse(time) }, tokens: { input: 20, output: 10, reasoning: 5, cache: { read: 40, write: 2 }, total: 77 } })), 77);
  assert.equal(tokenSum(openClawRecord({ type: 'message', id: 'message', timestamp: time, message: { role: 'assistant', model: 'gpt-test', usage: { input: 20, output: 10, cacheRead: 40, cacheWrite: 2, totalTokens: 72 } } }, 'session')), 72);
});
test('Pi and OMP assistant usage stays in disjoint buckets and deduplicates by entry id and timestamp', () => {
  const entry = (id, usage, timestamp = time) => ({ type: 'message', id, timestamp, message: { role: 'assistant', model: 'gpt-test', usage } });
  const map = new Map();
  retainHighest(map, piRecord('pi', entry('same', { input: 20, output: 10, cacheRead: 40, cacheWrite: 2, totalTokens: 72 })));
  retainHighest(map, piRecord('pi', entry('same', { input: 20, output: 10, cacheRead: 40, cacheWrite: 2, totalTokens: 72 })));
  assert.equal(map.size, 1); assert.equal(sum([...map.values()]), 72);
  // Same short 8-hex id at another timestamp is a distinct entry, not a copy.
  retainHighest(map, piRecord('pi', entry('same', { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 }, '2026-06-01T12:00:01Z')));
  assert.equal(map.size, 2); assert.equal(sum([...map.values()]), 74);
  const other = piRecord('pi', entry('other', { input: 2, output: 3, cacheRead: 4, cacheWrite: 0, totalTokens: 9, reasoning: 3 }));
  assert.deepEqual([other.input, other.cacheRead, other.cacheWrite, other.output], [2, 4, 0, 3]);
  assert.equal(tokenSum(piRecord('omp', { type: 'message', id: 'omp', timestamp: time, message: { role: 'assistant', model: 'gpt-test', usage: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, totalTokens: 10 } } })), 10);
  // OMP side calls use a separate key namespace even when their id matches a message.
  const side = piRecord('omp', { type: 'model_usage', id: 'same', timestamp: time, role: 'judge', model: 'gpt-test', usage: { input: 5, output: 2, cacheRead: 1, cacheWrite: 0, totalTokens: 8 } });
  assert.equal(tokenSum(side), 8); assert.notEqual(side.key, piRecord('omp', entry('same', { input: 5, output: 2, cacheRead: 1, cacheWrite: 0, totalTokens: 8 })).key);
  assert.equal(piRecord('pi', { type: 'message', id: 'x', timestamp: time, message: { role: 'user', content: 'SYNTHETIC_BODY' } }), undefined);
  assert.equal(piRecord('pi', { type: 'message', id: 'x', timestamp: time, message: { role: 'assistant', model: 'gpt-test', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 } } }), undefined);
});
function synthetic(model = 'gpt-test', timestamp = time, tokens = 100, source = 'codex') { return { source, model, timestamp: Date.parse(timestamp), key: `${model}|${timestamp}`, input: tokens / 2, cacheRead: tokens / 4, cacheWrite: 0, output: tokens / 4 }; }
const opts = { year: 2026, tz: 'UTC', now: new Date('2027-01-01T00:00:00Z') };
test('report is empty-safe, clamps asOf, and handles years without December', () => {
  const empty = buildReport([], opts); assert.equal(empty.asOf, '2026-12-31'); assert.equal(empty.peakModel, null); assert.equal(empty.recentHighlight, null);
  const r = buildReport([synthetic(), synthetic('claude-test', '2026-07-01T12:00:00Z', 200, 'claude-code')], opts);
  assert.equal(r.recentHighlight.month, 7); assert.equal(r.peakModel, 'claude-test'); assert.equal(r.totals.tokens, 300); assert.equal(r.cacheHitRate, 0.3333); assertReport(r);
});
test('daily family sums, peak day model, tie order, source counts, and timezone boundary', () => {
  const r = buildReport([synthetic('gpt-test', '2026-01-01T20:00:00Z', 100), synthetic('claude-test', '2026-01-02T03:00:00Z', 200, 'claude-code'), synthetic('grok-test', '2026-02-01T00:00:00Z', 200, 'grok')], { ...opts, tz: 'Asia/Shanghai' });
  assert.equal(r.daily[0][0], 1); assert.equal(r.peakModel, 'claude-test'); assert.deepEqual(r.sources, ['claude-code', 'codex', 'grok']); assert.equal(r.agentsCount, 3);
  assert.equal(r.daily.flatMap(r => r.slice(1)).reduce((a, b) => a + b, 0), r.totals.tokens);
  assert.equal(r.families.openai, 100); assert.equal(r.families.claude, 200); assert.equal(r.families.grok, 200);
});
test('highlight is single-model share of the whole month, and latest five-day month qualifies', () => {
  const data = [synthetic('gpt-a', time, 800), synthetic('gpt-b', time, 200), synthetic('claude-test', time, 1000, 'claude-code')];
  let r = buildReport(data, opts); assert.equal(r.recentHighlight.modelShareOfMonth, 0.5);
  for (let day = 1; day <= 5; day++) data.push(synthetic('grok-test', `2026-11-0${day}T12:00:00Z`, 4, 'grok'));
  r = buildReport(data, opts); assert.equal(r.recentHighlight.month, 11);
});
test('strict whitelist rejects unknown keys, private labels, inconsistent sums and unsafe integers', () => {
  const report = buildReport([synthetic()], opts);
  const cases = [r => r.extra = 1, r => r.totals.extra = 1, r => r.topModels[0].extra = 1, r => r.topModels[0].model = 'private/path', r => r.peakModel = 'mail@example.invalid', r => r.recentHighlight.model = '~private', r => r.peakModel = 'x'.repeat(65), r => r.daily[0][1]++, r => r.families.openai++, r => r.totals.input++, r => r.tz = '../private', r => r.generatedBy = 'untrusted@version', r => r.daily.push([...r.daily[0]]), r => r.totals.tokens = Number.MAX_SAFE_INTEGER + 1];
  for (const change of cases) { const copy = structuredClone(report); change(copy); assert.throws(() => assertReport(copy)); }
  assert.equal(normalizeModel('openai/gpt-test'), 'gpt-test'); assert.equal(normalizeModel('private/path'), 'unknown'); assert.equal(normalizeModel('mail@example.invalid'), 'unknown');
  assert.equal(normalizeModel('synthetic-route/grok-test'), 'grok-test');
});
test('raw and fenced stdout formats contain only validated MD26 payloads', () => {
  const r = buildReport([synthetic()], opts); assert.deepEqual(JSON.parse(formatReport(r, true)), r);
  assert.match(formatReport(r, false), /^```MD26\n\{[\s\S]*\}\n```\n$/);
  assert.throws(() => formatReport({ ...r, injected: 'bad' }, true));
});
test('time zones must be IANA names rather than numeric Intl offset strings', () => {
  assert.equal(validateTimezone('Asia/Shanghai'), 'Asia/Shanghai');
  assert.equal(validateTimezone('Etc/GMT+8'), 'Etc/GMT+8');
  assert.throws(() => validateTimezone('+01:00'));
});

function varint(n) { const bytes = []; let x = BigInt(n); do { bytes.push(Number(x & 127n) | (x > 127n ? 128 : 0)); x >>= 7n; } while (x); return bytes; }
const vi = (tag, n) => [...varint(tag * 8), ...varint(n)];
const blob = (tag, bytes) => [...varint(tag * 8 + 2), ...varint(bytes.length), ...bytes];
const txt = (tag, value) => blob(tag, [...Buffer.from(value)]);
test('Antigravity protobuf decodes numeric metadata and drops a single mirrored retry', () => {
  const u = [...vi(2, 10), ...vi(3, 9), ...vi(5, 40), ...vi(9, 4), ...vi(10, 5), ...txt(11, 'synthetic-response')];
  const stamp = vi(1, 1780315200);
  const chat = [...txt(19, 'gemini-test'), ...blob(4, u), ...blob(17, blob(2, u)), ...blob(9, blob(4, stamp))];
  const gen = parseGeneration(Uint8Array.from([...blob(1, chat), ...vi(2, 3)]));
  assert.equal(gen.usages.length, 1); assert.equal(gen.usages[0].input, 10); assert.equal(gen.usages[0].read, 40); assert.equal(gen.timestamp, Date.parse(time)); assert.deepEqual(gen.steps, [3]);
  const step = parseStep(Uint8Array.from([...blob(9, u), ...blob(8, stamp), ...blob(24, txt(12, 'gemini-test'))])); assert.equal(step.model, 'gemini-test');
  assert.throws(() => parseGeneration(Uint8Array.from([255])));
});
