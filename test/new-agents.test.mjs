import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { syncBuiltinESMExports } from 'node:module';
import { scan } from '../dist/scan.js';
import { SOURCES, tokenSum } from '../dist/types.js';
import { buildReport, assertReport, normalizeModel, VERSION } from '../dist/report.js';
import { parseMetadata, parseUiMessages } from '../dist/metadata.js';
import { extensionTaskRoots, usageRecord } from '../dist/agent-stores.js';
import { legacyUiRecord, qwenRecord } from '../dist/agents.js';
import { readLines } from '../dist/io.js';
import { sqliteModule } from '../dist/sqlite.js';
import { coverageNotice } from '../dist/cli.js';

const iso = '2026-05-01T12:00:00.000Z'; const time = Date.parse(iso);
const stats = () => ({ files: 0, records: 0, tokens: 0, elapsedMs: 0, skipped: 0, malformed: 0, warnings: {} });
const buckets = r => [r.input, r.cacheRead, r.cacheWrite, r.output];
const extra = ['dsh', 'cline', 'roo-code', 'kilo-code', 'kimi-cli', 'qwen-code', 'zcode', 'kimi-code'];
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'modeldial-wrapped-new-agents-'));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}
async function file(root, path, data, lines = false) {
  const target = join(root, path); await mkdir(dirname(target), { recursive: true });
  await writeFile(target, Buffer.isBuffer(data) || typeof data === 'string' ? data : lines ? data.map(d => JSON.stringify(d)).join('\n') + '\n' : JSON.stringify(data));
  return target;
}
const ui = (u, ts = time, modelInfo) => ({ text: JSON.stringify({ request: 'SYNTHETIC_PRIVATE_REQUEST\\\"{}', ...u }), ts, ...(modelInfo ? { modelInfo } : {}), say: 'api_req_started', type: 'say' });
const dshUsage = (input = 10, output = 2) => ({ inputTokens: input, cacheReadTokens: 5, cacheWriteTokens: 3, outputTokens: output, reasoningTokens: 100 });
const dshEvent = (u, seq = 0, data = {}) => ({ type: 'assistant/message', seq, time: time + seq, data: { turn: 1, step: 1, usage: u, message: { source: { model: 'deepseek/deepseek-v3' }, content: 'SYNTHETIC_BODY' }, ...data } });
const dsh = (id, events, header = {}) => [{ type: 'session', id, ...header }, ...events];
const wire = (u, id, timestamp = time / 1000) => ({ timestamp, message: { type: 'StatusUpdate', payload: { token_usage: { input_other: 10, input_cache_read: 5, input_cache_creation: 3, output: 2, input: 999, total: 9999, ...u }, ...(id ? { message_id: id } : {}) } } });
const nested = (agent, event) => ({ timestamp: time / 1000, message: { type: 'SubagentEvent', payload: { agent_id: agent, event: event.message } } });
const ledger = (id, timestamp = iso, more = {}) => ({ id, executionId: `exec-${id}`, timestamp, model: 'qwen/qwen3-coder', inputTokens: 100, cachedTokens: 40, outputTokens: 10, thoughtsTokens: 5, authType: 'openai', ...more });
const chat = (id, timestamp = iso, more = {}) => ({ type: 'assistant', uuid: id, timestamp, model: 'qwen3-coder', usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 40, candidatesTokenCount: 10, thoughtsTokenCount: 5, totalTokenCount: 115 }, ...more });
const checkedFrames = ['KLUv/SQMYQAAeyJpbnB1dCI6N30KyvNQnw==', 'KLUv/SQMYQAAeyJpbnB1dCI6OX0KOw5QMA=='].map(s => Buffer.from(s, 'base64'));
function rawFrame(bytes) {
  const descriptor = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0xa0]);
  const size = Buffer.alloc(4); size.writeUInt32LE(bytes.length);
  const blocks = [];
  for (let offset = 0; offset < bytes.length || !offset; offset += 131072) {
    const chunk = bytes.subarray(offset, offset + 131072); const header = Buffer.alloc(3);
    header.writeUIntLE((chunk.length << 3) | Number(offset + chunk.length === bytes.length), 0, 3); blocks.push(header, chunk);
    if (!bytes.length) break;
  }
  return Buffer.concat([descriptor, size, ...blocks]);
}

test('0.2.0 exposes exactly fifteen stable source identifiers', async () => {
  assert.equal(VERSION, '0.2.0');
  assert.deepEqual(SOURCES, ['codex', 'claude-code', 'antigravity', 'gemini-cli', 'grok', 'opencode', 'openclaw', ...extra]);
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, VERSION); assert.equal(lock.version, VERSION); assert.equal(lock.packages[''].version, VERSION);
  assert.deepEqual(Object.keys(pkg.dependencies), ['fzstd']);
});

