import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, assertReport, normalizeModel, familyOf } from '../dist/report.js';
import { MODEL_CATALOG, canonicalModel, modelSeries } from '../dist/model-catalog.js';

const iso = '2026-05-01T12:00:00.000Z';
const time = Date.parse(iso);
const opts = { year: 2026, tz: 'UTC', now: new Date('2027-01-01') };

test('the full ModelDial model directory is normalized and classified without unknown labels', () => {
  assert.equal(MODEL_CATALOG.length, 77);
  assert.equal(MODEL_CATALOG.filter(m => !m.hidden).length, 66);
  for (const entry of MODEL_CATALOG) {
    const normalized = normalizeModel(entry.id);
    assert.notEqual(normalized, 'unknown', entry.id);
    assert.equal(normalized, entry.canonical, entry.id);
    if (entry.name) {
      const named = normalizeModel(entry.name);
      assert.notEqual(named, 'unknown', entry.name);
      assert.equal(named, entry.canonical, entry.name);
    }
    const expectedFamily = ({ claude: 'claude', openai: 'openai', gemini: 'gemini', grok: 'grok' })[entry.series] ?? 'other';
    assert.equal(familyOf(normalized), expectedFamily, entry.id);
    assert.equal(familyOf(entry.id), expectedFamily, entry.id);
    const report = buildReport([{ source: 'codex', model: entry.id, timestamp: time, key: entry.id, input: 10, cacheRead: 0, cacheWrite: 0, output: 0 }], opts);
    assertReport(report);
    assert.equal(report.topModels[0].model, entry.canonical);
    assert.equal(report.topModels[0].family, expectedFamily);
  }
});

test('gateway routes and local log aliases resolve to canonical site model labels', () => {
  const cases = [
    ['magpie/marvis/Hy4', 'hy4-dev', 'other'],
    ['magpie/casa/gpt-6.1-sol', 'gpt-6.1-sol', 'openai'],
    ['magpie/openminds/gpt-6.3-astra', 'gpt-6.3-astra', 'openai'],
    ['marvis/DeepSeek V4.1 Flash', 'deepseek-v4.1-flash', 'other'],
    ['marvis/deepseek-v4.1-flash-1214', 'deepseek-v4.1-flash-1214', 'other'],
    ['marvis/deepseek-v4-1-flash-261017', 'deepseek-v4-1-flash-261017', 'other'],
    ['trae-cn/deepseek-v4.1-flash-max', 'deepseek-v4.1-flash-max', 'other'],
    ['auto/kimi-k3.1-pro', 'k3.1-pro', 'other'],
    ['GLM-5.3-Flash', 'glm-5.3-flash', 'other'],
    ['anthropic/haiku-5.5', 'haiku-5.5', 'claude'],
    ['google/gemini-4-neon', 'gemini-4-neon', 'gemini'],
    ['openrouter/meta/muse-wonder', 'muse-wonder', 'other'],
    ['openrouter/baidu/ernie-5.5-flash-preview:free', 'ernie-5.5-flash-preview:free', 'other'],
    ['trae-cn/Kuka-T-max', 'kuka-t-max', 'other'],
    ['marvis/Hy4', 'hy4-dev', 'other'],
    ['DeepSeek V4.1 Flash (1214)', 'deepseek-v4.1-flash-1214', 'other'],
    ['trae-cn/minimax-m4', 'minimax-m78', 'other'],
  ];
  for (const [raw, expected, family] of cases) {
    assert.equal(normalizeModel(raw), expected, raw);
    assert.equal(familyOf(expected), family, raw);
  }
  assert.equal(canonicalModel('MiniMax-M3.1-Flash'), 'minimax-m3.1-flash');
  assert.equal(modelSeries('deepseek-v4-1-flash-261017'), 'deepseek');
  assert.equal(modelSeries('k3.1-pro'), 'kimi');
  assert.equal(normalizeModel('openrouter/openai/anthropic/claude-opus-5'), 'claude-opus-5');
  // Free-form strings with whitespace are not silently compacted into model labels.
  assert.equal(normalizeModel('acme internal model'), 'unknown');
  for (const leaky of ['employee.corp.internal/gpt-5', '10.0.0.5/deepseek-r1', 'private/path', 'Users/private/kimi-k2', 'openai/c:/qwen3-payroll']) {
    assert.equal(normalizeModel(leaky), 'unknown', leaky);
  }
});
