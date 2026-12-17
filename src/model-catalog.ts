// Model catalog snapshot derived from the public ModelDial model directory
// (https://modeldial.com/models, publication 2026-12-14, fetched 2026-12-17):
// 66 visible models (134 configurations) plus hidden catalog IDs.
// Canonical labels follow the site model_id with its single vendor/route
// prefix removed, lowercased to match this CLI's existing normalization.
import type { Family } from './types.js';

export type ModelSeries =
  | 'claude' | 'openai' | 'gemini' | 'grok'
  | 'deepseek' | 'glm' | 'kimi' | 'qwen' | 'minimax' | 'mimo' | 'doubao' | 'ernie'
  | 'step' | 'hy' | 'muse' | 'longcat' | 'ling' | 'amazon' | 'nvidia' | 'subq' | 'other';

export interface CatalogModel {
  id: string;
  canonical: string;
  name: string;
  series: ModelSeries;
  hidden: boolean;
}

const RAW_CATALOG: ReadonlyArray<readonly [string, string, ModelSeries, boolean?]> = [
  ['claude-fable-5-1', 'Claude Fable 5.1', 'claude'],
  ['anthropic/claude-fable-5.2', 'Claude Fable 5.2', 'claude'],
  ['claude-opus-4-8', 'Claude Opus 4.8', 'claude'],
  ['claude-opus-5', 'Claude Opus 5', 'claude'],
  ['claude-opus-5-5', 'Claude Opus 5.5', 'claude'],
  ['anthropic/claude-sonnet-5.5', 'Claude Sonnet 5.5', 'claude'],
  ['stealth/crouton-alpha', 'Crouton Alpha', 'other'],
  ['deepseek-flash', 'DeepSeek V4.1 Flash (1017)', 'deepseek'],
  ['deepseek-v4-flash', 'DeepSeek V4 Flash', 'deepseek'],
  ['deepseek-v4-flash-vision-exp', 'DeepSeek V4 Flash Vision Exp', 'deepseek', true],
  ['deepseek-v4-pro', 'DeepSeek V4 Pro', 'deepseek'],
  ['deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash (1214)', 'deepseek'],
  ['deepseek-v4.1-flash-expires-on-0910', 'DeepSeek V4.1 Flash (0910)', 'deepseek'],
  ['dot', '', 'other', true],
  ['doubao-seed-2-1-pro-260915', 'Doubao Seed 2.1 Pro (260915)', 'doubao'],
  ['egg-alpha', 'Egg Alpha', 'other'],
  ['amazon/ergo-1.0', 'Amazon Ergo', 'amazon'],
  ['baidu/ernie-5.5-flash-preview:free', 'ERNIE 5.5 Flash Preview', 'ernie'],
  ['gemini-3.7-flash-high', 'Gemini 3.7 Flash', 'gemini'],
  ['gemini-3.8-flash-high', 'Gemini 3.8 Flash', 'gemini'],
  ['gemini-4-argon', 'Gemini 4 Argon', 'gemini'],
  ['gemini-4-carbon', 'Gemini 4 Carbon', 'gemini'],
  ['google/gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'gemini'],
  ['google/gemini-4-neon', 'Gemini 4 Neon', 'gemini'],
  ['glm-5.3', 'GLM-5.3', 'glm'],
  ['glm-5.3-flash', 'GLM-5.3-Flash', 'glm'],
  ['glm-5.4', 'GLM-5.4', 'glm'],
  ['gpt-5.6-luna', 'GPT-5.6 Luna', 'openai'],
  ['gpt-5.6-sol', 'GPT-5.6 Sol', 'openai'],
  ['gpt-5.6-terra', 'GPT-5.6 Terra', 'openai'],
  ['gpt-6-astra', 'GPT-6 Astra', 'openai'],
  ['gpt-6-luna', 'GPT-6 Luna', 'openai'],
  ['gpt-6-sol', 'GPT-6 Sol', 'openai'],
  ['gpt-6.1-sol', 'GPT-6.1 Sol', 'openai'],
  ['gpt-6.1-terra', 'GPT-6.1 Terra', 'openai'],
  ['gpt-6.2-astra', 'GPT-6.2 Astra', 'openai'],
  ['gpt-6.2-sol', 'GPT-6.2 Sol', 'openai'],
  ['gpt-6.3-astra', 'GPT-6.3 Astra', 'openai'],
  ['grok-4.6', 'Grok 4.6', 'grok'],
  ['grok-4.7', 'Grok 4.7', 'grok'],
  ['grok-bot', '', 'grok', true],
  ['anthropic/haiku-5.5', 'Claude Haiku 5.5', 'claude'],
  ['qoder/hmodel', 'HungerG', 'other'],
  ['hy4-dev', 'HY4', 'hy'],
  ['hy4-flash-dev', 'HY4-flash', 'hy'],
  ['hy4-preview', 'HY4 Preview', 'hy', true],
  ['k3', 'Kimi K3', 'kimi'],
  ['k3.1-pro', 'Kimi K3.1 Pro', 'kimi'],
  ['kimi-for-coding', 'Kimi K2.8 (Coding)', 'kimi'],
  ['trae-cn/Kuka-T-max', 'Kuka-T', 'other'],
  ['Ling-3.2-flash', 'Ling-3.2-Flash', 'ling'],
  ['qoder/lmodel', 'QoDuck', 'other', true],
  ['LongCat-2.5', '', 'longcat'],
  ['longcat-2.5-preview-free', '', 'longcat', true],
  ['mimo-v2.6-flash', 'MiMo-V2.6-Flash', 'mimo'],
  ['mimo-v2.6-pro', 'MiMo-V2.6-Pro', 'mimo'],
  ['MiniMax-M3', 'MiniMax M3', 'minimax'],
  ['MiniMax-M3.1-Flash', 'MiniMax M3.1 Flash', 'minimax'],
  ['MiniMax-M3.1-Flash-Preview', 'MiniMax M3.1 Flash Preview', 'minimax', true],
  ['MiniMax-M78', 'MiniMax M4', 'minimax'],
  ['meta/muse-ember-1.1:free', 'Muse Ember 1.1', 'muse'],
  ['muse-spark-1.3-contributor', 'Muse Spark 1.3', 'muse'],
  ['meta/muse-wonder', 'Muse Wonder', 'muse'],
  ['nvidia/nemotron-3-ultra-550b-a55b:free', 'NVIDIA Nemotron 3 Ultra (550B-A55B)', 'nvidia'],
  ['qwen/qwen3.8-27b', 'Qwen3.8-27B', 'qwen', true],
  ['qwen3.8-flash', 'Qwen3.8-Flash', 'qwen'],
  ['qwen3.8-max', 'Qwen3.8-Max', 'qwen'],
  ['qwen/qwen4-35b-a3b', 'Qwen4-35B-A3B', 'qwen'],
  ['qwen4-max', 'Qwen-4-Max', 'qwen'],
  ['qwen4-max-preview', 'Qwen4-Max-Preview', 'qwen', true],
  ['space-bunny-free', 'Space Bunny', 'other', true],
  ['step-5', 'Step-5', 'step'],
  ['step-5-preview', 'Step-5 Preview', 'step'],
  ['subq-savant-1.4-free', 'SubQ Savant 1.4', 'subq'],
  ['devin/swe-2-1', 'SWE-2.1', 'other'],
  ['stealth/tinsel-alpha', 'Tinsel Alpha', 'other'],
  ['union-alpha', '', 'other', true],
];

export function catalogSlug(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9._:+-]+/g, '-').replace(/^-+|-+$/g, '');
}
function canonicalOf(id: string): string {
  const lower = id.toLowerCase();
  const slash = lower.indexOf('/');
  return slash >= 0 ? lower.slice(slash + 1) : lower;
}

