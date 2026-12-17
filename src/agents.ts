import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { parseMetadata } from './metadata.js';
import { AgentStore, extensionTaskRoots, millis, unique, usageRecord, validCounts, type AgentEnv } from './agent-stores.js';
import { readZcodeDatabase, warning } from './sqlite.js';
import { type Source, type SourceStats, type UsageRecord } from './types.js';
import { scanKilo } from './kilo.js';

export async function scanDsh(home: string, env: AgentEnv, s: SourceStats): Promise<UsageRecord[]> {
  const store = new AgentStore(s);
  const paths = await store.files(unique([join(home, '.dsh', 'sessions'), env.DSH_HOME && join(env.DSH_HOME, 'sessions')]), n => /^session(?:\.v([1-9]\d*))?\.jsonl(?:\.zstd)?$/.test(n));
  s.files = paths.length;
  const generations = new Map<string, string[]>();
  for (const path of paths) { const group = generations.get(dirname(path)) ?? []; group.push(path); generations.set(dirname(path), group); }
  const out = new Map<string, UsageRecord>();
  const generation = (path: string) => BigInt(basename(path).match(/^session\.v([1-9]\d*)/)?.[1] ?? '0');
  for (const candidates of generations.values()) {
    candidates.sort((a, b) => generation(a) === generation(b) ? Number(a.endsWith('.zstd')) - Number(b.endsWith('.zstd')) : generation(a) > generation(b) ? -1 : 1);
    for (const path of candidates) {
      const beforeMalformed = s.malformed;
      const events: any[] = []; const complete = await store.lines(path, d => events.push(d));
      const header = events.shift();
      if (!complete || s.malformed > beforeMalformed || header?.type !== 'session' || typeof header.id !== 'string') { warning(s, 'session-generation-invalid'); continue; }
      const local = new Map<string, UsageRecord>();
      let seeded = header.isSeeded === true && header.seedLength === undefined; let seedLength = typeof header.seedLength === 'number' ? header.seedLength : 0;
      let seedBoundary = -1;
      if (seeded) for (let i = events.length - 1; i >= 0; i--) if (events[i].type === 'session/end-seed') { seedBoundary = i; break; }
      let eventIndex = -1;
      let last: { turn: unknown; step: unknown; key: string } | undefined; let attempt = 0;
      for (const event of events) {
        eventIndex++;
        if (seeded && eventIndex < seedBoundary) continue;
        if (seedLength > 0) { seedLength--; continue; }
        if (event.type === 'session/end-seed') { seeded = false; last = undefined; continue; }
        if (seeded) continue;
        const d = event.data;
        if (event.type === 'llm/retry-started') { if (last?.turn === d?.turn && last?.step === d?.step) last = undefined; continue; }
        if (!['assistant/attempt', 'assistant/message'].includes(event.type) || !d) continue;
        const u = d.usage ?? (Array.isArray(d.stream) ? [...d.stream].reverse().find((chunk: any) => chunk.type === 'usage')?.usage : undefined);
        if (!u) continue;
        if (!validCounts(s, u.inputTokens ?? 0, u.cacheReadTokens ?? 0, u.cacheWriteTokens ?? 0, u.outputTokens ?? 0)) continue;
        const matching = last && last.turn === d.turn && last.step === d.step && d.turn !== undefined && d.step !== undefined;
        const key = matching ? last!.key : `${header.id}|attempt:${attempt++}`;
        const r = usageRecord('dsh', d.message?.source?.model, millis(event.time), key, {
          input: u.inputTokens ?? 0, cacheRead: u.cacheReadTokens ?? 0, cacheWrite: u.cacheWriteTokens ?? 0, output: u.outputTokens ?? 0,
        }, s);
        if (matching) local.delete(key);
        if (r) local.set(key, r);
        last = { turn: d.turn, step: d.step, key };
      }
      if (seeded) warning(s, 'fork-boundary-unresolved');
      for (const r of local.values()) if (!out.has(r.key)) out.set(r.key, r);
      break;
    }
  }
  return [...out.values()];
}