test('metadata keeps numeric and object time while rejecting body-shaped collisions', () => {
  const d = parseMetadata(JSON.stringify({ time, request: 'SYNTHETIC_BODY', text: 'SYNTHETIC_BODY', content: 'SYNTHETIC_BODY', cwd: 'SYNTHETIC_BODY', prompt: 'SYNTHETIC_BODY', data: { stream: [{ type: 'text', text: 'SYNTHETIC_BODY' }, { type: 'usage', usage: dshUsage() }] } }));
  assert.equal(d.time, time); assert.equal(d.data.stream[1].usage.inputTokens, 10); assert.doesNotMatch(JSON.stringify(d), /SYNTHETIC/);
  assert.equal(parseMetadata('{"time":{"created":123}}').time.created, 123);
  const collisions = parseMetadata('{"time":"SYNTHETIC_TIME","metrics":"SYNTHETIC_METRICS","modelInfo":"SYNTHETIC_MODEL","tokensIn":"SYNTHETIC_USAGE","stream":["SYNTHETIC_STREAM"]}');
  assert.doesNotMatch(JSON.stringify(collisions), /SYNTHETIC/);
});
function permutations(xs) { return xs.length < 2 ? [xs] : xs.flatMap((x, i) => permutations(xs.filter((_, j) => j !== i)).map(rest => [x, ...rest])); }
test('UI extraction is key-order independent and never JSON-decodes non-target text or inner request values', t => {
  const parse = JSON.parse; const calls = [];
  t.mock.method(JSON, 'parse', value => { calls.push(value); return parse(value); });
  const selected = ui({ tokensIn: 0, tokensOut: 2, cacheReads: 5, cacheWrites: 3 });
  for (const order of permutations(['text', 'type', 'say', 'ts'])) {
    const row = Object.fromEntries(order.map(key => [key, selected[key]]));
    const body = JSON.stringify([{ text: 'SYNTHETIC_NON_TARGET', type: 'ask', say: 'api_req_started' }, row, { text: 'SYNTHETIC_FINISHED', type: 'say', say: 'api_req_finished' }]);
    const parsed = parseUiMessages(body); assert.equal(parsed.length, 1); assert.equal(parsed[0].usage.cacheReads, 5);
    assert.doesNotMatch(JSON.stringify(parsed), /SYNTHETIC|request|text/);
  }
  assert.equal(calls.some(value => /SYNTHETIC/.test(value)), false);
});
test('UI extractor handles escaped structural quotes, nested requests and huge skipped bodies', () => {
  const inner = JSON.stringify({ request: { messages: [{ text: 'SYNTHETIC_BODY'.repeat(10000), tokensIn: 999999 }] }, tokensIn: 4, tokensOut: 2 });
  const encoded = JSON.stringify(inner).replace(/\\"/g, '\\u0022');
  const rows = parseUiMessages(`[{"text":${encoded},"ts":${time},"say":"api_req_started","type":"say"}]`);
  assert.equal(rows[0].usage.tokensIn, 4); assert.doesNotMatch(JSON.stringify(rows), /SYNTHETIC|999999/);
  assert.equal(parseUiMessages('[{"text":"\\qSYNTHETIC","type":"say","say":"text"}]').length, 0);
});

for (const extension of ['zst', 'zstd']) for (const force of [undefined, 'js', 'system']) {
  test(`${extension} ${force ?? 'default'} decodes every checksummed concatenated frame`, async t => {
    const root = await fixture(t); const path = await file(root, `log.${extension}`, Buffer.concat(checkedFrames));
    const lines = []; await readLines(path, line => lines.push(line), undefined, force);
    assert.deepEqual(lines, ['{"input":7}', '{"input":9}']);
  });
}
test('default native decoder is restarted for each concatenated frame', { skip: !zlib.createZstdDecompress }, async t => {
  const root = await fixture(t); const path = await file(root, 'log.zst', Buffer.concat(checkedFrames));
  const create = zlib.createZstdDecompress; let calls = 0;
  t.mock.method(zlib, 'createZstdDecompress', (...args) => { calls++; return create(...args); }); syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await readLines(path, () => {}); assert.equal(calls, 2);
});
for (const force of [undefined, 'js', 'system']) {
  test(`Zstd ${force ?? 'default'} rejects complete corrupt and truncated later frames`, async t => {
    const root = await fixture(t);
    const checksum = Buffer.from(checkedFrames[1]); checksum[checksum.length - 1] ^= 1;
    const magic = Buffer.from(checkedFrames[1]); magic[0] = 0;
    const block = Buffer.from(checkedFrames[1]); block[6] |= 6;
    const size = Buffer.from(checkedFrames[1]); size[5]++;
    const cases = [checksum, magic, block, size, checkedFrames[1].subarray(0, -1), checkedFrames[1].subarray(0, -7), Buffer.from([0x28, 0xb5])];
    for (const [i, corrupt] of cases.entries()) {
      const path = await file(root, `bad-${i}.zstd`, Buffer.concat([checkedFrames[0], corrupt]));
      await assert.rejects(readLines(path, () => {}, undefined, force), undefined, `case ${i}`);
    }
  });
}
test('Zstd streams multiple blocks and frame boundaries through a line without searching payload magic', async t => {
  const root = await fixture(t);
  const large = Buffer.from('x'.repeat(300000)); const skipped = Buffer.alloc(8); skipped.writeUInt32LE(0x184d2a50); skipped.writeUInt32LE(4, 4);
  const path = await file(root, 'large.zstd', Buffer.concat([rawFrame(large), skipped, Buffer.from('skip'), rawFrame(Buffer.from('\nnext\n')), rawFrame(Buffer.alloc(0))]));
  for (const force of [undefined, 'js']) {
    const lines = []; await readLines(path, line => lines.push(line), undefined, force);
    assert.deepEqual(lines, [large.toString(), 'next']);
  }
  const checked = await file(root, 'compressed.zst', Buffer.from('KLUv/aRBDQMAVAAAEHh4AQD7/znAAlUAABB4CgEAPA05EALOtY/I', 'base64'));
  for (const force of [undefined, 'js']) { const lines = []; await readLines(checked, l => lines.push(l), undefined, force); assert.deepEqual(lines, ['x'.repeat(200000)]); }
});

test('DSH selects the highest valid generation and one deterministic same-generation copy', async t => {
  const root = await fixture(t);
  await file(root, '.dsh/sessions/a/session.jsonl', dsh('a', [dshEvent(dshUsage(1000))]), true);
  const current = dsh('a', [dshEvent(dshUsage(20))]);
  await file(root, '.dsh/sessions/a/session.v2.jsonl', current, true);
  await file(root, '.dsh/sessions/a/session.v2.jsonl.zstd', rawFrame(Buffer.from(dsh('a', [dshEvent(dshUsage(999))]).map(x => JSON.stringify(x)).join('\n'))));
  await file(root, '.dsh/sessions/a/session.v3.jsonl', '{"type":"session"');
  for (const name of ['session.v0.jsonl', 'session.v02.jsonl', 'session.v9.jsonl.tmp', 'session.jsonl.zst', 'session.v5.jsonl.migrate']) await file(root, `.dsh/sessions/a/${name}`, current, true);
  await file(root, 'dsh-env/sessions/b/session.v1.jsonl.zstd', rawFrame(Buffer.from(dsh('b', [dshEvent(dshUsage(5))]).map(x => JSON.stringify(x)).join('\n'))));
  const result = await scan({ home: root, env: { DSH_HOME: join(root, 'dsh-env') }, sources: ['dsh'] });
  assert.equal(result.stats.dsh.files, 5); assert.equal(result.stats.dsh.records, 2); assert.equal(result.stats.dsh.tokens, 45);
  assert.equal(result.stats.dsh.warnings['session-generation-invalid'], 1);
});
test('DSH corrupt newest compressed generation falls back without retaining partial records', async t => {
  const root = await fixture(t); const old = dsh('a', [dshEvent(dshUsage())]);
  await file(root, '.dsh/sessions/a/session.jsonl', old, true);
  await file(root, '.dsh/sessions/a/session.v2.jsonl.zstd', Buffer.concat([rawFrame(Buffer.from(dsh('a', [dshEvent(dshUsage(1000))]).map(x => JSON.stringify(x)).join('\n') + '\n')), Buffer.from('badframe')]));
  const result = await scan({ home: root, env: {}, sources: ['dsh'] }); assert.equal(result.stats.dsh.tokens, 20); assert.equal(result.stats.dsh.skipped, 1);
});
test('DSH replacement can decrease or reach zero; retries keep separate attempts and direct usage wins', async t => {
  const root = await fixture(t);
  const rows = [dshEvent(dshUsage(100)), dshEvent(dshUsage(10), 1), { type: 'llm/retry-started', time, data: { turn: 1, step: 1 } },
    dshEvent(dshUsage(3), 2, { stream: [{ type: 'usage', usage: dshUsage(9999) }] }),
    dshEvent(undefined, 3, { step: 2, stream: [{ type: 'text', text: 'SYNTHETIC_BODY' }, { type: 'usage', usage: dshUsage(900) }, { type: 'usage', usage: dshUsage(4) }] }),
    dshEvent(dshUsage(500), 4, { step: 3 }), dshEvent({ inputTokens: 0, outputTokens: 0 }, 5, { step: 3 })];
  await file(root, '.dsh/sessions/a/session.jsonl', dsh('a', rows), true);
  const result = await scan({ home: root, env: {}, sources: ['dsh'] });
  assert.equal(result.stats.dsh.tokens, 20 + 13 + 14); assert.equal(result.stats.dsh.records, 3);
  assert.equal(result.records.every(r => r.model === 'deepseek/deepseek-v3'), true);
});
test('DSH inherited seed prefixes are excluded while independent children and legacy seedLength continue', async t => {
  const root = await fixture(t);
  const old = dshEvent(dshUsage(1000)); const own = dshEvent(dshUsage(), 10, { message: {} });
  await file(root, '.dsh/sessions/fork/session.jsonl', dsh('fork', [old, { type: 'session/end-seed', data: { inherited: true } }, own], { isSeeded: true, parentSession: 'parent' }), true);
  await file(root, '.dsh/sessions/old/session.jsonl', dsh('old', [old, own], { seedLength: 1, parentSession: 'parent' }), true);
  await file(root, '.dsh/sessions/child/session.jsonl', dsh('child', [own], { isSeeded: false, parentSession: 'parent' }), true);
  await file(root, '.dsh/sessions/unresolved/session.jsonl', dsh('unresolved', [old], { isSeeded: true }), true);
  const result = await scan({ home: root, env: {}, sources: ['dsh'] }); assert.equal(result.stats.dsh.tokens, 60); assert.equal(result.stats.dsh.records, 3);
  assert.equal(result.records.every(r => r.model === 'unknown'), true); assert.equal(result.stats.dsh.warnings['fork-boundary-unresolved'], 1);
});

test('extension roots cover macOS, XDG Linux, Windows APPDATA, VSCODE_APPDATA and profiles', async t => {
  const root = await fixture(t); const id = 'saoudrizwan.claude-dev';
  for (const [platform, base, env] of [
    ['darwin', join(root, 'Library/Application Support'), {}], ['linux', join(root, 'xdg'), { XDG_CONFIG_HOME: join(root, 'xdg') }], ['win32', join(root, 'appdata'), { APPDATA: join(root, 'appdata') }],
  ]) {
    await mkdir(join(base, 'Cursor', 'User', 'profiles', 'one'), { recursive: true });
    const paths = await extensionTaskRoots(root, { ...env, VSCODE_APPDATA: join(root, 'custom-app') }, id, stats(), platform);
    assert.equal(paths.includes(join(base, 'Cursor', 'User', 'profiles', 'one', 'globalStorage', id, 'tasks')), true);
    for (const app of ['Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium']) assert.equal(paths.includes(join(base, app, 'User', 'globalStorage', id, 'tasks')), true);
    assert.equal(paths.includes(join(root, 'custom-app', 'User', 'globalStorage', id, 'tasks')), true);
  }
});
test('Cline old OpenAI maps inclusive input without counting cache misses as writes', () => {
  const s = stats(); const item = parseUiMessages(JSON.stringify([ui({ tokensIn: 100, tokensOut: 10, cacheReads: 40, cacheWrites: 60 }, time, { providerId: 'openai', modelId: 'deepseek-chat' })]))[0];
  const r = legacyUiRecord('cline', item, 'task', [], s); assert.deepEqual(buckets(r), [60, 40, 0, 10]);
  item.usage.cacheReads = 200; assert.deepEqual(buckets(legacyUiRecord('cline', item, 'task', [], s)), [0, 100, 0, 10]);
});
for (const providerId of ['openai-native', 'anthropic', 'gemini', 'sdk']) {
  test(`Cline ${providerId} keeps normalized disjoint buckets including zero input`, () => {
    const item = parseUiMessages(JSON.stringify([ui({ tokensIn: 0, tokensOut: 10, cacheReads: 40, cacheWrites: 60 }, time, { providerId })]))[0];
    const r = legacyUiRecord('cline', item, 'task', [], stats()); assert.deepEqual(buckets(r), [0, 40, 60, 10]); assert.equal(r.model, 'unknown');
    item.usage = {}; assert.equal(legacyUiRecord('cline', item, 'task', [], stats()), undefined);
  });
}
test('Cline scans CLI overrides, top-level models and the model history effective at item.ts', async t => {
  const root = await fixture(t); const task = 'cline-env/data/tasks/task';
  await file(root, `${task}/ui_messages.json`, [ui({ tokensIn: 10, tokensOut: 2 }, time - 1), ui({ tokensIn: 10, cacheReads: 4, cacheWrites: 6, tokensOut: 2 }), ui({ tokensIn: 3, tokensOut: 1 }, time + 10, { modelId: 'explicit', providerId: 'anthropic' }), { ...ui({ tokensIn: 90000 }), type: 'ask' }, { ...ui({ tokensIn: 90000 }), say: 'api_req_finished' }]);
  await file(root, `${task}/task_metadata.json`, { model_usage: [{ ts: time + 5, model_id: 'later', model_provider_id: 'anthropic' }, { ts: time, model_id: 'historical', model_provider_id: 'openai' }] });
  await file(root, `${task}/api_conversation_history.json`, [{ usage: { inputTokens: 9999 }, content: 'SYNTHETIC_BODY' }]);
  await file(root, 'cline-data/tasks/two/ui_messages.json', [ui({ tokensIn: 4, tokensOut: 1 }, time + 20)]);
  await file(root, 'vscode/User/profiles/profile/globalStorage/saoudrizwan.claude-dev/tasks/three/ui_messages.json', [ui({ tokensIn: 2, tokensOut: 1 }, time + 30)]);
  const result = await scan({ home: root, env: { CLINE_DIR: join(root, 'cline-env'), CLINE_DATA_DIR: join(root, 'cline-data'), VSCODE_APPDATA: join(root, 'vscode') }, sources: ['cline'] });
  assert.equal(result.stats.cline.files, 3); assert.equal(result.stats.cline.tokens, 12 + 12 + 4 + 5 + 3);
  assert.deepEqual(result.records.filter(r => r.timestamp <= time).map(r => r.model), ['unknown', 'historical']);
});
test('Cline SDK main, subagent and team snapshots deduplicate message IDs without parent totals', async t => {
  const root = await fixture(t); const message = (id, metrics = {}) => ({ id, role: 'assistant', ts: time, modelInfo: { id: 'claude-sonnet-4', provider: 'anthropic' }, content: 'SYNTHETIC_BODY', metrics: { inputTokens: 100, cacheReadTokens: 40, cacheWriteTokens: 10, outputTokens: 5, reasoningTokens: 999, ...metrics } });
  await file(root, 'sdk/root/lead.messages.json', { metrics: { inputTokens: 9999 }, messages: [message('main'), message('child'), { role: 'user', metrics: { inputTokens: 9999 } }, message('bad', { inputTokens: 10 }), message('zero', { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 })] });
  await file(root, 'sdk/root/child.messages.json', { messages: [message('child')] });
  await file(root, 'sdk/root/agent__task.messages.json', { messages: [message('team')] });
  const result = await scan({ home: root, env: { CLINE_SESSION_DATA_DIR: join(root, 'sdk') }, sources: ['cline'] });
  assert.equal(result.stats.cline.records, 3); assert.equal(result.stats.cline.tokens, 315);
  assert.deepEqual(buckets(result.records[0]), [50, 40, 10, 5]); assert.equal(result.stats.cline.warnings['usage-bucket-anomaly'], 1);
});
for (const [envName, directory] of [['CLINE_DIR', 'custom/data/sessions'], ['CLINE_DATA_DIR', 'custom/sessions']]) {
  test(`Cline SDK default session resolution honors ${envName}`, async t => {
    const root = await fixture(t); await file(root, `${directory}/root/lead.messages.json`, { messages: [{ id: 'm', role: 'assistant', ts: time, metrics: { inputTokens: 2, outputTokens: 1 } }] });
    const result = await scan({ home: root, env: { [envName]: join(root, 'custom') }, sources: ['cline'] }); assert.equal(result.stats.cline.tokens, 3); assert.equal(result.records[0].model, 'unknown');
  });
}

test('Roo scans the shim and extension profile, subtracts both caches and excludes fake ~/.roo roots', async t => {
  const root = await fixture(t); const usage = { tokensIn: 100, cacheReads: 30, cacheWrites: 20, tokensOut: 10 };
  await file(root, 'shim-home/.vscode-mock/global-storage/tasks/shim/ui_messages.json', [ui(usage)]);
  await file(root, 'vscode/User/profiles/a/globalStorage/rooveterinaryinc.roo-cline/tasks/ext/ui_messages.json', [ui(usage, time, { modelId: 'qwen3-coder' }), ui({ tokensIn: 5, cacheReads: 4, cacheWrites: 3 }, time + 1)]);
  await file(root, '.roo/tasks/wrong/ui_messages.json', [ui({ tokensIn: 999999 })]);
  const result = await scan({ home: root, env: { HOME: join(root, 'shim-home'), VSCODE_APPDATA: join(root, 'vscode') }, sources: ['roo-code'] });
  assert.equal(result.stats['roo-code'].tokens, 220); assert.equal(result.stats['roo-code'].records, 2); assert.equal(result.stats['roo-code'].warnings['usage-bucket-anomaly'], 1);
  assert.deepEqual(buckets(result.records[0]), [50, 30, 20, 10]); assert.equal(result.records.some(r => r.model === 'unknown'), true);
});

test('Kimi step increments, global message identities and fractional epoch seconds preserve real steps', async t => {
  const root = await fixture(t);
  const first = wire({}, 'copied', time / 1000 + 0.125);
  await file(root, '.kimi/sessions/project/a/wire.jsonl', [first, wire({}, undefined), wire({}, undefined), { ...wire({ input_other: 9999 }), message: { type: 'TextPart', payload: { token_usage: { input_other: 9999 } } } }], true);
  await file(root, '.kimi/sessions/project/fork/wire.jsonl', [first, wire({ input_other: 2 }, 'own')], true);
  await file(root, '.kimi-code/sessions/wrong/wire.jsonl', [wire({ input_other: 999999 }, 'wrong')], true);
  const result = await scan({ home: root, env: {}, sources: ['kimi-cli'] }); assert.equal(result.stats['kimi-cli'].tokens, 20 * 3 + 12); assert.equal(result.stats['kimi-cli'].records, 4);
  assert.equal(result.records.find(r => r.key.includes('copied')).timestamp, time + 125); assert.equal(result.records.every(r => r.model === 'unknown'), true);
});
test('Kimi independent child files override nested mirrors even without message IDs; missing children fall back', async t => {
  const root = await fixture(t);
  await file(root, 'share/sessions/project/main/wire.jsonl', [wire({}, 'main'), nested('child', wire({}, 'child')), nested('child', wire({}, undefined)), nested('missing', wire({}, undefined)), nested('missing', wire({}, undefined))], true);
  await file(root, 'share/sessions/project/main/subagents/child/wire.jsonl', [wire({}, 'child'), wire({}, undefined)], true);
  const result = await scan({ home: root, env: { KIMI_SHARE_DIR: join(root, 'share') }, sources: ['kimi-cli'] }); assert.equal(result.stats['kimi-cli'].tokens, 100); assert.equal(result.stats['kimi-cli'].records, 5);
});

test('Qwen ledger authType separates reasoning only where the provider excludes it', () => {
  for (const authType of ['openai', 'openai-responses', 'qwen-oauth', 'qwen-subscription']) {
    const r = qwenRecord(ledger('a', iso, { authType }), 'a', stats(), true); assert.deepEqual(buckets(r), [60, 40, 0, 10]);
  }
  for (const [totalTokens, expected] of [[undefined, 15], [110, 10], [113, 13], [115, 15]]) {
    const r = qwenRecord(ledger('a', iso, { authType: 'gemini', totalTokens }), 'a', stats(), true); assert.equal(r.output, expected);
  }
  assert.deepEqual(buckets(qwenRecord(ledger('a', iso, { cachedTokens: 200 }), 'a', stats(), true)), [0, 100, 0, 10]);
});
test('Qwen main ledger IDs and execution coverage dominate current chats and system telemetry', async t => {
  const root = await fixture(t);
  await file(root, 'runtime/usage/token-usage-one.jsonl', [ledger('a'), ledger('b', '2026-05-02T12:00:00Z')], true);
  await file(root, 'runtime/usage/token-usage-copy.jsonl', [ledger('a')], true);
  await file(root, 'runtime/projects/p/chats/current.jsonl', [chat('before', '2026-04-01T00:00:00Z'), chat('equal', iso), chat('during', '2026-05-02T00:00:00Z'), chat('unseen', '2026-05-02T00:00:00Z', { executionId: 'unseen' }), chat('after-no-id', '2026-05-03T00:00:00Z'), chat('after-with-id', '2026-05-03T00:00:00Z', { executionId: 'extra-tail' }), chat('duplicate-exec', '2026-04-01T00:00:00Z', { executionId: 'exec-a' }), { ...chat('telemetry'), type: 'system', subtype: 'ui_telemetry' }], true);
  const result = await scan({ home: root, env: { QWEN_HOME: join(root, 'base'), QWEN_RUNTIME_DIR: join(root, 'runtime') }, sources: ['qwen-code'] });
  assert.equal(result.stats['qwen-code'].tokens, 110 * 2 + 115 * 2); assert.equal(result.stats['qwen-code'].records, 4);
});
test('Qwen legacy JSON reads only qwen messages, counts thoughts once and ignores tool as an extra bucket', async t => {
  const root = await fixture(t);
  const data = { sessionId: 'session', messages: [{ id: 'a', type: 'qwen', timestamp: iso, model: 'qwen3-coder', content: 'SYNTHETIC_BODY', tokens: { input: 100, cached: 40, output: 10, thoughts: 5, tool: 900, total: 110 } }, { id: 'b', type: 'qwen', timestamp: iso, tokens: { input: 0, cached: 0, output: 5, thoughts: 2, total: 7 } }, { id: 'c', type: 'user', timestamp: iso, tokens: { input: 99999 } }] };
  await file(root, 'base/tmp/p/chats/session-old.json', data); await file(root, 'runtime/tmp/p/chats/session-old.json', data);
  const result = await scan({ home: root, env: { QWEN_HOME: join(root, 'base'), QWEN_RUNTIME_DIR: join(root, 'runtime') }, sources: ['qwen-code'] });
  assert.equal(result.stats['qwen-code'].records, 2); assert.equal(result.stats['qwen-code'].tokens, 117); assert.equal(result.records.find(r => r.output === 7).model, 'unknown');
});
test('Qwen current assistant usageMetadata supplements when there is no main ledger', async t => {
  const root = await fixture(t); await file(root, '.qwen/projects/p/chats/s.jsonl', [chat('a'), chat('a'), { ...chat('b'), type: 'system' }], true);
  const result = await scan({ home: root, env: {}, sources: ['qwen-code'] }); assert.equal(result.stats['qwen-code'].records, 1); assert.equal(result.stats['qwen-code'].tokens, 115);
});

async function kiloDb(root, suffix = '.local/share/kilo/kilo.db') {
  const sqlite = await sqliteModule(); if (!sqlite) return;
  const path = join(root, suffix); await mkdir(dirname(path), { recursive: true }); const db = new sqlite.DatabaseSync(path);
  db.exec('CREATE TABLE message(id TEXT, session_id TEXT, time_created INTEGER, data TEXT); CREATE TABLE session_message(id TEXT, session_id TEXT, seq INTEGER, type TEXT, time_created INTEGER, data TEXT); CREATE TABLE session_v2(id TEXT, fork_session_id TEXT, fork_boundary TEXT); CREATE TABLE part(id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)');
  return { db, path };
}
const kilo = (id, tokens = { input: 100, output: 10, reasoning: 5, cache: { read: 20, write: 5 }, total: 140 }) => ({ id, sessionID: 's', role: 'assistant', modelID: 'qwen3-coder', time: { created: time }, tokens, content: 'SYNTHETIC_BODY' });
test('Kilo v2/v1/JSON message copies count once and message coverage excludes matching parts', async t => {
  const root = await fixture(t); const store = await kiloDb(root); if (!store) { t.skip('node:sqlite unavailable'); return; }
  const { db, path } = store;
  db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run('m', 's', 1, 'assistant', time, JSON.stringify(kilo('m')));
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('m', 's', time, JSON.stringify(kilo('m', { input: 999 })));
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run('step', 'm', 's', time, JSON.stringify({ type: 'step-finish', tokens: { input: 9999 } })); db.close();
  await file(root, '.local/share/kilo/storage/message/s/m.json', kilo('m'));
  await file(root, '.local/share/kilo/storage/part/m/step.json', { id: 'step', messageID: 'm', type: 'step-finish', tokens: { input: 9999 }, time: { created: time } });
  const before = await readFile(path); const result = await scan({ home: root, env: {}, sources: ['kilo-code'] });
  assert.equal(result.stats['kilo-code'].records, 1); assert.equal(result.stats['kilo-code'].tokens, 140); assert.deepEqual(buckets(result.records[0]), [100, 20, 5, 15]); assert.deepEqual(await readFile(path), before);
});
test('Kilo uncovered step-finish parts deduplicate SQLite/JSON and use message time/model', async t => {
  const root = await fixture(t); const store = await kiloDb(root); if (!store) { t.skip('node:sqlite unavailable'); return; }
  const { db } = store;
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('m', 's', time, JSON.stringify(kilo('m', undefined)));
  const part = { id: 'step', messageID: 'm', type: 'step-finish', tokens: { input: 8, output: 2, reasoning: 3, total: 10, cache: { read: 0, write: 0 } } };
  // Explicitly empty tokens leave the real step as the billable record.
  db.prepare('UPDATE message SET data = ?').run(JSON.stringify({ ...kilo('m'), tokens: {} }));
  db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run('step', 'm', 's', time, JSON.stringify(part)); db.close();
  await file(root, '.local/share/kilo/storage/part/m/step.json', part);
  const result = await scan({ home: root, env: {}, sources: ['kilo-code'] }); assert.equal(result.stats['kilo-code'].records, 1); assert.equal(result.stats['kilo-code'].tokens, 10); assert.equal(result.records[0].model, 'qwen3-coder');
});
test('Kilo sparse before/through fork boundaries exclude copied prefixes and warn when unresolved', async t => {
  const root = await fixture(t); const store = await kiloDb(root); if (!store) { t.skip('node:sqlite unavailable'); return; }
  const { db } = store; const insert = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)');
  for (const [id, session, seq, type] of [['p1', 'parent', 3, 'assistant'], ['p2', 'parent', 9, 'assistant'], ['copy', 'before', 3, 'assistant'], ['new', 'before', 4, 'assistant'], ['copy2', 'through', 9, 'assistant'], ['new2', 'through', 10, 'assistant'], ['unresolved', 'unknown', 1, 'assistant'], ['compaction', 'before', 5, 'compaction']]) insert.run(id, session, seq, type, time, JSON.stringify(kilo(id, { input: 10, output: 2 })));
  const fork = db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?)'); fork.run('before', 'parent', JSON.stringify({ type: 'before', messageID: 'p2' })); fork.run('through', 'parent', JSON.stringify({ type: 'through', messageID: 'p2' })); fork.run('unknown', 'parent', null); db.close();
  await file(root, '.local/share/kilo/storage/message/before/copy.json', kilo('copy', { input: 9999 }));
  const result = await scan({ home: root, env: {}, sources: ['kilo-code'] }); assert.equal(result.stats['kilo-code'].records, 5); assert.equal(result.stats['kilo-code'].tokens, 60); assert.equal(result.stats['kilo-code'].warnings['fork-boundary-unresolved'], 1);
});
test('Kilo retains legacy UI behind zero migrated placeholders, scans extension roots and never reads OpenCode roots', async t => {
  const root = await fixture(t); const usage = { tokensIn: 100, cacheReads: 20, cacheWrites: 5, tokensOut: 10 };
  await file(root, '.kilocode/cli/global/tasks/cli/ui_messages.json', [ui(usage)]);
  await file(root, 'vscode/User/globalStorage/kilocode.kilo-code/tasks/ext/ui_messages.json', [ui(usage, time, { modelId: 'deepseek-chat' })]);
  await file(root, '.local/share/kilo/storage/message/s/task_migrated_m.json', kilo('task_migrated_m', { input: 0, output: 0 }));
  await file(root, '.local/share/opencode/storage/message/s/ignored.json', kilo('ignored', { input: 999999 }));
  const result = await scan({ home: root, env: { VSCODE_APPDATA: join(root, 'vscode') }, sources: ['kilo-code'] });
  assert.equal(result.stats['kilo-code'].tokens, 220); assert.equal(result.stats['kilo-code'].records, 2); assert.equal(result.records.some(r => r.model === 'unknown'), true);
});
for (const custom of ['custom.db', 'nested/custom.db', 'absolute']) {
  test(`Kilo KILO_DB ${custom} resolves against its XDG data root`, async t => {
    const root = await fixture(t); const suffix = custom === 'absolute' ? 'external.db' : `xdg/kilo/${custom}`;
    const store = await kiloDb(root, suffix); if (!store) { t.skip('node:sqlite unavailable'); return; }
    store.db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('m', 's', time, JSON.stringify(kilo('m'))); store.db.close();
    const result = await scan({ home: root, env: { XDG_DATA_HOME: join(root, 'xdg'), KILO_DB: custom === 'absolute' ? store.path : custom }, sources: ['kilo-code'] }); assert.equal(result.stats['kilo-code'].tokens, 140);
  });
}
test('Kilo discovers channel databases and JSON-only part stores', async t => {
  const root = await fixture(t);
  await file(root, '.local/share/kilo/storage/part/m/part.json', { id: 'part', messageID: 'm', type: 'step-finish', time: { created: time }, tokens: { input: 3, output: 2, reasoning: 1, total: 6 } });
  const store = await kiloDb(root, '.local/share/kilo/kilo-beta.db');
  if (store) { store.db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('m2', 's', time, JSON.stringify(kilo('m2', { input: 1 }))); store.db.close(); }
  const result = await scan({ home: root, env: {}, sources: ['kilo-code'] }); assert.equal(result.stats['kilo-code'].tokens, store ? 7 : 6); assert.equal(result.records.find(r => r.key === 'kilo-code|id:part').model, 'unknown');
});