export const MODEL_CATALOG: readonly CatalogModel[] = RAW_CATALOG.map(([id, name, series, hidden]) => ({
  id, canonical: canonicalOf(id), name, series, hidden: hidden === true,
}));

const canonicalByKey = new Map<string, string>();
const entryByCanonical = new Map<string, CatalogModel>();
for (const entry of MODEL_CATALOG) {
  entryByCanonical.set(entry.canonical, entry);
  canonicalByKey.set(entry.canonical, entry.canonical);
  canonicalByKey.set(entry.id.toLowerCase(), entry.canonical);
  const nameKey = catalogSlug(entry.name);
  if (nameKey) canonicalByKey.set(nameKey, entry.canonical);
}
// Local gateway / log aliases that appear in ZCode, Kimi Code and Magpie logs.
const EXTRA_ALIASES: Readonly<Record<string, string>> = {
  'hy4': 'hy4-dev',
  'hy4-flash': 'hy4-flash-dev',
  'kimi-k3.1-pro': 'k3.1-pro',
  'kimi-k3.1': 'k3.1-pro',
  'kimi-k2.8': 'kimi-for-coding',
  'nemotron-3-ultra-550b-a55b': 'nemotron-3-ultra-550b-a55b:free',
  'savant-1.4': 'subq-savant-1.4-free',
  'space-bunny': 'space-bunny-free',
  'qwen-3.8-flash': 'qwen3.8-flash',
  'qwen-3.8-max': 'qwen3.8-max',
  'qwen-4-35b-a3b': 'qwen4-35b-a3b',
  'qwen-4-max': 'qwen4-max',
  'deepseek-v4.1-flash': 'deepseek-v4.1-flash',
};
for (const [alias, target] of Object.entries(EXTRA_ALIASES)) {
  if (!canonicalByKey.has(alias)) canonicalByKey.set(alias, target);
}

