// Usage normalization and identity rules are adapted from MIT-licensed agent
// adapters. Copyright (c) 2025 ryoppippi. See NOTICE.
import { count, timestamp, tokenSum, type Buckets, type Source, type UsageRecord } from './types.js';

function record(source: Source, model: unknown, time: unknown, key: string, usage: Buckets): UsageRecord | undefined {
  const t = timestamp(time);
  if (!Number.isFinite(t) || !tokenSum(usage)) return;
  return { source, model: typeof model === 'string' ? model : source, timestamp: t, key, ...usage };
}
export function retainHighest(map: Map<string, UsageRecord>, next: UsageRecord | undefined): void {
  if (!next) return;
  const old = map.get(next.key);
  if (!old) { map.set(next.key, next); return; }
  // Streaming chunks may omit already-reported fields. Merge their high-water
  // marks, retaining the first timestamp for the request's day attribution.
  old.input = Math.max(old.input, next.input);
  old.cacheRead = Math.max(old.cacheRead, next.cacheRead);
  old.cacheWrite = Math.max(old.cacheWrite, next.cacheWrite);
  old.output = Math.max(old.output, next.output);
  if (next.model !== next.source) old.model = next.model;
  old.timestamp = Math.min(old.timestamp, next.timestamp);
}

export interface ClaudeSharedIndex {
  parents: Map<string, string>;
  requests?: Map<string, string>;
}

export class ClaudeParser {
  private previousMessage?: string;
  private previousKey?: string;
  private shared: ClaudeSharedIndex;
  constructor(private fallbackSession: string, shared?: ClaudeSharedIndex, private records?: Map<string, UsageRecord>) {
    this.shared = shared ?? { parents: new Map() };
    this.shared.requests ??= new Map();
  }
  private root(key: string): string {
    const parents = this.shared.parents;
    let root = key;
    while (parents.has(root) && parents.get(root) !== root) root = parents.get(root)!;
    while (parents.has(key) && parents.get(key) !== root) {
      const next = parents.get(key)!; parents.set(key, root); key = next;
    }
    parents.set(root, root);
    return root;
  }
  private union(a: string, b: string): string {
    const first = this.root(a); const second = this.root(b);
    const requests = this.shared.requests!;
    const ra = requests.get(first); const rb = requests.get(second);
    // Explicit request IDs are boundaries even when a gateway reuses the
    // message ID or connects the chunks through the same UUID lineage.
    if (ra && rb && ra !== rb) return first;
    const roots = [first, second].sort();
    const [keep, drop] = roots;
    if (keep === drop) return keep;
    this.shared.parents.set(drop, keep);
    if (ra || rb) requests.set(keep, (ra ?? rb)!);
    requests.delete(drop);
    // A bridge may join two chains which already contributed usage. Merge
    // their high-water buckets and remove the obsolete output entry as well.
    const old = this.records?.get(drop);
    if (old && this.records) {
      this.records.delete(drop);
      retainHighest(this.records, { ...old, key: keep });
    }
    return keep;
  }
  observe(d: any): UsageRecord | undefined {
    const message = d.message;
    if (!message || message.role && message.role !== 'assistant' || d.type !== 'assistant') {
      if (d.type === 'user') { this.previousMessage = undefined; this.previousKey = undefined; }
      return;
    }
    const id = message.id ?? d.uuid;
    const session = d.sessionId ?? this.fallbackSession;
    const uuid = typeof d.uuid === 'string' && d.uuid ? d.uuid : undefined;
    const parentUuid = typeof d.parentUuid === 'string' && d.parentUuid ? d.parentUuid : undefined;
    const identity = `${session}|${id}`;
    const node = (u: string) => `${identity}|uuid:${u}`;
    let chainKey = this.root(uuid ? node(uuid) : parentUuid ? node(parentUuid) : `${identity}|ts:${d.timestamp ?? ''}`);
    const request = d.requestId ?? d.request_id;
    if (request) {
      const requestKey = `${id}|request:${request}`;
      this.shared.requests!.set(this.root(requestKey), requestKey);
      // Bind before following the parent, so a different explicit request
      // cannot first absorb this node (and its not-yet-scanned descendants).
      chainKey = this.union(requestKey, chainKey);
    }
    if (uuid && parentUuid) chainKey = this.union(chainKey, node(parentUuid));
    if ((!uuid || !parentUuid) && this.previousMessage === identity && this.previousKey) chainKey = this.union(chainKey, this.previousKey);
    this.previousMessage = identity;
    this.previousKey = chainKey;
    const u = message.usage;
    if (!u || !id) return;
    return record('claude-code', message.model, d.timestamp, chainKey, {
      input: count(u.input_tokens), cacheRead: count(u.cache_read_input_tokens),
      cacheWrite: count(u.cache_creation_input_tokens), output: count(u.output_tokens),
    });
  }
}

