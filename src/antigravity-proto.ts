// Metadata-only protobuf reader adapted from the MIT Antigravity adapter.
// Copyright (c) 2025 ryoppippi. See NOTICE. Never decode step_payload/body text.
type Field = { n: number; value: number | bigint | Uint8Array | null };
export interface AgUsage {
  modelId?: number;
  input: number;
  read: number;
  write: number;
  output: number;
  reasoning: number;
  visible: number;
  ids: string[];
}
export interface AgMetadata { model?: string; modelId?: number; timestamp?: number; steps: number[]; usages: AgUsage[] }
function fields(data: Uint8Array): Field[] {
  let offset = 0;
  function varint(): number | bigint {
    let n = 0n;
    for (let shift = 0n; shift <= 63n; shift += 7n) {
      if (offset >= data.length) throw new Error('Truncated protobuf metadata');
      const byte = data[offset++];
      if (shift === 63n && (byte & 127) > 1) throw new Error('Invalid protobuf metadata');
      n |= BigInt(byte & 127) << shift;
      if (!(byte & 128)) {
        return n > BigInt(Number.MAX_SAFE_INTEGER) ? n : Number(n);
      }
    }
    throw new Error('Invalid protobuf metadata');
  }
  const out: Field[] = [];
  while (offset < data.length) {
    const tag = varint();
    if (typeof tag !== 'number') throw new Error('Invalid protobuf tag');
    const n = Math.floor(tag / 8); const wire = tag % 8;
    if (!n) throw new Error('Invalid protobuf metadata');
    if (wire === 0) out.push({ n, value: varint() });
    else if (wire === 2) {
      const length = varint();
      if (typeof length !== 'number' || length > data.length - offset) throw new Error('Truncated protobuf metadata');
      out.push({ n, value: data.subarray(offset, offset + length) }); offset += length;
    } else if (wire === 1 || wire === 5) {
      offset += wire === 1 ? 8 : 4;
      if (offset > data.length) throw new Error('Truncated protobuf metadata');
      out.push({ n, value: null });
    } else throw new Error('Unsupported protobuf metadata');
  }
  return out;
}
function num(f: Field[], n: number): number | undefined {
  const value = [...f].reverse().find(x => x.n === n && (typeof x.value === 'number' || typeof x.value === 'bigint'))?.value;
  if (typeof value === 'bigint') throw new Error('Unrepresentable numeric metadata');
  return value as number | undefined;
}
const bytes = (f: Field[], n: number): Uint8Array | undefined => f.find(x => x.n === n && x.value instanceof Uint8Array)?.value as Uint8Array | undefined;
function text(f: Field[], n: number): string | undefined {
  const b = [...f].reverse().find(x => x.n === n && x.value instanceof Uint8Array)?.value;
  if (!(b instanceof Uint8Array) || b.length > 256) return;
  // Only schema-declared model and request-identity fields reach this decoder.
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b).trim() || undefined; } catch { return; }
}
function protoTime(data?: Uint8Array): number | undefined {
  if (!data) return;
  const f = fields(data); const seconds = num(f, 1);
  if (!seconds || seconds < 0) return;
  const ms = seconds * 1000 + Math.floor(Math.min(num(f, 2) ?? 0, 999999999) / 1e6);
  return Number.isSafeInteger(ms) ? ms : undefined;
}
function usage(data: Uint8Array): AgUsage {
  const f = fields(data);
  return { modelId: num(f, 1), input: num(f, 2) ?? 0, output: num(f, 3) ?? 0,
    write: num(f, 4) ?? 0, read: num(f, 5) ?? 0, reasoning: num(f, 9) ?? 0, visible: num(f, 10) ?? 0,
    ids: [[11, 'response'], [12, 'provider'], [7, 'message']].flatMap(([n, kind]) => { const id = text(f, Number(n)); return id ? [`${kind}:${id}`] : []; }),
  };
}
function usages(f: Field[], primaryField: number, retryField: number): AgUsage[] {
  const main = bytes(f, primaryField); const primary = main ? usage(main) : undefined;
  const retries = f.filter(x => x.n === retryField && x.value instanceof Uint8Array).flatMap(x => {
    const u = bytes(fields(x.value as Uint8Array), 2); return u ? [usage(u)] : [];
  });
  if (primary) {
    const numbers = (u: AgUsage) => [u.modelId, u.input, u.output, u.write, u.read, u.reasoning, u.visible].join(',');
    const mirror = retries.findIndex(r => numbers(r) === numbers(primary) && r.ids.every(id => primary.ids.includes(id)));
    if (mirror >= 0) retries.splice(mirror, 1);
  }
  return [...(primary ? [primary] : []), ...retries];
}
export function parseGeneration(data: Uint8Array): AgMetadata {
  const root = fields(data); const chat = bytes(root, 1);
  if (!chat) throw new Error('Unsupported generation metadata');
  const f = fields(chat); const generation = bytes(f, 9);
  const steps: number[] = [];
  for (const field of root.filter(x => x.n === 2)) {
    if (typeof field.value === 'number') steps.push(field.value);
    else if (field.value instanceof Uint8Array) {
      // Packed int64 step indices use the same varint representation.
      let n = 0; let scale = 1;
      for (const byte of field.value) {
        n += (byte & 127) * scale;
        if (byte & 128) { scale *= 128; if (!Number.isSafeInteger(scale)) break; }
        else { if (Number.isSafeInteger(n)) steps.push(n); n = 0; scale = 1; }
      }
    }
  }
  return { model: text(f, 19) ?? text(f, 21), modelId: num(f, 3),
    timestamp: generation ? protoTime(bytes(fields(generation), 4)) : undefined, steps, usages: usages(f, 4, 17) };
}
export function parseStep(data: Uint8Array): AgMetadata {
  const f = fields(data); const info = bytes(f, 24); const model = info ? fields(info) : [];
  return { model: text(model, 12) ?? text(model, 8), modelId: num(model, 1),
    timestamp: protoTime(bytes(f, 8) ?? bytes(f, 1)), steps: [], usages: usages(f, 9, 28) };
}
export function parseTrajectoryTime(data: Uint8Array): number | undefined { return protoTime(bytes(fields(data), 2)); }