test('new parsers reject unsafe, fractional, negative and overlapping buckets with visible coverage warnings', () => {
  for (const bad of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
    const s = stats(); assert.equal(usageRecord('dsh', 'unknown', time, 'bad', { input: bad, cacheRead: 0, cacheWrite: 0, output: 0 }, s), undefined);
    assert.equal(s.warnings['usage-bucket-anomaly'], 1); assert.match(coverageNotice('dsh', s), /usage-bucket-anomaly=1/);
  }
  const s = stats(); assert.equal(usageRecord('cline', undefined, time, 'bad', { input: Number.MAX_SAFE_INTEGER, cacheRead: 1, cacheWrite: 0, output: 0 }, s), undefined);
  assert.equal(s.warnings['usage-bucket-anomaly'], 1);
  const inclusive = legacyUiRecord('roo-code', { ...ui({}), usage: { tokensIn: 1, cacheReads: 2 } }, 't', [], s); assert.equal(inclusive, undefined);
  assert.equal(s.warnings['usage-bucket-anomaly'], 2);
});
test('usage timestamps are required rather than inferred from file names or the scan date', () => {
  const s = stats(); assert.equal(qwenRecord(ledger('a', time), 'a', s, true), undefined);
  assert.equal(usageRecord('dsh', 'unknown', NaN, 'bad', { input: 1, cacheRead: 0, cacheWrite: 0, output: 0 }, s), undefined);
  assert.equal(s.warnings['usage-timestamp-missing'], 2); assert.match(coverageNotice('qwen-code', s), /usage-timestamp-missing/);
});
test('new public provider/model prefixes normalize while host, drive, path and email aliases stay private', () => {
  for (const prefix of ['deepseek', 'moonshot', 'moonshotai', 'kimi', 'qwen', 'dashscope', 'alibaba', 'zhipu', 'z-ai', 'zai', 'minimax', 'mistralai', 'meta-llama']) assert.equal(normalizeModel(`${prefix}/deepseek-v3`), 'deepseek-v3');
  for (const name of ['deepseek-v3', 'kimi-k2', 'qwen3-coder', 'glm-4', 'minimax-m2']) assert.equal(normalizeModel(`gateway/${name}`), name);
  for (const name of ['10.0.0.1', '[fd00::1]:443', 'employee.corp.internal', 'localhost:8888', 'route:10.0.0.1:deepseek-v3']) assert.match(normalizeModel(name), /^private-model-[a-f0-9]{12}$/);
  for (const name of ['C:/qwen3', '/Users/private/kimi-k2', 'person@example.com', '~/deepseek-v3', 'c:\\kimi-k2']) assert.equal(normalizeModel(name), 'unknown');
});