export function legacyUiRecord(source: 'cline' | 'roo-code' | 'kilo-code', item: any, task: string, history: any[], s: SourceStats): UsageRecord | undefined {
  if (item.type !== 'say' || item.say !== 'api_req_started' || !item.usage) return;
  const u = item.usage; const input = u.tokensIn ?? 0; const read = u.cacheReads ?? 0; const write = u.cacheWrites ?? 0; const output = u.tokensOut ?? 0;
  if (!validCounts(s, input, read, write, output)) return;
  const effective = source === 'cline' ? history.filter(h => typeof h.ts === 'number' && h.ts <= item.ts).sort((a, b) => b.ts - a.ts)[0] : undefined;
  const info = item.modelInfo ?? u.modelInfo;
  const model = info?.modelId ?? effective?.model_id;
  const provider = info?.providerId ?? item.providerId ?? u.providerId ?? effective?.model_provider_id;
  let buckets;
  if (source === 'cline') {
    const cached = Math.min(input, read);
    buckets = provider === 'openai' ? { input: input - cached, cacheRead: cached, cacheWrite: 0, output }
      : { input, cacheRead: read, cacheWrite: write, output };
  } else {
    if (input < read + write) { warning(s, 'usage-bucket-anomaly'); return; }
    buckets = { input: input - read - write, cacheRead: read, cacheWrite: write, output };
  }
  return usageRecord(source, model, millis(item.ts), `${source}|${task}|${item.ts}`, buckets, s);
}

export async function scanLegacyUi(source: 'cline' | 'roo-code' | 'kilo-code', roots: string[], s: SourceStats): Promise<UsageRecord[]> {
  const store = new AgentStore(s); const paths = (await store.files(roots, n => n === 'ui_messages.json')).filter(path => roots.some(root => relative(root, path).split(sep).length === 2));
  s.files += paths.length; const out = new Map<string, UsageRecord>();
  for (const path of paths) {
    let history: any[] = [];
    if (source === 'cline') {
      try { history = parseMetadata(await readFile(join(dirname(path), 'task_metadata.json'), 'utf8')).model_usage ?? []; }
      catch { /* Optional model metadata; unknown is an honest fallback. */ }
    }
    const items = await store.json(path, true);
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      const r = legacyUiRecord(source, item, basename(dirname(path)), history, s);
      if (r && !out.has(r.key)) out.set(r.key, r);
    }
  }
  return [...out.values()];
}

export async function scanCline(home: string, env: AgentEnv, s: SourceStats): Promise<UsageRecord[]> {
  const cline = env.CLINE_DIR || join(home, '.cline'); const data = env.CLINE_DATA_DIR || join(cline, 'data');
  const roots = unique([...(await extensionTaskRoots(home, env, 'saoudrizwan.claude-dev', s)), join(cline, 'data', 'tasks'), env.CLINE_DATA_DIR && join(env.CLINE_DATA_DIR, 'tasks')]);
  const out = new Map((await scanLegacyUi('cline', roots, s)).map(r => [r.key, r]));
  const store = new AgentStore(s); const sessions = env.CLINE_SESSION_DATA_DIR || join(data, 'sessions');
  const paths = (await store.files([sessions], n => n.endsWith('.messages.json'))).filter(p => relative(sessions, p).split(sep).length === 2); s.files += paths.length;
  for (const path of paths) {
    const d = await store.json(path); const messages = Array.isArray(d) ? d : d?.messages;
    if (!Array.isArray(messages)) continue;
    for (const [index, message] of messages.entries()) {
      const u = message.metrics; if (message.role !== 'assistant' || !u) continue;
      const input = u.inputTokens ?? 0; const read = u.cacheReadTokens ?? 0; const write = u.cacheWriteTokens ?? 0; const output = u.outputTokens ?? 0;
      if (!validCounts(s, input, read, write, output)) continue;
      if (input < read + write) { warning(s, 'usage-bucket-anomaly'); continue; }
      const key = `cline|message:${message.id ?? `${path}|${index}`}`;
      const r = usageRecord('cline', message.modelInfo?.modelId ?? message.modelInfo?.id, millis(message.ts ?? message.timestamp), key,
        { input: input - read - write, cacheRead: read, cacheWrite: write, output }, s);
      if (r && !out.has(key)) out.set(key, r);
    }
  }
  return [...out.values()];
}