// Request IDs correlate attempts; they are never aliases for response IDs.
export const normalizeAntigravityId = (id: string): string => id.trim().replace(/^(?:response|provider|message):/, '');
export function antigravityIds(d: any): string[] {
  const valid = (id: unknown): id is string => typeof id === 'string' && !!id.trim();
  return [...new Set([
    ...[d.response_id, d.message_id, d.id].filter(valid).map(normalizeAntigravityId),
    ...[d.request_id, d.requestId].filter(valid).map(id => `request:${id.trim().replace(/^request:/, '')}`),
  ])];
}
export class AntigravityIndex {
  private responses = new Map<string, string>();
  private requests = new Map<string, Set<string>>();
  private stepRecords = new Map<string, Set<string>>();
  private primaryRecords = new Set<string>();
  private anonSteps = new Map<string, Set<string>>();
  private anonymousSlots = new Map<string, Set<string>>();

  private identities(ids: string[]): { primary: string[]; secondary: string[] } {
    const normalized = ids.map(normalizeAntigravityId);
    return { primary: normalized.filter(id => !id.startsWith('request:')), secondary: normalized.filter(id => id.startsWith('request:')) };
  }
  private match(conversation: string, steps: Array<string | number>, ids: string[], anonymousKey?: string): string | undefined {
    const { primary, secondary } = this.identities(ids);
    for (const id of primary) {
      const key = this.responses.get(`${conversation}|id:${id}`);
      if (key) return key;
    }
    for (const id of secondary) {
      const keys = this.requests.get(`${conversation}|${id}`);
      if (keys) for (const key of keys) {
        // A request-only copy can be upgraded once. Two explicit responses
        // sharing that request remain separate billable attempts.
        if (this.primaryRecords.has(key) ? !primary.length : this.anonymousSlots.has(key)) return key;
      }
    }
    for (const step of steps) {
      const stepKey = `${conversation}|step:${step}`;
      const candidates = primary.length ? this.anonSteps.get(stepKey) : this.stepRecords.get(stepKey);
      if (candidates) for (const key of candidates) {
        // Separate anonymous occurrences have their own consumable slots;
        // identical transcript copies retain the same metadata-derived key.
        if (!this.primaryRecords.has(key) && !this.anonymousSlots.has(key)) continue;
        if (!anonymousKey || primary.length || this.primaryRecords.has(key) || key === anonymousKey) return key;
      }
    }
  }
  private consume(key: string): void {
    for (const step of this.anonymousSlots.get(key) ?? []) {
      const slots = this.anonSteps.get(step)!;
      slots.delete(key);
      if (!slots.size) this.anonSteps.delete(step);
    }
    this.anonymousSlots.delete(key);
  }
  private remember(conversation: string, steps: Array<string | number>, ids: string[], key: string, allowAnonymous = true): void {
    const { primary, secondary } = this.identities(ids);
    if (primary.length) {
      this.consume(key);
      this.primaryRecords.add(key);
      for (const id of primary) this.responses.set(`${conversation}|id:${id}`, key);
    }
    for (const id of secondary) {
      const requestKey = `${conversation}|${id}`;
      const keys = this.requests.get(requestKey) ?? new Set<string>();
      keys.add(key); this.requests.set(requestKey, keys);
    }
    if (allowAnonymous && !this.primaryRecords.has(key) && !this.anonymousSlots.has(key)) this.anonymousSlots.set(key, new Set());
    for (const step of steps) {
      const stepKey = `${conversation}|step:${step}`;
      const keys = this.stepRecords.get(stepKey) ?? new Set<string>();
      keys.add(key); this.stepRecords.set(stepKey, keys);
      if (allowAnonymous && !this.primaryRecords.has(key)) {
        const slots = this.anonSteps.get(stepKey) ?? new Set<string>();
        slots.add(key); this.anonSteps.set(stepKey, slots);
        const linked = this.anonymousSlots.get(key) ?? new Set<string>();
        linked.add(stepKey); this.anonymousSlots.set(key, linked);
      }
    }
  }
  retainTranscript(records: Map<string, UsageRecord>, r: UsageRecord, conversation: string, steps: Array<string | number>, ids: string[]): void {
    const key = this.match(conversation, steps, ids, r.key) ?? r.key;
    retainHighest(records, { ...r, key });
    this.remember(conversation, steps, ids, key);
  }
  add(conversation: string, steps: Array<string | number>, ids: string[], key: string): void {
    this.remember(conversation, steps, ids, key);
  }
  has(conversation: string, steps: Array<string | number>, ids: string[]): boolean {
    const key = this.match(conversation, steps, ids);
    if (!key) return false;
    // Register the matched identity immediately, including skipped database
    // rows, so a consumed anonymous slot cannot also swallow the next retry.
    this.consume(key);
    this.remember(conversation, steps, ids, key, false);
    return true;
  }
}