test('all fifteen sources are discovered in a read-only synthetic integration scan', async t => {
  const root = await fixture(t);
  await file(root, '.codex/sessions/a.jsonl', [{ type: 'session_meta', payload: { id: 'a' } }, { type: 'turn_context', payload: { model: 'gpt-test' } }, { type: 'event_msg', timestamp: iso, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 10, output_tokens: 2 } } } }], true);
  await file(root, '.claude/projects/a/a.jsonl', [{ type: 'assistant', timestamp: iso, requestId: 'r', message: { id: 'm', model: 'claude-test', usage: { input_tokens: 10, output_tokens: 2 } } }], true);
  await file(root, '.t3/userdata/providers/antigravity/a/brain/a/transcript.jsonl', [{ timestamp: iso, model: 'gemini-test', input_tokens: 10, output_tokens: 2 }], true);
  await file(root, '.gemini/tmp/a/chats/a.json', { messages: [{ type: 'gemini', timestamp: iso, id: 'm', model: 'gemini-test', tokens: { input: 10, output: 2 } }] });
  await file(root, '.grok/sessions/a/updates.jsonl', [{ timestamp: time / 1000, params: { _meta: { eventId: 'e' }, update: { sessionUpdate: 'turn_completed', usage: { inputTokens: 10, outputTokens: 2 } } } }], true);
  await file(root, '.local/share/opencode/storage/message/a/m.json', kilo('m', { input: 10, output: 2 }));
  await file(root, '.openclaw/agents/a/sessions/a.jsonl', [{ type: 'session', id: 'a' }, { type: 'message', id: 'm', timestamp: iso, message: { role: 'assistant', model: 'gpt-test', usage: { input: 10, output: 2 } } }], true);
  await file(root, '.dsh/sessions/a/session.jsonl', dsh('a', [dshEvent(dshUsage(10, 2))]), true);
  const uiPath = await file(root, '.cline/data/tasks/a/ui_messages.json', [ui({ tokensIn: 10, tokensOut: 2 }, time, { modelId: 'claude-test' })]);
  await file(root, '.vscode-mock/global-storage/tasks/a/ui_messages.json', [ui({ tokensIn: 10, tokensOut: 2 })]);
  await file(root, '.kilocode/cli/global/tasks/a/ui_messages.json', [ui({ tokensIn: 10, tokensOut: 2 })]);
  await file(root, '.kimi/sessions/a/wire.jsonl', [wire({}, 'a')], true);
  await file(root, '.qwen/usage/token-usage-a.jsonl', [ledger('a')], true);
  const zcodePath = join(root, '.zcode/cli/db/db.sqlite'); await mkdir(dirname(zcodePath), { recursive: true });
  const zcodeSqlite = await sqliteModule();
  if (zcodeSqlite) {
    const db = new zcodeSqlite.DatabaseSync(zcodePath);
    db.exec('CREATE TABLE model_usage(id TEXT, model_id TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, started_at INTEGER, completed_at INTEGER)');
    db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('z1', 'trae-cn/Kuka-T-max', 10, 2, 0, 0, time, time);
    db.close();
  }
  await file(root, '.kimi-code/sessions/ws/session/agents/main/wire.jsonl', [{ type: 'usage.record', agentId: 'main', model: 'magpie/marvis/Hy4', usage: { inputOther: 8, output: 2, inputCacheRead: 3, inputCacheCreation: 1 }, usageScope: 'turn', time }], true);
  const before = await stat(uiPath); const bytes = await readFile(uiPath);
  const result = await scan({ home: root, env: {}, workers: 1 });
  const report = buildReport(result.records, { year: 2026, tz: 'UTC', now: new Date('2027-01-01') });
  const expectedSources = zcodeSqlite ? [...SOURCES].sort() : SOURCES.filter(s => s !== 'zcode').sort();
  assert.equal(report.agentsCount, expectedSources.length); assert.deepEqual(report.sources, expectedSources); assertReport(report);
  assert.equal(report.totals.tokens, 7 * 12 + 20 + 12 + 12 + 12 + 20 + 110 + (zcodeSqlite ? 12 : 0) + 14);
  assert.equal(report.totals.tokens, result.records.reduce((n, r) => n + tokenSum(r), 0));
  assert.equal((await stat(uiPath)).mtimeMs, before.mtimeMs); assert.deepEqual(await readFile(uiPath), bytes); assert.doesNotMatch(JSON.stringify(report), /SYNTHETIC|REQUEST|sessionID/);
});
test('CLI accepts additional source flags and keeps anomaly warnings on stderr without verbose', async t => {
  const root = await fixture(t); await file(root, '.cline/data/sessions/root/lead.messages.json', { messages: [{ id: 'bad', role: 'assistant', ts: time, metrics: { inputTokens: 1, cacheReadTokens: 2 } }] });
  const env = { ...process.env, HOME: root, USERPROFILE: root, DSH_HOME: join(root, '.dsh'), CLINE_DIR: join(root, '.cline'), CLINE_DATA_DIR: join(root, '.cline/data'), CLINE_SESSION_DATA_DIR: join(root, '.cline/data/sessions'), KIMI_SHARE_DIR: join(root, '.kimi'), KIMI_CODE_HOME: join(root, '.kimi-code'), ZCODE_HOME: join(root, '.zcode'), XDG_DATA_HOME: join(root, '.local/share'), XDG_CONFIG_HOME: join(root, '.config'), QWEN_HOME: join(root, '.qwen'), QWEN_RUNTIME_DIR: join(root, '.qwen'), APPDATA: join(root, 'appdata'), VSCODE_APPDATA: join(root, 'vscode') }; delete env.KILO_DB;
  const { spawnSync } = await import('node:child_process');
  const cli = spawnSync(process.execPath, ['dist/cli.js', '--sources', extra.join(','), '--year', '2026', '--tz', 'UTC', '--json'], { env, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr); assert.match(cli.stderr, /usage-bucket-anomaly=1/); assert.match(cli.stderr, /partial scan coverage/); assert.equal(JSON.parse(cli.stdout).generatedBy, 'modeldial-wrapped@0.2.0');
  assert.equal(execFileSync(process.execPath, ['dist/cli.js', '--help'], { encoding: 'utf8' }).includes(extra.join(',')), true);
});

test('DSH nested fork seed markers exclude all inherited attempts through the final boundary', async t => {
  const root = await fixture(t);
  const inherited = dshEvent(dshUsage(1000));
  const rows = [inherited, { type: 'session/end-seed', data: {} }, { ...inherited, data: { ...inherited.data, step: 2 } }, { type: 'session/end-seed', data: { inherited: true } }, dshEvent(dshUsage(), 10)];
  await file(root, '.dsh/sessions/grandchild/session.jsonl', dsh('grandchild', rows, { isSeeded: true, parentSession: 'child' }), true);
  const result = await scan({ home: root, env: {}, sources: ['dsh'] }); assert.equal(result.stats.dsh.tokens, 20); assert.equal(result.stats.dsh.records, 1);
});
test('DSH failed assistant attempts are billable and invalid replacements preserve the last valid sample', async t => {
  const root = await fixture(t);
  const rows = [{ ...dshEvent(undefined), type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [{ type: 'usage', usage: dshUsage() }] } }, dshEvent({ inputTokens: -1 }, 1), { type: 'llm/retry-started', data: { turn: 1, step: 1 } }, dshEvent(dshUsage(3), 2)];
  await file(root, '.dsh/sessions/a/session.jsonl', dsh('a', rows), true);
  const result = await scan({ home: root, env: {}, sources: ['dsh'] }); assert.equal(result.stats.dsh.tokens, 33); assert.equal(result.stats.dsh.records, 2); assert.equal(result.stats.dsh.warnings['usage-bucket-anomaly'], 1);
});
test('DSH a valid empty higher generation does not resurrect older usage', async t => {
  const root = await fixture(t);
  await file(root, '.dsh/sessions/a/session.v2.jsonl', dsh('a', [dshEvent(dshUsage(999))]), true);
  await file(root, '.dsh/sessions/a/session.v10.jsonl', dsh('a', []), true);
  const result = await scan({ home: root, env: {}, sources: ['dsh'] }); assert.equal(result.stats.dsh.tokens, 0); assert.equal(result.stats.dsh.records, 0);
});
test('UI extraction only trusts usage inside the eligible text string', () => {
  const rows = parseUiMessages(JSON.stringify([{ type: 'say', say: 'api_req_started', ts: time, usage: { tokensIn: 9999 } }]));
  assert.equal(rows[0].usage, undefined);
});
test('Kimi nested child layouts suppress the corresponding parent mirror at each depth', async t => {
  const root = await fixture(t);
  await file(root, '.kimi/sessions/project/root/wire.jsonl', [nested('child', wire({}, undefined))], true);
  await file(root, '.kimi/sessions/project/root/subagents/child/wire.jsonl', [wire({}, 'child'), nested('grand', wire({}, undefined))], true);
  await file(root, '.kimi/sessions/project/root/subagents/child/subagents/grand/wire.jsonl', [wire({}, undefined)], true);
  const result = await scan({ home: root, env: {}, sources: ['kimi-cli'] }); assert.equal(result.stats['kimi-cli'].tokens, 40); assert.equal(result.stats['kimi-cli'].records, 2);
});
test('Qwen chat fork copies and explicit execution copies are counted once', async t => {
  const root = await fixture(t);
  await file(root, '.qwen/projects/p/chats/a.jsonl', [chat('uuid', iso, { sessionId: 'parent' }), chat('one-exec', iso, { executionId: 'shared' })], true);
  await file(root, '.qwen/projects/p/chats/fork.jsonl', [chat('uuid', iso, { sessionId: 'fork' }), chat('two-exec', iso, { executionId: 'shared' })], true);
  const result = await scan({ home: root, env: {}, sources: ['qwen-code'] }); assert.equal(result.stats['qwen-code'].records, 2); assert.equal(result.stats['qwen-code'].tokens, 230);
});
test('Kilo preserves parent model metadata when a legacy part supplies all usage', async t => {
  const root = await fixture(t);
  const parent = kilo('m'); delete parent.tokens; delete parent.modelID; parent.model = { modelID: 'deepseek-chat' };
  await file(root, '.local/share/kilo/storage/message/s/m.json', parent);
  await file(root, '.local/share/kilo/storage/part/m/part.json', { id: 'part', messageID: 'm', type: 'step-finish', tokens: { input: 8, output: 2 } });
  const result = await scan({ home: root, env: {}, sources: ['kilo-code'] }); assert.equal(result.stats['kilo-code'].tokens, 10); assert.equal(result.records[0].model, 'deepseek-chat');
});
test('Kilo a stable record ID deduplicates across message and step schema migrations', async t => {
  const root = await fixture(t);
  await file(root, '.local/share/kilo/storage/message/s/m.json', kilo('stable-step', { input: 8, output: 2 }));
  await file(root, '.local/share/kilo/storage/part/old/part.json', { id: 'stable-step', messageID: 'old', type: 'step-finish', time: { created: time }, tokens: { input: 8, output: 2 } });
  const result = await scan({ home: root, env: {}, sources: ['kilo-code'] }); assert.equal(result.stats['kilo-code'].records, 1); assert.equal(result.stats['kilo-code'].tokens, 10);
});
test('Kilo malformed SQLite records and unsupported schemas surface incomplete coverage', async t => {
  const root = await fixture(t); const store = await kiloDb(root); if (!store) { t.skip('node:sqlite unavailable'); return; }
  store.db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('broken', 's', time, '{'); store.db.close();
  const sqlite = await sqliteModule(); const db = new sqlite.DatabaseSync(join(root, '.local/share/kilo/kilo-empty.db')); db.exec('CREATE TABLE unrelated(id TEXT)'); db.close();
  const result = await scan({ home: root, env: {}, sources: ['kilo-code'] }); assert.equal(result.stats['kilo-code'].malformed, 1); assert.equal(result.stats['kilo-code'].warnings['sqlite-unsupported-schema'], 1); assert.match(coverageNotice('kilo-code', result.stats['kilo-code']), /partial scan coverage/);
});
test('Kilo continues JSON scanning with a visible warning when node:sqlite is unavailable', async t => {
  const root = await fixture(t);
  await file(root, '.local/share/kilo/kilo.db', Buffer.from('database-placeholder'));
  await file(root, '.local/share/kilo/storage/message/s/m.json', kilo('m', { input: 8, output: 2 }));
  const loader = await file(root, 'deny-sqlite.mjs', 'export async function resolve(specifier, context, next) { if (specifier === "node:sqlite") throw new Error("Synthetic missing sqlite"); return next(specifier, context); }');
  const runner = await file(root, 'runner.mjs', `import { scan } from ${JSON.stringify(new URL('../dist/scan.js', import.meta.url).href)}; const result = await scan({ home: ${JSON.stringify(root)}, env: {}, sources: ['kilo-code'] }); console.log(JSON.stringify(result.stats['kilo-code']));`);
  const output = JSON.parse(execFileSync(process.execPath, ['--no-warnings', '--loader', pathToFileURL(loader).href, runner], { encoding: 'utf8' }));
  assert.equal(output.tokens, 10); assert.equal(output.warnings['sqlite-unavailable'], 1); assert.equal(output.skipped, 1);
});
for (const force of [undefined, 'js', 'system']) {
  test(`Zstd ${force ?? 'default'} rejects an empty or one-byte stream`, async t => {
    const root = await fixture(t);
    for (const bytes of [Buffer.alloc(0), Buffer.from([0x28])]) { const path = await file(root, 'empty.zst', bytes); await assert.rejects(readLines(path, () => {}, undefined, force)); }
  });
}

