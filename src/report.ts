import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { FAMILIES, SOURCES, emptyBuckets, tokenSum, type Family, type Md26Report, type UsageRecord } from './types.js';
import { canonicalModel, isCatalogModel, modelFamily, modelSeries } from './model-catalog.js';
export const VERSION = '0.2.0';
export const GENERATED_BY = `modeldial-wrapped@${VERSION}`;
const modelPattern = /^[a-zA-Z0-9._:+-]{1,64}$/;
function isPrivateHostSegment(segment: string): boolean {
  const host = segment.toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
  return host === 'localhost' || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)
    || /^(?:[a-z0-9_-]+\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(host);
}
function isIpv6Address(candidate: string): boolean {
  const withoutZone = candidate.replace(/%[^:\]]+$/, '');
  return isIP(withoutZone) === 6;
}
function privateModel(name: string): boolean {
  for (const match of name.matchAll(/\[([^\]]+)\]/g)) {
    const inner = match[1];
    if (isIpv6Address(inner) || isIP(inner) === 4 || isPrivateHostSegment(inner)) return true;
  }
  if (isIpv6Address(name)) return true;
  // Check every colon-delimited segment and contiguous colon-slice so prefixed
  // route aliases (e.g. route:employee.corp.internal:443:fast, route:10.0.0.5:8080,
  // route:fd00::1234:fast) are redacted without breaking legitimate model tags.
  const parts = name.split(':');
  for (let start = 0; start < parts.length; start++) {
    if (isPrivateHostSegment(parts[start])) return true;
    for (let end = Math.min(parts.length, start + 9); end > start + 1; end--) {
      if (isIpv6Address(parts.slice(start, end).join(':'))) return true;
    }
  }
  return false;
}

const providerPrefix = /^(?:openrouter\/)?(?:openai|anthropic|google|gemini|vertex_ai|xai|x-ai|github-copilot|deepseek|moonshot|moonshotai|kimi|qwen|dashscope|alibaba|zhipu|z-ai|zai|minimax|mistralai|meta-llama|meta|amazon|baidu|nvidia|stealth|devin|qoder|trae-cn)\//;
const recognizedModelSuffix = /^(?:gpt[._-]|o[1-9][._-]|grok[._-]|gemini[._-]|gemma[._-]|claude[._-]|haiku[._-]|deepseek[._-]|kimi[._-]|qwen[0-9._-]|glm[._-]|minimax[._-]|mimo[._-]|doubao[._-]|ernie[._-]|step[._-]|hy4(?:[._-]|$)|muse[._-]|longcat[._-]|ling[._-]|swe[._-]|ergo[._-]|nemotron[._-]|savant[._-]|kuka[._-]|crouton[._-]|tinsel[._-]|space-bunny|subq[._-]|egg-alpha|union-alpha|dot(?:[._-]|$))/;
const driveSegment = /(?:^|[\\/])[a-z]:/i;
const pathLikePrefix = /^(?:\.{1,2}|~|users?|home|private|tmp|temp|var|etc|root|mnt|media|volumes?|opt|usr|desktop|documents?|downloads?|appdata|library)$/;

function modelToken(value: string): string {
  const direct = canonicalModel(value);
  if (direct) return direct;
  const trimmed = value.trim().toLowerCase();
  if (!/\s/.test(trimmed)) return trimmed;
  // Whitespace-compacted lookups apply only to known catalog aliases/display
  // names; unlisted free-form strings keep their whitespace so modelPattern
  // still rejects them as unknown.
  const compact = trimmed.replace(/\s+/g, '-').replace(/^-+|-+$/g, '');
  return canonicalModel(compact) ?? value;
}
function isRecognizedModelToken(token: string): boolean {
  return isCatalogModel(token) || modelSeries(token) !== 'other' || recognizedModelSuffix.test(token);
}
function stripRoute(name: string): string {
  // Multi-segment gateway routes (e.g. magpie/marvis/Hy4, trae-cn/Kuka-T-max):
  // strip leading segments only when every segment is a safe route label and
  // the final segment resolves to a known catalog model or model family.
  const parts = name.split('/');
  if (parts.length > 1 && parts[0]) {
    const suffix = parts[parts.length - 1];
    const safeRoute = parts.slice(0, -1).every(segment => segment
      && !driveSegment.test(segment) && !privateModel(segment) && !pathLikePrefix.test(segment)
      && /^[a-z0-9._:+-]{1,64}$/.test(segment));
    if (safeRoute) {
      const token = modelToken(suffix);
      if (isRecognizedModelToken(token)) return token;
    }
  }
  return name;
}