export function canonicalModel(value: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  const slug = catalogSlug(value);
  return canonicalByKey.get(slug) ?? canonicalByKey.get(value.trim().toLowerCase());
}
export function isCatalogModel(value: string): boolean {
  return canonicalModel(value) !== undefined;
}
export function catalogEntry(value: string): CatalogModel | undefined {
  const canonical = canonicalModel(value);
  return canonical ? entryByCanonical.get(canonical) : undefined;
}

const SERIES_PATTERNS: ReadonlyArray<readonly [RegExp, ModelSeries]> = [
  [/^(?:claude|haiku)(?:[._-]|$)/, 'claude'],
  [/^(?:gpt(?:[._-]|$)|chatgpt|o[1-9](?:[._-]|$)|codex(?:[._-]|$))/, 'openai'],
  [/^(?:gemini|gemma)(?:[._-]|$)/, 'gemini'],
  [/^grok(?:[._-]|$)/, 'grok'],
  [/^deepseek(?:[._-]|$)/, 'deepseek'],
  [/^glm(?:[._-]|$)/, 'glm'],
  [/^(?:k3(?:[._-]|$)|kimi(?:[._-]|$))/, 'kimi'],
  [/^qwen[0-9._-]/, 'qwen'],
  [/^minimax(?:[._-]|$)/, 'minimax'],
  [/^mimo(?:[._-]|$)/, 'mimo'],
  [/^doubao(?:[._-]|$)/, 'doubao'],
  [/^ernie(?:[._-]|$)/, 'ernie'],
  [/^step(?:[._-]|$)/, 'step'],
  [/^hy4(?:[._-]|$)/, 'hy'],
  [/^muse(?:[._-]|$)/, 'muse'],
  [/^longcat(?:[._-]|$)/, 'longcat'],
  [/^ling(?:[._-]|$)/, 'ling'],
  [/^nemotron(?:[._-]|$)/, 'nvidia'],
  [/^savant(?:[._-]|$)/, 'subq'],
];

export function modelSeries(value: string): ModelSeries {
  const resolved = canonicalModel(value) ?? value.trim().toLowerCase();
  const entry = entryByCanonical.get(resolved);
  if (entry) return entry.series;
  for (const [pattern, series] of SERIES_PATTERNS) if (pattern.test(resolved)) return series;
  return 'other';
}

const FAMILY_BY_SERIES: Readonly<Record<ModelSeries, Family>> = {
  claude: 'claude', openai: 'openai', gemini: 'gemini', grok: 'grok',
  deepseek: 'other', glm: 'other', kimi: 'other', qwen: 'other', minimax: 'other',
  mimo: 'other', doubao: 'other', ernie: 'other', step: 'other', hy: 'other',
  muse: 'other', longcat: 'other', ling: 'other', amazon: 'other', nvidia: 'other',
  subq: 'other', other: 'other',
};
export function modelFamily(value: string): Family {
  return FAMILY_BY_SERIES[modelSeries(value)];
}