export function antigravityModel(id?: number, hint?: string): string {
  const ids: Record<number, string> = { 246: 'gemini-2.5-pro', 312: 'gemini-2.5-flash', 313: 'gemini-2.5-flash-thinking', 329: 'gemini-2.5-flash-thinking', 330: 'gemini-2.5-flash-lite', 281: 'claude-sonnet-4', 282: 'claude-sonnet-4', 290: 'claude-opus-4', 291: 'claude-opus-4', 333: 'claude-4.5-sonnet', 334: 'claude-4.5-sonnet', 340: 'claude-4.5-haiku', 341: 'claude-4.5-haiku', 342: 'gpt-oss-120b-medium' };
  const placeholders: Record<number, string> = { 1318: 'gemini-3.8-flash-high', 1319: 'gemini-3.8-flash-medium', 1320: 'gemini-3.8-flash-low', 1298: 'gemini-3.7-flash-high', 1299: 'gemini-3.7-flash-medium', 1300: 'gemini-3.7-flash-low', 1417: 'gemini-4-argon', 1418: 'gemini-4-argon', 1419: 'gemini-4-argon', 1402: 'claude-opus-5-5', 1026: 'claude-opus-4-6', 1035: 'claude-sonnet-4-6' };
  const known = id ? ids[id] ?? placeholders[id] : undefined;
  if (known) return known;
  if (hint) {
    const normalized = hint.trim().toLowerCase();
    const placeholder = /^model_placeholder_m(\d+)$/.exec(normalized);
    if (placeholder) return placeholders[Number(placeholder[1]) + 1000] ?? `antigravity-model-${Number(placeholder[1]) + 1000}`;
    return normalized.replace(/\s+/g, '-');
  }
  return id ? `antigravity-model-${id}` : 'antigravity';
}