function modelName(raw: string): string {
  let name = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  // Reject any Windows drive-letter segment before or after stripping prefixes
  // (e.g. c:/gpt-test, openai/c:/qwen3-payroll, deepseek/z:/deepseek-private).
  if (driveSegment.test(name)) return name;
  // Recognized providers and route prefixes only; arbitrary local paths are
  // replaced, never echoed in errors.
  const strippedProvider = name.replace(providerPrefix, '');
  if (strippedProvider !== name) {
    name = strippedProvider;
    if (driveSegment.test(name)) return name;
  }
  return stripRoute(name);
}
export function normalizeModel(raw: string): string {
  const name = modelName(raw);
  if (/[@\\/~]/.test(name) || driveSegment.test(name)) return 'unknown';
  if (privateModel(name)) return `private-model-${createHash('sha256').update(name).digest('hex').slice(0, 12)}`;
  const token = modelToken(name);
  if (/[@\\/~\s]/.test(token)) return 'unknown';
  if (privateModel(token)) return `private-model-${createHash('sha256').update(token).digest('hex').slice(0, 12)}`;
  return modelPattern.test(token) ? token : 'unknown';
}
export function familyOf(model: string): Family {
  return modelFamily(model);
}
export function validateTimezone(tz: string): string {
  if (typeof tz !== 'string' || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)*$/.test(tz) || /[\\~@\s]/.test(tz)) throw new Error('Invalid IANA time zone');
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { throw new Error('Invalid IANA time zone'); }
  return tz;
}
export function dayFormatter(tz: string): (time: number) => string {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: validateTimezone(tz), year: 'numeric', month: '2-digit', day: '2-digit' });
  // UTC-hour caching is safe except transitions: cache exact instants only by
  // their UTC minute, so even half-hour and quarter-hour zones remain correct.
  const cache = new Map<number, string>();
  return time => {
    const minute = Math.floor(time / 60000);
    // Older IANA history can contain second-based offsets. Modern reporting
    // benefits from minute caching without changing those historical dates.
    const cacheable = time >= Date.UTC(1973, 0, 1);
    const previous = cacheable ? cache.get(minute) : undefined; if (previous) return previous;
    const parts = formatter.formatToParts(new Date(time));
    const part = (key: string) => parts.find(p => p.type === key)!.value;
    const day = `${part('year')}-${part('month')}-${part('day')}`;
    if (cacheable) cache.set(minute, day); return day;
  };
}
const round4 = (n: number) => Math.round(n * 10000) / 10000;
export function buildReport(records: UsageRecord[], options: { year: number; tz: string; now?: Date }): Md26Report {
  const { year, tz } = options;
  if (!Number.isInteger(year) || year < 1970 || year > 9999) throw new Error('Year must be between 1970 and 9999');
  const dayAt = dayFormatter(tz);
  const asOf = [dayAt((options.now ?? new Date()).getTime()), `${year}-12-31`].sort()[0];
  const totals = { tokens: 0, ...emptyBuckets() };
  const families = Object.fromEntries(FAMILIES.map(f => [f, 0])) as Record<Family, number>;
  const daily = new Map<number, Md26Report['daily'][number]>();
  const dailyModels = new Map<number, Map<string, number>>();
  const models = new Map<string, number>();
  const sources = new Set<UsageRecord['source']>();
  const months = new Map<number, { tokens: number; days: Set<number>; models: Map<string, number> }>();
  const yearStart = Date.UTC(year, 0, 1);
  const aliases = new Map<string, string>();
  for (const r of records) {
    if (!tokenSum(r) || !Number.isFinite(r.timestamp)) continue;
    const day = dayAt(r.timestamp);
    if (day.startsWith(`${year}-`) && day <= asOf && !aliases.has(r.model)) aliases.set(r.model, normalizeModel(r.model));
  }
  const privateAliases = [...aliases].filter(([raw, safe]) => safe !== 'unknown' && privateModel(modelName(raw)))
    .sort(([a], [b]) => modelName(a).localeCompare(modelName(b), 'en') || a.localeCompare(b, 'en'));
  const occupied = new Set([...aliases].filter(([raw, safe]) => safe === 'unknown' || !privateModel(modelName(raw))).map(([, safe]) => safe));
  const assigned = new Map<string, string>();
  for (const [raw, base] of privateAliases) {
    const identity = modelName(raw);
    let safe = assigned.get(identity);
    if (!safe) {
      safe = base;
      for (let suffix = 2; occupied.has(safe); suffix++) safe = `${base}-${suffix}`;
      occupied.add(safe); assigned.set(identity, safe);
    }
    aliases.set(raw, safe);
  }
  for (const record of records) {
    if (!SOURCES.includes(record.source)) throw new Error('Unknown source');
    for (const key of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) {
      if (!Number.isSafeInteger(record[key]) || record[key] < 0) throw new Error('Invalid token count');
    }
    const tokens = tokenSum(record); if (!tokens || !Number.isFinite(record.timestamp)) continue;
    const day = dayAt(record.timestamp);
    if (!day.startsWith(`${year}-`) || day > asOf) continue;
    const doy = Math.round((Date.parse(`${day}T00:00:00Z`) - yearStart) / 86400000);
    const model = aliases.get(record.model)!; const family = familyOf(model);
    totals.tokens += tokens; families[family] += tokens;
    for (const key of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) totals[key] += record[key];
    sources.add(record.source); models.set(model, (models.get(model) ?? 0) + tokens);
    const row = daily.get(doy) ?? [doy, 0, 0, 0, 0, 0];
    row[FAMILIES.indexOf(family) + 1] += tokens; daily.set(doy, row);
    const dm = dailyModels.get(doy) ?? new Map<string, number>();
    dm.set(model, (dm.get(model) ?? 0) + tokens); dailyModels.set(doy, dm);
    const month = Number(day.slice(5, 7));
    const m = months.get(month) ?? { tokens: 0, days: new Set<number>(), models: new Map<string, number>() };
    m.tokens += tokens; m.days.add(doy); m.models.set(model, (m.models.get(model) ?? 0) + tokens); months.set(month, m);
  }
  const ranked = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'));
  const rows = [...daily.values()].sort((a, b) => a[0] - b[0]);
  const peak = rows.reduce<Md26Report['daily'][number] | null>((best, row) => !best || row.slice(1).reduce((a, b) => a + b, 0) > best.slice(1).reduce((a, b) => a + b, 0) ? row : best, null);
  const activeMonths = [...months.keys()].sort((a, b) => b - a);
  const highlightMonth = activeMonths.find((month, index) => months.get(month)!.tokens >= totals.tokens * 0.1 || index === 0 && months.get(month)!.days.size >= 5);
  const highlight = highlightMonth ? months.get(highlightMonth)! : null;
  const highlighted = highlight ? ranked(highlight.models)[0] : null;
  const report: Md26Report = {
    schema: 'md26-v1', year, generatedBy: GENERATED_BY, asOf, tz,
    sources: [...sources].sort(), modelsCount: models.size, agentsCount: sources.size,
    cacheHitRate: round4(totals.cacheRead / Math.max(1, totals.input + totals.cacheRead + totals.cacheWrite)),
    totals, families,
    peakModel: peak ? ranked(dailyModels.get(peak[0])!)[0][0] : null,
    topModels: ranked(models).slice(0, 10).map(([model, tokens]) => ({ model, family: familyOf(model), tokens })),
    recentHighlight: highlighted && highlight ? { month: highlightMonth!, family: familyOf(highlighted[0]), model: highlighted[0], modelShareOfMonth: highlighted[1] / highlight.tokens } : null,
    daily: rows,
  };
  assertReport(report);
  return report;
}