test('Zstd rejects unavailable dictionaries and block lengths exceeding the declared window', async t => {
  const root = await fixture(t); const frame = rawFrame(Buffer.from('metadata\n'));
  const withDictionary = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0xa1, 1]), frame.subarray(5)]);
  const tooLarge = rawFrame(Buffer.from('x'.repeat(2000)));
  const smallWindow = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0, 0]), tooLarge.subarray(9)]);
  for (const [i, bytes] of [withDictionary, smallWindow].entries()) {
    const path = await file(root, `unsupported-${i}.zst`, bytes);
    for (const force of [undefined, 'js']) await assert.rejects(readLines(path, () => {}, undefined, force));
  }
});

test('DSH legacy seedLength remains authoritative across inherited seed markers', async t => {
  const root = await fixture(t);
  const inherited = dshEvent(dshUsage(1000));
  await file(root, '.dsh/sessions/a/session.jsonl', dsh('a', [{ type: 'session/end-seed', data: {} }, inherited, dshEvent(dshUsage(), 10)], { seedLength: 2 }), true);
  const result = await scan({ home: root, env: {}, sources: ['dsh'] }); assert.equal(result.stats.dsh.tokens, 20); assert.equal(result.stats.dsh.records, 1);
});

test('eligible UI request bodies skip raw Unicode escape spans without decoding body characters', t => {
  const inner = JSON.stringify({ request: 'SYNTHETIC_BODY\\\"\n', tokensIn: 4, tokensOut: 2 });
  const encoded = JSON.stringify(inner).replace('SYNTHETIC', '\\u0053YNTHETIC');
  const original = String.fromCharCode; let bodyDecodes = 0;
  t.mock.method(String, 'fromCharCode', (...codes) => { if (codes.includes(0x53)) bodyDecodes++; return original(...codes); });
  const rows = parseUiMessages(`[{"text":${encoded},"type":"say","say":"api_req_started","ts":${time}}]`);
  assert.equal(rows[0].usage.tokensIn, 4); assert.equal(bodyDecodes, 0); assert.doesNotMatch(JSON.stringify(rows), /SYNTHETIC/);
});

