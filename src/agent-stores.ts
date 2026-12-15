import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readLines, walk } from './io.js';
import { parseMetadata, parseUiMessages } from './metadata.js';
import { warning } from './sqlite.js';
import { MAX_DATE_MS, tokenSum, type Buckets, type Source, type SourceStats, type UsageRecord } from './types.js';

export type AgentEnv = Record<string, string | undefined>;
export const unique = (paths: Array<string | undefined>): string[] => [...new Set(paths.filter((p): p is string => !!p))];
export const modelId = (value: unknown): string => typeof value === 'string' && !!value.trim() ? value : 'unknown';
export function millis(time: unknown): number {
  return typeof time === 'number' ? time : typeof time === 'string' ? Date.parse(time) : NaN;
}
export function usageRecord(source: Source, model: unknown, time: number, key: string, usage: Buckets, stats: SourceStats): UsageRecord | undefined {
  if (Object.values(usage).some(n => !Number.isSafeInteger(n) || n < 0) || !Number.isSafeInteger(tokenSum(usage))) {
    warning(stats, 'usage-bucket-anomaly'); return;
  }
  if (!tokenSum(usage)) return;
  if (!Number.isSafeInteger(time) || time <= 0 || time > MAX_DATE_MS) { warning(stats, 'usage-timestamp-missing'); return; }
  return { source, model: modelId(model), timestamp: time, key, ...usage };
}
export function validCounts(stats: SourceStats, ...counts: number[]): boolean {
  if (counts.some(n => !Number.isSafeInteger(n) || n < 0)) {
    warning(stats, 'usage-bucket-anomaly'); return false;
  }
  return true;
}
export class AgentStore {
  constructor(readonly stats: SourceStats) {}
  async files(roots: string[], accept: (name: string) => boolean): Promise<string[]> {
    const paths = new Set<string>();
    for (const root of unique(roots)) {
      try { for (const path of await walk(root, accept)) paths.add(path); }
      catch { warning(this.stats, 'directory-unreadable'); }
    }
    return [...paths].sort();
  }
  async json(path: string, ui = false): Promise<any> {
    let text: string;
    try { text = await readFile(path, 'utf8'); }
    catch { this.stats.skipped++; warning(this.stats, 'file-unreadable'); return; }
    try { return ui ? parseUiMessages(text) : parseMetadata(text); }
    catch { this.stats.malformed++; return; }
  }
  async lines(path: string, visit: (data: any, line: number) => void): Promise<boolean> {
    let index = 0;
    try {
      await readLines(path, text => {
        index++; let data;
        try { data = parseMetadata(text); } catch { this.stats.malformed++; return; }
        visit(data, index);
      });
      return true;
    } catch { this.stats.skipped++; warning(this.stats, 'file-unreadable'); return false; }
  }
}

export async function extensionTaskRoots(home: string, env: AgentEnv, extension: string, stats: SourceStats, platform = process.platform): Promise<string[]> {
  const apps = ['Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium'];
  const base = platform === 'darwin' ? join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || join(home, 'AppData', 'Roaming') : env.XDG_CONFIG_HOME || join(home, '.config');
  const directories = unique([env.VSCODE_APPDATA, ...apps.map(app => join(base, app))]);
  const out: string[] = [];
  for (const dir of directories) {
    const user = join(dir, 'User'); out.push(join(user, 'globalStorage', extension, 'tasks'));
    try {
      for (const profile of await readdir(join(user, 'profiles'), { withFileTypes: true })) {
        if (profile.isDirectory()) out.push(join(user, 'profiles', profile.name, 'globalStorage', extension, 'tasks'));
      }
    } catch (error: any) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) warning(stats, 'directory-unreadable');
    }
  }
  return unique(out);
}