export function assertReport(value: unknown): asserts value is Md26Report {
  const bad = (): never => { throw new Error('Report failed strict md26-v1 validation'); };
  function keys(obj: any, expected: string[]): void {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) bad();
    const actual = Object.keys(obj).sort();
    if (actual.length !== expected.length || actual.some((key, i) => key !== [...expected].sort()[i])) bad();
  }
  function integer(n: unknown): void { if (!Number.isSafeInteger(n) || (n as number) < 0) bad(); }
  function label(s: unknown): void { if (typeof s !== 'string' || !modelPattern.test(s) || /[/\\~@]/.test(s) || /^[a-z]:/i.test(s) || privateModel(s)) bad(); }
  function ratio(n: unknown): void { if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1) bad(); }
  const r = value as Md26Report;
  keys(r, ['schema', 'year', 'generatedBy', 'asOf', 'tz', 'sources', 'modelsCount', 'agentsCount', 'cacheHitRate', 'totals', 'families', 'peakModel', 'topModels', 'recentHighlight', 'daily']);
  if (r.schema !== 'md26-v1' || r.generatedBy !== GENERATED_BY || !Number.isInteger(r.year) || r.year < 1970 || r.year > 9999) bad();
  validateTimezone(r.tz);
  if (typeof r.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.asOf) || !Number.isFinite(Date.parse(`${r.asOf}T00:00:00Z`)) || new Date(`${r.asOf}T00:00:00Z`).toISOString().slice(0, 10) !== r.asOf || r.asOf > `${r.year}-12-31`) bad();
  if (!Array.isArray(r.sources) || r.sources.some((s, i) => !SOURCES.includes(s) || i > 0 && s <= r.sources[i - 1])) bad();
  integer(r.modelsCount); integer(r.agentsCount);
  if (r.agentsCount !== r.sources.length) bad();
  keys(r.totals, ['tokens', 'input', 'cacheRead', 'cacheWrite', 'output']);
  Object.values(r.totals).forEach(integer);
  if (tokenSum(r.totals) !== r.totals.tokens) bad();
  ratio(r.cacheHitRate);
  if (r.cacheHitRate !== round4(r.totals.cacheRead / Math.max(1, r.totals.input + r.totals.cacheRead + r.totals.cacheWrite))) bad();
  keys(r.families, [...FAMILIES]); Object.values(r.families).forEach(integer);
  if (!Array.isArray(r.daily)) bad();
  const days = (Date.UTC(r.year + 1, 0, 1) - Date.UTC(r.year, 0, 1)) / 86400000;
  const sums = [0, 0, 0, 0, 0]; let previous = -1;
  for (const row of r.daily) {
    if (!Array.isArray(row) || row.length !== 6) bad();
    row.forEach(integer);
    if (row[0] <= previous || row[0] >= days || row.slice(1).reduce((a, b) => a + b, 0) === 0) bad();
    const date = new Date(Date.UTC(r.year, 0, 1 + row[0])).toISOString().slice(0, 10);
    if (date > r.asOf) bad();
    previous = row[0]; for (let k = 0; k < 5; k++) sums[k] += row[k + 1];
  }
  if (sums.some((n, k) => n !== r.families[FAMILIES[k]]) || sums.reduce((a, b) => a + b, 0) !== r.totals.tokens) bad();
  if (!Array.isArray(r.topModels) || r.topModels.length !== Math.min(10, r.modelsCount)) bad();
  const seen = new Set<string>(); let prior = Infinity; let topSum = 0;
  for (const model of r.topModels) {
    keys(model, ['model', 'family', 'tokens']); label(model.model); integer(model.tokens);
    if (!model.tokens || !FAMILIES.includes(model.family) || familyOf(model.model) !== model.family || model.tokens > prior || seen.has(model.model) || model.tokens > r.families[model.family]) bad();
    seen.add(model.model); prior = model.tokens; topSum += model.tokens;
  }
  if (topSum > r.totals.tokens || r.modelsCount <= 10 && topSum !== r.totals.tokens || r.modelsCount > r.totals.tokens) bad();
  if (r.peakModel !== null) label(r.peakModel);
  if (!!r.totals.tokens !== !!r.sources.length || !!r.totals.tokens !== !!r.modelsCount || !!r.totals.tokens !== !!r.daily.length || !!r.totals.tokens !== (r.peakModel !== null)) bad();
  if (r.recentHighlight !== null) {
    const h = r.recentHighlight;
    keys(h, ['month', 'family', 'model', 'modelShareOfMonth']); label(h.model); ratio(h.modelShareOfMonth);
    if (!Number.isInteger(h.month) || h.month < 1 || h.month > 12 || familyOf(h.model) !== h.family || !h.modelShareOfMonth) bad();
  }
}