export async function scanKimi(home: string, env: AgentEnv, s: SourceStats): Promise<UsageRecord[]> {
  const store = new AgentStore(s); const root = join(env.KIMI_SHARE_DIR || join(home, '.kimi'), 'sessions');
  const paths = await store.files([root], n => n === 'wire.jsonl'); s.files = paths.length;
  const depth = (p: string) => p.split(`${sep}subagents${sep}`).length;
  // Scan deepest child wire files first so only child files that yield valid
  // usage suppress parent SubagentEvent mirrors; empty/unreadable children fall back.
  paths.sort((a, b) => depth(b) - depth(a) || a.localeCompare(b));
  const populated = new Set<string>(); const out = new Map<string, UsageRecord>();
  for (const path of paths) {
    const sessionRoot = path.split(`${sep}subagents${sep}`)[0];
    let emitted = 0;
    await store.lines(path, (record, line) => {
      const visit = (message: any, owner = ''): void => {
        if (message?.type === 'SubagentEvent') {
          const payload = message.payload; const agent = payload?.agent_id ?? payload?.agentId;
          if (typeof agent !== 'string' || /[/\\]|^\.{1,2}$/.test(agent)) return;
          if ([dirname(path), sessionRoot].some(base => populated.has(join(base, 'subagents', agent, 'wire.jsonl')))) return;
          visit(payload.event, `${owner}/${agent}`); return;
        }
        const p = message?.payload; const u = p?.token_usage;
        if (message?.type !== 'StatusUpdate' || !u) return;
        const key = typeof p.message_id === 'string' && p.message_id ? `kimi-cli|message:${p.message_id}` : `kimi-cli|${path}|${line}|${owner}`;
        const time = typeof record.timestamp === 'number' ? Math.floor(record.timestamp * 1000) : NaN;
        const r = usageRecord('kimi-cli', 'unknown', time, key, { input: u.input_other ?? 0, cacheRead: u.input_cache_read ?? 0, cacheWrite: u.input_cache_creation ?? 0, output: u.output ?? 0 }, s);
        if (r) { emitted++; if (!out.has(key)) out.set(key, r); }
      };
      visit(record.message);
    });
    if (emitted > 0) populated.add(path);
  }
  return [...out.values()];
}

const includesThoughts = new Set(['openai', 'openai-responses', 'qwen-oauth', 'qwen-subscription']);
export function qwenRecord(d: any, key: string, s: SourceStats, ledger = false): UsageRecord | undefined {
  const metadata = d.usageMetadata;
  const u = ledger ? d : d.tokens ?? (metadata && { input: metadata.promptTokenCount, cached: metadata.cachedContentTokenCount, output: metadata.candidatesTokenCount, thoughts: metadata.thoughtsTokenCount, total: metadata.totalTokenCount });
  if (!u) return;
  const input = (ledger ? u.inputTokens : u.input) ?? 0; const cached = (ledger ? u.cachedTokens : u.cached) ?? 0;
  const output = (ledger ? u.outputTokens : u.output) ?? 0; const thoughts = (ledger ? u.thoughtsTokens : u.thoughts) ?? 0;
  const total = ledger ? u.totalTokens : u.total;
  if (!validCounts(s, input, cached, output, thoughts) || total !== undefined && !validCounts(s, total)) return;
  const extra = ledger && includesThoughts.has(d.authType) ? 0 : typeof total === 'number' ? Math.min(thoughts, Math.max(0, total - input - output)) : thoughts;
  const read = Math.min(input, cached);
  return usageRecord('qwen-code', d.model, typeof d.timestamp === 'string' ? Date.parse(d.timestamp) : NaN, key,
    { input: input - read, cacheRead: read, cacheWrite: 0, output: output + extra }, s);
}