test('Review-H1 UI extractor and dynamic model maps never decode nested request/body strings', () => {
  const secret = 'SYNTHETIC_SECRET_BODY_'.repeat(12000);
  const rows = parseUiMessages(JSON.stringify([
    { type: 'say', say: 'api_req_started', ts: time, text: JSON.stringify({ tokensIn: 4, tokensOut: 2, modelUsage: { request: secret }, models: { leak: secret }, request: secret }) },
  ]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].usage.tokensIn, 4);
  assert.equal(rows[0].usage.tokensOut, 2);
  assert.equal(rows[0].usage.modelUsage, undefined);
  assert.equal(rows[0].usage.models, undefined);
  assert.equal(JSON.stringify(rows).includes('SYNTHETIC_SECRET_BODY'), false);
  const meta = parseMetadata(JSON.stringify({ modelUsage: { request: secret, 'grok-fast': { inputTokens: 10, request: secret } } }));
  assert.equal(meta.modelUsage.request, undefined);
  assert.equal(meta.modelUsage['grok-fast'].inputTokens, 10);
  assert.equal(JSON.stringify(meta).includes('SYNTHETIC_SECRET_BODY'), false);
});

test('Review-H2 model prefix stripping never bypasses Windows drive letters (absolute or relative) or private hosts', () => {
  for (const leaky of [
    'openai/c:/qwen3-payroll',
    'deepseek/z:/deepseek-private-project',
    'deepseek/z:payroll',
    'openai/c:qwen3-payroll',
    'z:payroll',
    'c:qwen3-payroll',
    'openrouter/openai/c:/gpt-secret',
    'employee.corp.internal/gpt-5',
    '10.0.0.5/deepseek-r1',
  ]) {
    assert.equal(normalizeModel(leaky), 'unknown', leaky);
    const report = buildReport([{ source: 'dsh', model: leaky, timestamp: time, key: leaky, input: 10, cacheRead: 0, cacheWrite: 0, output: 2 }], { year: 2026, tz: 'UTC', now: new Date('2027-01-01') });
    assert.equal(report.peakModel, 'unknown');
    assert.equal(JSON.stringify(report).includes('payroll'), false);
    assert.equal(JSON.stringify(report).includes('private-project'), false);
    assertReport(report);
    for (const field of ['peakModel', 'topModels', 'recentHighlight']) {
      const copy = structuredClone(report);
      if (field === 'peakModel') copy.peakModel = 'z:payroll';
      else if (field === 'topModels') copy.topModels[0].model = 'c:qwen3-payroll';
      else copy.recentHighlight.model = 'z:payroll';
      assert.throws(() => assertReport(copy), `assertReport must reject ${field}`);
    }
  }
  assert.equal(normalizeModel('deepseek/deepseek-reasoner'), 'deepseek-reasoner');
  assert.equal(normalizeModel('openrouter/qwen/qwen3-coder-plus'), 'qwen3-coder-plus');
  assert.equal(normalizeModel('synthetic-route/grok-test'), 'grok-test');
});