export function antigravityRecord(d: any, conversation: string): UsageRecord | undefined {
  const u = d.usage ?? d;
  const ids = antigravityIds(d);
  return record('antigravity', d.model ?? u.model, d.created_at ?? d.timestamp ?? u.created_at ?? u.timestamp,
    `${conversation}|${ids.length ? `id:${ids[0]}` : `step:${d.step_index ?? d.idx ?? ''}|ts:${d.created_at ?? d.timestamp}|${d.model}`}`, {
      // These transcript fields are already disjoint; cache is NOT subtracted.
      input: count(u.input_tokens), cacheRead: count(u.cache_read_tokens ?? u.cache_read_input_tokens),
      cacheWrite: count(u.cache_write_tokens ?? u.cache_creation_input_tokens),
      output: count(u.output_tokens),
    });
}

export function grokRecords(d: any, session: string, fallbackModel = 'grok'): UsageRecord[] {
  const p = d.params; const update = p?.update;
  if (update?.sessionUpdate !== 'turn_completed' || !update.usage) return [];
  const u = update.usage; const meta = p._meta ?? {};
  // Envelope time is seconds; agentTimestampMs is milliseconds.
  const time = typeof meta.agentTimestampMs === 'number' && meta.agentTimestampMs > 0 ? meta.agentTimestampMs
    : typeof d.timestamp === 'number' ? d.timestamp * 1000 : d.timestamp;
  const models: Array<[string, any]> = u.modelUsage && Object.keys(u.modelUsage).length
    ? Object.entries(u.modelUsage) : [[fallbackModel, u]];
  return models.flatMap(([model, value]) => {
    const inclusive = count(value.inputTokens);
    const read = Math.min(inclusive, count(value.cachedReadTokens));
    const write = Math.min(inclusive - read, count(value.cacheCreationTokens));
    // eventId is global. promptId is not a billable-event identity: one prompt
    // can contain several genuine turns, each with its own eventId.
    const identity = meta.eventId ? `event:${meta.eventId}`
      : `${p.sessionId ?? session}|${time}|${[inclusive, read, write, count(value.outputTokens), count(value.reasoningTokens)].join(',')}`;
    const result = record('grok', model, time, `${identity}|${model}`, {
      input: inclusive - read - write, cacheRead: read, cacheWrite: write,
      output: count(value.outputTokens), // already includes reasoning
    });
    return result ? [result] : [];
  });
}

function first(u: any, keys: string[]): number { return count(keys.map(k => u[k]).find(v => typeof v === 'number' && Number.isFinite(v))); }
export function geminiRecords(d: any, session: string, fallbackTime?: unknown, direct = true): UsageRecord[] {
  const sid = d.sessionId ?? d.session_id ?? session;
  if (Array.isArray(d.messages)) return d.messages.flatMap((m: any) => geminiRecords(m, sid, d.startTime ?? d.lastUpdated ?? fallbackTime));
  if (d.type && !['gemini', 'assistant', 'result'].includes(d.type)) return [];
  const usage = d.usageMetadata;
  let u = d.tokens;
  if (usage) u = {
    input: usage.promptTokenCount, output: usage.candidatesTokenCount,
    cached: usage.cachedContentTokenCount, thoughts: usage.thoughtsTokenCount,
    tool: usage.toolUsePromptTokenCount, total: usage.totalTokenCount,
  };
  const stats = d.stats ?? d.result?.stats;
  if (!u && stats?.models) {
    return Object.entries(stats.models).flatMap(([model, stats]: [string, any]) =>
      geminiRecords({ model, tokens: stats.tokens ?? stats, timestamp: d.timestamp ?? fallbackTime, id: d.id }, sid, fallbackTime, false)
        .map(r => ({ ...r, key: `${r.key}|${model}` })));
  }
  if (!u && stats) return geminiRecords({ model: d.model, tokens: stats.tokens ?? stats, timestamp: d.timestamp ?? fallbackTime, id: d.id }, sid, fallbackTime, false);
  if (!u || typeof u !== 'object') return [];
  const input = first(u, ['input', 'prompt', 'input_tokens', 'prompt_tokens']);
  const output = first(u, ['output', 'candidates', 'output_tokens', 'candidates_tokens']);
  const read = first(u, ['cached', 'cached_tokens']);
  const thoughts = first(u, ['thoughts', 'reasoning', 'thoughts_tokens', 'reasoning_tokens']);
  const tool = first(u, ['tool', 'tool_tokens']);
  const totalValue = u.total ?? u.total_tokens;
  const inclusive = input + output + thoughts + tool;
  // Session logs have used both inclusive and exclusive input counters. An
  // explicit total disambiguates them; headless stats use inclusive input.
  const overlap = !!usage || !direct || (read > 0 && typeof totalValue === 'number'
    && [inclusive, input + output + tool].includes(count(totalValue)));
  const uncached = Math.max(0, input - (overlap ? Math.min(input, read) : 0)) + tool;
  const base = uncached + read + output;
  const outputIncludingReasoning = output + (typeof totalValue === 'number' ? Math.max(0, count(totalValue) - base) : thoughts);
  const time = d.timestamp ?? d.created_at ?? fallbackTime;
  const result = record('gemini-cli', d.model, time, `${sid}|${d.id ?? `${time}|${d.model}|${uncached},${read},${outputIncludingReasoning}`}`, {
    input: uncached, cacheRead: read, cacheWrite: 0, output: outputIncludingReasoning,
  });
  return result ? [result] : [];
}