export async function scanQwen(home: string, env: AgentEnv, s: SourceStats): Promise<UsageRecord[]> {
  const base = env.QWEN_HOME || join(home, '.qwen'); const runtime = env.QWEN_RUNTIME_DIR || base;
  const store = new AgentStore(s); const out = new Map<string, UsageRecord>(); const executions = new Set<string>(); let earliest = Infinity; let latest = -Infinity;
  const ledger = await store.files([join(runtime, 'usage')], n => /^token-usage-.*\.jsonl$/.test(n)); s.files += ledger.length;
  const ids = new Set<string>();
  for (const path of ledger) await store.lines(path, d => {
    if (typeof d.id !== 'string' || !d.id.trim()) { s.malformed++; return; }
    if (ids.has(d.id)) return;
    const r = qwenRecord(d, `qwen-code|ledger:${d.id}`, s, true);
    if (!r) return;
    earliest = Math.min(earliest, r.timestamp); latest = Math.max(latest, r.timestamp);
    if (typeof d.executionId === 'string') executions.add(d.executionId);
    ids.add(d.id); out.set(r.key, r);
  });
  const legacyRoots = unique([join(base, 'tmp'), join(runtime, 'tmp')]);
  const legacy = (await store.files(legacyRoots, n => /^session-.*\.json$/.test(n))).filter(p => legacyRoots.some(root => { const parts = relative(root, p).split(sep); return parts.length === 3 && parts[1] === 'chats'; })); s.files += legacy.length;
  const seen = new Set<string>();
  for (const path of legacy) {
    const d = await store.json(path); if (!Array.isArray(d?.messages)) continue;
    for (const [index, message] of d.messages.entries()) {
      if (message.type !== 'qwen') continue;
      if (typeof message.executionId === 'string' && executions.has(message.executionId)) continue;
      const key = `qwen-code|chat:${message.id ?? message.uuid ?? `${d.sessionId ?? basename(path)}|${index}`}`;
      const r = qwenRecord(message, key, s);
      if (r && !seen.has(key)) { seen.add(key); out.set(key, r); if (typeof message.executionId === 'string') executions.add(message.executionId); }
    }
  }
  const projects = join(runtime, 'projects');
  const chats = (await store.files([projects], n => n.endsWith('.jsonl'))).filter(p => { const parts = relative(projects, p).split(sep); return parts.length === 3 && parts[1] === 'chats'; }); s.files += chats.length;
  for (const path of chats) await store.lines(path, (d, line) => {
    if (d.type === 'system' || !['assistant', 'qwen'].includes(d.type)) return;
    if (typeof d.executionId === 'string' && executions.has(d.executionId)) return;
    const time = typeof d.timestamp === 'string' ? Date.parse(d.timestamp) : NaN;
    // Without an identity, only the strictly earlier prefix can supplement
    // the main ledger. Unseen IDs can also supplement its later tail, but
    // IDs inside its time coverage are still excluded.
    if (earliest !== Infinity && !(time < earliest || typeof d.executionId === 'string' && time > latest)) return;
    const key = `qwen-code|chat:${d.id ?? d.uuid ?? `${path}|${line}`}`;
    if (seen.has(key)) return;
    const r = qwenRecord(d, key, s); if (r) { seen.add(key); out.set(key, r); if (typeof d.executionId === 'string') executions.add(d.executionId); }
  });
  return [...out.values()];
}

interface KimiCodeUsage { inputOther: number; output: number; inputCacheRead: number; inputCacheCreation: number; }
function kimiCodeBuckets(u: any, s: SourceStats): KimiCodeUsage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const inputOther = u.inputOther ?? 0; const output = u.output ?? 0;
  const inputCacheRead = u.inputCacheRead ?? 0; const inputCacheCreation = u.inputCacheCreation ?? 0;
  if (!validCounts(s, inputOther, output, inputCacheRead, inputCacheCreation)) return undefined;
  return { inputOther, output, inputCacheRead, inputCacheCreation };
}

export async function scanZcode(home: string, env: AgentEnv, s: SourceStats): Promise<UsageRecord[]> {
  const dbPath = env.ZCODE_DB || join(env.ZCODE_HOME || join(home, '.zcode'), 'cli', 'db', 'db.sqlite');
  try { if (!(await stat(dbPath)).isFile()) return []; }
  catch (error: any) {
    if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) { warning(s, 'directory-unreadable'); s.skipped++; }
    return [];
  }
  s.files = 1;
  return readZcodeDatabase(dbPath, s);
}