function makeKiloId(prefix, direction, ts, counter = 1, salt = 'AAAAAAAAAAAAAA') {
  let now = BigInt(ts) * 0x1000n + BigInt(counter);
  if (direction === 'descending') now = ~now;
  const bytes = Buffer.alloc(6);
  for (let i = 0; i < 6; i++) bytes[i] = Number((now >> BigInt(40 - 8 * i)) & 0xffn);
  return `${prefix}_${bytes.toString('hex')}${salt}`;
}

test('Review-H3 Kilo real 48-bit Identifier encoding preserves simultaneous free sessions and deduplicates sessionless forks', async t => {
  const root = await fixture(t);
  // Direction 1: two independent free sessions with real ascending IDs & session.time_created <= msg.time.created -> keep BOTH (24 tokens)
  const storeA = await kiloDb(root, '.local/share/kilo/kilo.db'); if (!storeA) { t.skip('node:sqlite unavailable'); return; }
  storeA.db.exec('CREATE TABLE session(id TEXT, time_created INTEGER)');
  const m1 = makeKiloId('msg', 'ascending', time, 1, 'AAAAAAAAAAAAAA');
  const m2 = makeKiloId('msg', 'ascending', time, 2, 'BBBBBBBBBBBBBB');
  storeA.db.prepare('INSERT INTO session VALUES (?, ?)').run('s1', time - 1000);
  storeA.db.prepare('INSERT INTO session VALUES (?, ?)').run('s2', time - 500);
  storeA.db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(m1, 's1', time, JSON.stringify({ ...kilo(m1, { input: 10, output: 2 }), sessionID: 's1', cost: 0 }));
  storeA.db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(m2, 's2', time, JSON.stringify({ ...kilo(m2, { input: 10, output: 2 }), sessionID: 's2', cost: 0 }));
  storeA.db.close();
  let result = await scan({ home: root, env: {}, sources: ['kilo-code'] });
  assert.equal(result.stats['kilo-code'].records, 2);
  assert.equal(result.stats['kilo-code'].tokens, 24);
  assert.equal(result.stats['kilo-code'].warnings['fork-replay-records-removed'], undefined);
  assert.equal(result.stats['kilo-code'].warnings['fork-boundary-unresolved'], undefined);

  // Direction 2: NO session table, free original + free fork using real Identifier.create() timestamps -> deduplicate to 1 (12 tokens)
  const root2 = await fixture(t);
  const storeB = await kiloDb(root2, '.local/share/kilo/kilo.db');
  const origId = makeKiloId('msg', 'ascending', time, 1, 'CCCCCCCCCCCCCC');
  const forkId = makeKiloId('msg', 'ascending', time + 5000, 1, 'DDDDDDDDDDDDDD');
  const sesOrig = makeKiloId('ses', 'descending', time - 1000, 1, 'EEEEEEEEEEEEEE');
  const sesFork = makeKiloId('ses', 'descending', time + 5000, 1, 'FFFFFFFFFFFFFF');
  storeB.db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(origId, sesOrig, time, JSON.stringify({ ...kilo(origId, { input: 10, output: 2 }), sessionID: sesOrig, cost: 0 }));
  storeB.db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(forkId, sesFork, time, JSON.stringify({ ...kilo(forkId, { input: 10, output: 2 }), sessionID: sesFork, cost: 0 }));
  storeB.db.close();
  result = await scan({ home: root2, env: {}, sources: ['kilo-code'] });
  assert.equal(result.stats['kilo-code'].records, 1);
  assert.equal(result.stats['kilo-code'].tokens, 12);
  assert.equal(result.stats['kilo-code'].warnings['fork-replay-records-removed'], 1);
});