export function openCodeRecord(d: any, id?: string, session?: string, time?: unknown): UsageRecord | undefined {
  if (d.role && d.role !== 'assistant') return;
  const t = d.tokens; if (!t) return;
  const input = count(t.input); const read = count(t.cache?.read); const write = count(t.cache?.write);
  const output = count(t.output);
  // OpenCode may explicitly report reasoning separately. Honor a reported total
  // to distinguish additional reasoning from an already-inclusive output.
  const base = input + read + write + output;
  const reasoning = count(t.reasoning);
  const extra = typeof t.total === 'number' && Number.isFinite(t.total) && t.total >= base
    ? Math.min(reasoning, Math.max(0, count(t.total) - base)) : reasoning;
  return record('opencode', d.modelID ?? d.model?.id ?? d.model?.modelID, d.time?.created ?? time,
    `${session ?? d.sessionID ?? 'session'}|${id ?? d.id ?? `${d.time?.created}|${base}|${extra}`}`, {
      input, cacheRead: read, cacheWrite: write, output: output + extra,
    });
}

// Pi and OMP share one session JSONL format: a header line, then entries
// whose `message` carries assistant usage in disjoint buckets. Forked sessions
// copy ancestor entries verbatim, so an entry keeps the same 8-hex id and
// timestamp across files. Ids are short and could collide between unrelated
// entries, so the timestamp is part of the identity; genuine copies still
// match. OMP also records side model calls (titles, memory, review advisors)
// as `model_usage` entries with no message wrapper, counted under a separate
// key namespace so they can never merge with a message id.
export function piRecord(source: 'pi' | 'omp', d: any, fallbackModel?: string): UsageRecord | undefined {
  const sideCall = d.type === 'model_usage';
  if (!sideCall && d.type !== 'message') return;
  const m = sideCall ? d : d.message;
  if (sideCall ? d.role === 'user' : (!m || m.role !== 'assistant')) return;
  const u = sideCall ? d.usage : m.usage;
  if (!isPlainObject(u)) return;
  const input = count(u.input); const read = count(u.cacheRead); const write = count(u.cacheWrite);
  const output = count(u.output);
  const base = input + read + write + output;
  // An explicit total above the four buckets is reasoning that was reported
  // separately; reasoningTokens/reasoning otherwise duplicates output.
  const extra = Math.max(0, count(u.totalTokens) - base);
  const time = d.timestamp ?? m.timestamp;
  const id = sideCall ? d.id : d.id ?? m.responseId;
  const prefix = sideCall ? 'mu:' : 'm:';
  const key = typeof id === 'string' && id ? `${source}|${prefix}${id}|${time}`
    : `${source}|${prefix}|${time}|${m.model ?? d.model ?? fallbackModel ?? source}|${base}|${extra}`;
  return record(source, m.model ?? d.model ?? fallbackModel, time, key,
    { input, cacheRead: read, cacheWrite: write, output: output + extra });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function openClawRecord(d: any, session: string, model?: string): UsageRecord | undefined {
  if (d.type !== 'message' || d.message?.role !== 'assistant' || !d.message.usage) return;
  const m = d.message; const u = m.usage;
  const input = count(u.input); const read = count(u.cacheRead); const write = count(u.cacheWrite); const output = count(u.output);
  const base = input + read + write + output;
  const extra = Math.max(0, count(u.totalTokens) - base);
  const time = m.timestamp ?? d.timestamp;
  return record('openclaw', m.modelId ?? m.model ?? model, time,
    `${session}|${d.id ?? `${time}|${m.model}|${base}`}`, { input, cacheRead: read, cacheWrite: write, output: output + extra });
}