// Kimi Code (the newer agent runtime under ~/.kimi-code) logs two usage
// views per model call: step.end events (no stable model on older files) and
// usage.record ledger entries (model + scope, no ID). They describe the same
// turn-scope call with identical disjoint buckets, so match them by
// agent+buckets+nearest time and count once; unmatched step.end entries and
// prediction/session-scope ledger entries are still billable and are kept.
export async function scanKimiCode(home: string, env: AgentEnv, s: SourceStats): Promise<UsageRecord[]> {
  const store = new AgentStore(s);
  const root = join(env.KIMI_CODE_HOME || env.KIMI_CODE_SHARE_DIR || join(home, '.kimi-code'), 'sessions');
  const paths = await store.files([root], n => n === 'wire.jsonl'); s.files = paths.length;
  const out = new Map<string, UsageRecord>();
  for (const path of paths) {
    const steps: Array<{ line: number; agent: string; time: number; messageId?: string; uuid?: string; model?: string; usage: KimiCodeUsage }> = [];
    const usages: Array<{ line: number; agent: string; time: number; model?: string; scope: string; usage: KimiCodeUsage }> = [];
    await store.lines(path, (d, line) => {
      if (d?.type === 'context.append_loop_event' && d.event?.type === 'step.end') {
        const usage = kimiCodeBuckets(d.event.usage, s); if (!usage) return;
        steps.push({
          line, agent: typeof d.agentId === 'string' ? d.agentId : '', time: millis(d.time),
          messageId: typeof d.event.messageId === 'string' && d.event.messageId ? d.event.messageId : undefined,
          uuid: typeof d.event.uuid === 'string' && d.event.uuid ? d.event.uuid : undefined,
          model: typeof d.event.model === 'string' && d.event.model ? d.event.model : undefined,
          usage,
        });
      } else if (d?.type === 'usage.record') {
        const usage = kimiCodeBuckets(d.usage, s); if (!usage) return;
        usages.push({
          line, agent: typeof d.agentId === 'string' ? d.agentId : '', time: millis(d.time),
          model: typeof d.model === 'string' && d.model ? d.model : undefined,
          scope: typeof d.usageScope === 'string' ? d.usageScope : '', usage,
        });
      }
    });
    const tuple = (agent: string, u: KimiCodeUsage) => `${agent}|${u.inputOther}|${u.output}|${u.inputCacheRead}|${u.inputCacheCreation}`;
    const pool = new Map<string, number[]>();
    usages.forEach((u, index) => {
      if (u.scope && u.scope !== 'turn') return;
      const key = tuple(u.agent, u.usage);
      const list = pool.get(key) ?? []; list.push(index); pool.set(key, list);
    });
    const matched = new Set<number>();
    const emit = (key: string, model: unknown, time: number, u: KimiCodeUsage) => {
      if (out.has(key)) return;
      const r = usageRecord('kimi-code', model ?? 'unknown', time, key, {
        input: u.inputOther, cacheRead: u.inputCacheRead, cacheWrite: u.inputCacheCreation, output: u.output,
      }, s);
      if (r) out.set(key, r);
    };
    for (const step of steps) {
      let matchedIndex = -1; let delta = Infinity;
      for (const index of pool.get(tuple(step.agent, step.usage)) ?? []) {
        if (matched.has(index)) continue;
        const gap = Math.abs(usages[index]!.time - step.time);
        if (Number.isFinite(gap) ? gap < delta : delta === Infinity) { matchedIndex = index; delta = Number.isFinite(gap) ? gap : Infinity; }
      }
      const twin = matchedIndex >= 0 ? usages[matchedIndex] : undefined;
      if (twin) matched.add(matchedIndex);
      const key = step.messageId ? `kimi-code|message:${step.messageId}` : step.uuid ? `kimi-code|message:${step.uuid}` : `kimi-code|${path}|step:${step.line}`;
      const stepTime = Number.isSafeInteger(step.time) && step.time > 0 ? step.time : NaN;
      emit(key, step.model ?? twin?.model, Number.isFinite(stepTime) ? stepTime : twin?.time ?? NaN, step.usage);
    }
    usages.forEach((u, index) => {
      if (matched.has(index)) return;
      emit(`kimi-code|${path}|usage:${u.line}`, u.model, u.time, u.usage);
    });
  }
  return [...out.values()];
}

export async function scanAdditionalSource(source: Source, home: string, env: AgentEnv, s: SourceStats): Promise<UsageRecord[]> {
  if (source === 'dsh') return scanDsh(home, env, s);
  if (source === 'cline') return scanCline(home, env, s);
  if (source === 'kimi-cli') return scanKimi(home, env, s);
  if (source === 'zcode') return scanZcode(home, env, s);
  if (source === 'kimi-code') return scanKimiCode(home, env, s);
  if (source === 'qwen-code') return scanQwen(home, env, s);
  if (source === 'roo-code') return scanLegacyUi(source, unique([...(await extensionTaskRoots(home, env, 'rooveterinaryinc.roo-cline', s)), join(env.HOME || env.USERPROFILE || home, '.vscode-mock', 'global-storage', 'tasks')]), s);
  if (source === 'kilo-code') {
    const legacy = await scanLegacyUi(source, [...(await extensionTaskRoots(home, env, 'kilocode.kilo-code', s)), join(home, '.kilocode', 'cli', 'global', 'tasks')], s);
    return [...legacy, ...(await scanKilo(home, env, s))];
  }
  return [];
}
