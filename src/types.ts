export const SOURCES = ['codex', 'claude-code', 'antigravity', 'gemini-cli', 'grok', 'opencode', 'openclaw', 'dsh', 'cline', 'roo-code', 'kilo-code', 'kimi-cli', 'qwen-code', 'zcode', 'kimi-code'] as const;
export type Source = typeof SOURCES[number];
export const FAMILIES = ['openai', 'grok', 'gemini', 'claude', 'other'] as const;
export type Family = typeof FAMILIES[number];
export interface Buckets { input: number; cacheRead: number; cacheWrite: number; output: number }
export interface UsageRecord extends Buckets {
  source: Source;
  model: string;
  timestamp: number;
  key: string;
}
export interface Md26Report {
  schema: 'md26-v1';
  year: number;
  generatedBy: string;
  asOf: string;
  tz: string;
  sources: Source[];
  modelsCount: number;
  agentsCount: number;
  cacheHitRate: number;
  totals: Buckets & { tokens: number };
  families: Record<Family, number>;
  peakModel: string | null;
  topModels: Array<{ model: string; family: Family; tokens: number }>;
  recentHighlight: { month: number; family: Family; model: string; modelShareOfMonth: number } | null;
  daily: Array<[number, number, number, number, number, number]>;
}
export interface SourceStats {
  files: number;
  records: number;
  tokens: number;
  elapsedMs: number;
  skipped: number;
  malformed: number;
  warnings: Record<string, number>;
}
export interface ScanResult { records: UsageRecord[]; stats: Record<Source, SourceStats> }
export const emptyBuckets = (): Buckets => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
export const tokenSum = (u: Buckets): number => u.input + u.cacheRead + u.cacheWrite + u.output;
export function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  const n = Math.trunc(value);
  if (!Number.isSafeInteger(n)) throw new Error('Token count exceeds the safe integer range');
  return n;
}
export const MAX_DATE_MS = 8_640_000_000_000_000;
export function timestamp(value: unknown): number {
  const n = typeof value === 'number' ? (value < 1e11 ? value * 1000 : value)
    : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(n) && n > 0 && n <= MAX_DATE_MS ? n : NaN;
}
