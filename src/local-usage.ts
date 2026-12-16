import { basename, dirname } from 'node:path';
import { count, timestamp, tokenSum, type Buckets, type Source, type UsageRecord } from './types.js';

function usageRecord(source: Source, model: unknown, time: unknown, key: string, buckets: Buckets): UsageRecord | undefined {
  const instant = timestamp(time);
  if (!Number.isFinite(instant) || tokenSum(buckets) === 0) return undefined;
  return { source, model: typeof model === 'string' ? model : 'unknown', timestamp: instant, key, ...buckets };
}

export function codeBuddyUsage(row: any, session: string): UsageRecord | undefined {
  const provider = row.providerData;
  const usage = row.role === 'assistant' && row.type === 'message' ? row.message?.usage
    : row.type === 'function_call' ? provider?.rawUsage : undefined;
  if (!usage || (row.status && row.status !== 'completed')) return undefined;
  const id = provider?.messageId ?? row.id;
  if (typeof id !== 'string') return undefined;
  const cacheRead = count(usage.cache_read_input_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cacheTokens);
  const cacheWrite = count(usage.cache_creation_input_tokens ?? usage.prompt_cache_write_tokens ?? usage.cachedWriteTokens);
  const reportedInput = count(usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens);
  const output = count(usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens);
  const total = count(usage.total_tokens ?? usage.totalTokens);
  const input = typeof usage.cachedMissTokens === 'number' ? count(usage.cachedMissTokens)
    : total > 0 && total === reportedInput + output ? Math.max(0, reportedInput - cacheRead - cacheWrite) : reportedInput;
  return usageRecord('codebuddy', provider?.model ?? provider?.requestModelId, row.timestamp,
    `${row.sessionId ?? session}:${id}`, { input, output, cacheRead, cacheWrite });
}

export function kiroUsage(row: any, path: string): UsageRecord[] {
  const state = row.session_state;
  const turns = state?.conversation_metadata?.user_turn_metadatas;
  if (!Array.isArray(turns)) return [];
  const model = state.rts_model_state?.model_info?.model_id;
  return turns.flatMap((turn, index) => {
    if (typeof turn.input_token_count !== 'number' || typeof turn.output_token_count !== 'number') return [];
    const record = usageRecord('kiro', model, turn.end_timestamp, `${row.session_id ?? basename(path, '.json')}:${index}`, {
      input: count(turn.input_token_count), output: count(turn.output_token_count), cacheRead: 0, cacheWrite: 0,
    });
    return record ? [record] : [];
  });
}

export function kiroCrewUsage(row: any, key: string): UsageRecord | undefined {
  // Other Crew backends can also write native session logs scanned by Wrapped.
  if (row._type !== 'tokens' || row.harness !== 'kas') return undefined;
  return usageRecord('kiro-crew', row.model, row.ts, key, {
    input: count(row.input), output: count(row.output), cacheRead: count(row.cache_read), cacheWrite: count(row.cache_create),
  });
}

const cursorColumns = ['Date', 'Model', 'Input (w/ Cache Write)', 'Input (w/o Cache Write)', 'Cache Read', 'Output Tokens'];

function csvFields(line: string): string[] {
  return line.match(/(?:"(?:[^"]|"")*"|[^,"]*)(?:,|$)/g)?.slice(0, -1).map(field => {
    const value = field.replace(/,$/, '');
    return value.startsWith('"') ? value.slice(1, -1).replace(/""/g, '"') : value;
  }) ?? [];
}

export function cursorUsage(csv: string): UsageRecord[] {
  const [header, ...rows] = csv.replace(/^\uFEFF/, '').split(/\r?\n/);
  const columns = csvFields(header);
  const indices = cursorColumns.map(name => columns.indexOf(name));
  if (indices.includes(-1)) throw new Error('Unsupported Cursor export columns');
  return rows.flatMap((row, index) => {
    if (!row.trim()) return [];
    const fields = csvFields(row);
    const [date, model, gross, net, cached, completion] = indices.map(i => fields[i]);
    if (![gross, net, cached, completion].every(field => /^\d+$/.test(field ?? ''))) throw new Error('Invalid Cursor token count');
    const input = count(Number(net));
    const record = usageRecord('cursor', model, date, `cursor:${index}`, {
      input, cacheRead: count(Number(cached)), cacheWrite: Math.max(0, count(Number(gross)) - input), output: count(Number(completion)),
    });
    if (!Number.isFinite(timestamp(date))) throw new Error('Invalid Cursor usage timestamp');
    return record ? [record] : [];
  });
}

export const dshSessionFile = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/;

export function latestDshSessions(paths: string[]): string[] {
  const byDirectory = new Map<string, { path: string; rank: number }>();
  for (const path of paths) {
    const directory = dirname(path);
    const generation = Number(dshSessionFile.exec(basename(path))?.[1] ?? 0);
    const rank = generation * 2 + Number(path.endsWith('.zstd'));
    if (rank > (byDirectory.get(directory)?.rank ?? -1)) byDirectory.set(directory, { path, rank });
  }
  return [...byDirectory.values()].map(entry => entry.path);
}

export class DshSession {
  private model: string | undefined;
  private session: string;
  awaitingSeedEnd = false;

  constructor(path: string) { this.session = basename(dirname(path)); }

  observe(event: any): UsageRecord | undefined {
    const data = event.data;
    switch (event.type) {
      case 'session':
        this.session = event.id ?? this.session;
        this.awaitingSeedEnd = event.isSeeded === true;
        return;
      case 'session/end-seed': this.awaitingSeedEnd = false; return;
      case 'request/header': this.model = data?.header?.config?.model ?? this.model; return;
      case 'request/context': this.model = data?.model ?? this.model; return;
      case 'assistant/message':
      case 'assistant/attempt':
      case 'compaction/summary': break;
      default: return;
    }
    if (this.awaitingSeedEnd || !data || typeof event.seq !== 'number') return;
    const usage = data.usage ?? data.stream?.findLast((entry: any) => entry.type === 'chunk' && entry.chunk?.type === 'usage')?.chunk.usage;
    if (!usage) return;
    const input = count(usage.inputTokens);
    const cacheRead = count(usage.cacheReadTokens);
    const cacheWrite = count(usage.cacheWriteTokens);
    const output = Math.max(count(usage.outputTokens), count(usage.totalTokens) - input - cacheRead - cacheWrite);
    return usageRecord('dsh', data.model ?? this.model, event.time, `${this.session}:${event.seq}`, { input, cacheRead, cacheWrite, output });
  }
}