test('Review-H3 Kilo legacy Session.fork() zero-cost clones deduplicate while preserving free post-fork work', async t => {
  const root = await fixture(t); const store = await kiloDb(root); if (!store) { t.skip('node:sqlite unavailable'); return; }
  const { db } = store;
  db.exec('CREATE TABLE session(id TEXT, time_created INTEGER)');
  // Case A: paid original + zero-cost fork clone in message table (even without session timestamp gap)
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('m-orig', 's-orig', time, JSON.stringify({ ...kilo('m-orig', { input: 10, output: 2 }), sessionID: 's-orig', cost: 0.01 }));
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('m-fork', 's-fork', time, JSON.stringify({ ...kilo('m-fork', { input: 10, output: 2 }), sessionID: 's-fork', cost: 0 }));
  // Case B: free original + free fork clone disambiguated by session.time_created, plus genuine free post-fork turn
  const t2 = time + 10000; const tFork = time + 50000; const tNew = time + 60000;
  db.prepare('INSERT INTO session VALUES (?, ?)').run('s-free-orig', t2);
  db.prepare('INSERT INTO session VALUES (?, ?)').run('s-free-fork', tFork);
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('free-orig', 's-free-orig', t2, JSON.stringify({ ...kilo('free-orig', { input: 20, output: 5 }), sessionID: 's-free-orig', time: { created: t2 }, cost: 0 }));
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('free-clone', 's-free-fork', t2, JSON.stringify({ ...kilo('free-clone', { input: 20, output: 5 }), sessionID: 's-free-fork', time: { created: t2 }, cost: 0 }));
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('free-new', 's-free-fork', tNew, JSON.stringify({ ...kilo('free-new', { input: 30, output: 5 }), sessionID: 's-free-fork', time: { created: tNew }, cost: 0 }));
  db.close();
  const result = await scan({ home: root, env: {}, sources: ['kilo-code'] });
  assert.equal(result.stats['kilo-code'].records, 3);
  assert.equal(result.stats['kilo-code'].tokens, 12 + 25 + 35);
  assert.equal(result.stats['kilo-code'].warnings['fork-replay-records-removed'], 2);
});

test('Review-M4 DSH malformed latest generation falls back to the next valid generation', async t => {
  const root = await fixture(t);
  await file(root, '.dsh/sessions/a/session.v1.jsonl', dsh('a', [dshEvent({ inputTokens: 100, outputTokens: 1 })]), true);
  await file(root, '.dsh/sessions/a/session.v2.jsonl', `${JSON.stringify({ type: 'session', id: 'a' })}\n${JSON.stringify(dshEvent({ inputTokens: 10, outputTokens: 1 }))}\n{truncated\n`);
  const result = await scan({ home: root, env: {}, sources: ['dsh'] });
  assert.equal(result.stats.dsh.records, 1);
  assert.equal(result.stats.dsh.tokens, 101);
  assert.equal(result.stats.dsh.warnings['session-generation-invalid'], 1);
  assert.ok(result.stats.dsh.malformed >= 1);
});

test('Review-M5 invalid Qwen ledger record does not claim dedup identity or suppress valid chat', async t => {
  const root = await fixture(t);
  await file(root, '.qwen/usage/token-usage-2026-05.jsonl', [ledger('bad', iso, { executionId: 'shared-exec', inputTokens: -1 })], true);
  await file(root, '.qwen/projects/p/chats/s.jsonl', [chat('good', iso, { executionId: 'shared-exec', usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 0, candidatesTokenCount: 10, totalTokenCount: 110 } })], true);
  const result = await scan({ home: root, env: {}, sources: ['qwen-code'] });
  assert.equal(result.stats['qwen-code'].warnings['usage-bucket-anomaly'], 1);
  assert.equal(result.stats['qwen-code'].records, 1);
  assert.equal(result.stats['qwen-code'].tokens, 110);
});

test('Review-M6 Kimi empty child wire file falls back to parent SubagentEvent mirror', async t => {
  const root = await fixture(t);
  await file(root, '.kimi/sessions/p/root/wire.jsonl', [nested('child', wire({ input_other: 10, input_cache_read: 0, input_cache_creation: 0, output: 1 }))], true);
  await file(root, '.kimi/sessions/p/root/subagents/child/wire.jsonl', '');
  const result = await scan({ home: root, env: {}, sources: ['kimi-cli'] });
  assert.equal(result.stats['kimi-cli'].records, 1);
  assert.equal(result.stats['kimi-cli'].tokens, 11);
});

test('Review-M7 Kilo SQLite v2 session_message outranks v1 message across separate database files', async t => {
  const root = await fixture(t);
  const beta = await kiloDb(root, '.local/share/kilo/kilo-beta.db'); if (!beta) { t.skip('node:sqlite unavailable'); return; }
  beta.db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('shared', 's', time, JSON.stringify(kilo('shared', { input: 10, output: 1 }))); beta.db.close();
  const main = await kiloDb(root, '.local/share/kilo/kilo.db');
  main.db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)').run('shared', 's', 1, 'assistant', time, JSON.stringify(kilo('shared', { input: 100, output: 1 }))); main.db.close();
  const result = await scan({ home: root, env: {}, sources: ['kilo-code'] });
  assert.equal(result.stats['kilo-code'].records, 1);
  assert.equal(result.stats['kilo-code'].tokens, 101);
});

test('Review-M8 Kilo SQLite projection rejects non-scalar object token payloads before JS materialization', async t => {
  const root = await fixture(t); const store = await kiloDb(root); if (!store) { t.skip('node:sqlite unavailable'); return; }
  const huge = { request: 'SYNTHETIC_SQLITE_BODY_'.repeat(10000) };
  store.db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run('bad-shape', 's', time, JSON.stringify({ role: 'assistant', modelID: 'qwen3-coder', time: { created: time }, tokens: { input: huge, output: 2 } }));
  store.db.close();
  const result = await scan({ home: root, env: {}, sources: ['kilo-code'] });
  assert.equal(result.stats['kilo-code'].records, 0);
  assert.equal(result.stats['kilo-code'].tokens, 0);
  assert.equal(result.stats['kilo-code'].warnings['usage-bucket-anomaly'], 1);
});

test('Review-M9 native and system Zstd reject corrupted sequence counts in checksumless compressed blocks', async t => {
  const root = await fixture(t);
  const bytes = Buffer.from('KLUv/WAQDU0BAPh7InVzYWdlIjp7ImlucHV0IjoxMjMsIm91dDQ1fX0KAgDpPcprQZhj', 'base64');
  bytes[42] ^= 1;
  const path = await file(root, 'corrupt-seq.zst', bytes);
  await assert.rejects(readLines(path, () => {}));
  await assert.rejects(readLines(path, () => {}, undefined, 'system'));
});

test('Review-M10 Zstd ignores RFC 8878 unused bit 4 (0x10) and rejects reserved bit 3 (0x08)', async t => {
  const root = await fixture(t);
  const base = Buffer.from('KLUv/SQMYQAAeyJpbnB1dCI6N30KyvNQnw==', 'base64');
  const unused = Buffer.from(base); unused[4] |= 0x10;
  const reserved = Buffer.from(base); reserved[4] |= 0x08;
  const unusedPath = await file(root, 'unused.zst', unused);
  const reservedPath = await file(root, 'reserved.zst', reserved);
  for (const force of [undefined, 'js', 'system']) {
    const lines = [];
    await readLines(unusedPath, line => lines.push(line), undefined, force);
    assert.deepEqual(lines, ['{"input":7}'], `unused bit 4 should succeed on ${force ?? 'default'}`);
    await assert.rejects(readLines(reservedPath, () => {}, undefined, force), `reserved bit 3 should reject on ${force ?? 'default'}`);
  }
});

test('Review-M11 out-of-Date safe integer timestamps are rejected with warning and never crash buildReport', () => {
  const s = stats();
  const bad = usageRecord('dsh', 'deepseek-chat', Number.MAX_SAFE_INTEGER, 'k', { input: 10, cacheRead: 0, cacheWrite: 0, output: 2 }, s);
  assert.equal(bad, undefined);
  assert.equal(s.warnings['usage-timestamp-missing'], 1);
  const report = buildReport(bad ? [bad] : [], { year: 2026, tz: 'UTC', now: new Date('2027-01-01') });
  assert.equal(report.totals.tokens, 0);
  assertReport(report);
});
