// Only protocol metadata is materialized. Body strings are lexically skipped,
// including the JSON-inside-JSON strings used by legacy Cline-family stores.
const fields = new Set(`type role timestamp timestamp_us created_at createdAt startTime lastUpdated
id uuid parentUuid sessionId session_id sessionID messageID requestId request_id message_id response_id
thread_id forked_from_id source subagent thread_spawn parent_thread_id history_base
model model_name modelID modelId model_id provider providerID model_provider
payload info usage usageMetadata message messages tokens total_token_usage last_token_usage
input_tokens cached_input_tokens cache_write_input_tokens cache_creation_tokens cache_creation_input_tokens
cache_read_input_tokens output_tokens reasoning_output_tokens total_tokens
input output cacheRead cacheWrite cache_read_tokens cache_write_tokens reasoning total cache read write
promptTokenCount cachedContentTokenCount candidatesTokenCount thoughtsTokenCount toolUsePromptTokenCount totalTokenCount
inputTokens outputTokens cachedReadTokens cacheCreationTokens reasoningTokens totalTokens
params update _meta eventId promptId agentTimestampMs sessionUpdate modelUsage current_model_id
step_index idx trajectory_id cascade_id time created completed status kind data stats result models
prompt candidates cached cached_tokens thoughts thoughts_tokens reasoning_tokens tool tool_tokens
prompt_tokens candidates_tokens compaction_response_id thread_token_usage thread_settings
output_tokens_details cache_creation ephemeral_5m_input_tokens ephemeral_1h_input_tokens
isSeeded seedLength seq turn step stream cacheReadTokens cacheWriteTokens
say ts modelInfo providerId tokensIn tokensOut cacheReads cacheWrites metrics model_usage
agent_id agentId event token_usage input_other input_cache_read input_cache_creation
inputOther inputCacheRead inputCacheCreation usageScope turnId messageId
executionId authType cachedTokens thoughtsTokens model_provider_id cost`.split(/\s+/));
const numericFields = new Set(`input_tokens cached_input_tokens cache_write_input_tokens cache_creation_tokens cache_creation_input_tokens
cache_read_input_tokens output_tokens reasoning_output_tokens total_tokens input output cacheRead cacheWrite cache_read_tokens cache_write_tokens
reasoning total read write prompt candidates cached cached_tokens thoughts thoughts_tokens reasoning_tokens tool tool_tokens
prompt_tokens candidates_tokens promptTokenCount cachedContentTokenCount candidatesTokenCount thoughtsTokenCount toolUsePromptTokenCount totalTokenCount
inputTokens outputTokens cachedReadTokens cacheCreationTokens reasoningTokens totalTokens ephemeral_5m_input_tokens ephemeral_1h_input_tokens
seedLength seq turn step cacheReadTokens cacheWriteTokens tokensIn tokensOut cacheReads cacheWrites ts
input_other input_cache_read input_cache_creation inputOther inputCacheRead inputCacheCreation cachedTokens thoughtsTokens cost`.split(/\s+/));
const objects = new Set(`message payload info usage usageMetadata tokens total_token_usage last_token_usage params update _meta subagent
thread_spawn history_base cache stats result data modelUsage models output_tokens_details cache_creation thread_token_usage thread_settings
modelInfo metrics event token_usage`.split(/\s+/));
const arrays = new Set(['messages', 'stream', 'model_usage']);
const uiUsageFields = new Set(['tokensIn', 'tokensOut', 'cacheReads', 'cacheWrites', 'modelInfo', 'providerId']);
const uiModelInfoFields = new Set(['modelId', 'providerId', 'id', 'provider']);
const uiNumericFields = new Set(['tokensIn', 'tokensOut', 'cacheReads', 'cacheWrites']);

class MetadataReader {
  i: number;
  constructor(private text: string, private encoded = false, start = 0, private end = text.length) { this.i = start; }
  private next(): [string, number] {
    if (this.i >= this.end) return ['', this.i];
    const c = this.text[this.i];
    if (!this.encoded || c !== '\\') return [c, this.i + 1];
    const e = this.text[this.i + 1];
    if (e === 'u') {
      const digits = this.text.slice(this.i + 2, this.i + 6);
      if (!/^[a-fA-F0-9]{4}$/.test(digits)) throw new Error('Malformed metadata JSON');
      return [String.fromCharCode(parseInt(digits, 16)), this.i + 6];
    }
    const escapes: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
    if (!(e in escapes)) throw new Error('Malformed metadata JSON');
    return [escapes[e], this.i + 2];
  }
  peek(): string { return this.next()[0]; }
  take(): string { const [c, next] = this.next(); this.i = next; return c; }
  ws(): void { while (this.i < this.end && this.peek().charCodeAt(0) <= 32) this.take(); }
  private skipEncodedString(): void {
    let escaped = false;
    while (this.i < this.end) {
      // Ordinary body spans are skipped in their original outer encoding.
      // Only quote/backslash escape classes matter to the lexical boundary;
      // Unicode body characters are never converted to JavaScript strings.
      if (this.text[this.i] !== '\\') {
        const slash = this.text.indexOf('\\', this.i);
        this.i = slash < 0 || slash >= this.end ? this.end : slash;
        escaped = false; continue;
      }
      const code = this.text[this.i + 1]; this.i += 2;
      let quote = code === '"'; let backslash = code === '\\';
      if (code === 'u') {
        const digits = this.text.slice(this.i, this.i + 4); this.i += 4;
        if (!/^[a-fA-F0-9]{4}$/.test(digits)) throw new Error('Malformed metadata JSON');
        quote = digits === '0022'; backslash = /^005c$/i.test(digits);
      } else if (!['"', '\\', '/', 'b', 'f', 'n', 'r', 't'].includes(code)) throw new Error('Malformed metadata JSON');
      if (quote && !escaped) return;
      escaped = backslash && !escaped;
    }
    throw new Error('Malformed metadata JSON');
  }
  string(decode: boolean): string | undefined {
    const start = this.i;
    if (this.take() !== '"') throw new Error('Malformed metadata JSON');
    // The ordinary path never decodes skipped string values, even escapes.
    if (!this.encoded) {
      while (this.i < this.end) {
        const end = this.text.indexOf('"', this.i);
        if (end < 0 || end >= this.end) break;
        let slashes = 0;
        for (let k = end - 1; k > start && this.text.charCodeAt(k) === 92; k--) slashes++;
        this.i = end + 1;
        if (slashes % 2 === 0) return decode ? JSON.parse(this.text.slice(start, this.i)) : undefined;
      }
    } else {
      if (!decode) { this.skipEncodedString(); return; }
      // Decode the outer encoding lazily. Only selected keys/values get an
      // inner JSON string; request/body spans are consumed without allocation
      // or decoding their inner escapes into a JavaScript string.
      let selected = decode ? '"' : '';
      let escaped = false;
      while (this.i < this.end) {
        const c = this.take();
        if (decode) selected += c;
        if (!escaped && c === '"') return decode ? JSON.parse(selected) : undefined;
        if (!escaped && c === '\\') escaped = true; else escaped = false;
      }
    }
    throw new Error('Malformed metadata JSON');
  }
  skip(): void {
    this.ws();
    const c = this.peek();
    if (c === '"') { this.string(false); return; }
    if (c === '{' || c === '[') {
      this.take(); let depth = 1;
      while (this.i < this.end) {
        const ch = this.peek();
        if (ch === '"') this.string(false);
        else { this.take(); if (ch === '{' || ch === '[') depth++; else if (ch === '}' || ch === ']') depth--; }
        if (!depth) return;
      }
      throw new Error('Malformed metadata JSON');
    }
    const start = this.i;
    while (this.i < this.end && !/[\s,\]}:]/.test(this.peek())) this.take();
    if (start === this.i) throw new Error('Malformed metadata JSON');
  }
  value(dynamic = false, depth = 0, objectsOnly = false, allowed?: Set<string>): any {
    if (depth > 80) throw new Error('Metadata nesting exceeds limit');
    this.ws(); const c = this.peek();
    if (c === '{') {
      const out = Object.create(null); this.take(); this.ws();
      while (this.peek() !== '}') {
        const key = this.string(true)!; this.ws();
        if (this.take() !== ':') throw new Error('Malformed metadata JSON');
        this.ws(); const v = this.peek();
        if (allowed) {
          const ok = allowed.has(key)
            && (uiNumericFields.has(key) ? /[-0-9]/.test(v)
              : key === 'modelInfo' ? v === '{'
                : v === '"');
          if (ok) out[key] = this.value(false, depth + 1, false, key === 'modelInfo' ? uiModelInfoFields : undefined);
          else this.skip();
        } else {
          const supported = dynamic
            ? v === '{'
            : !(numericFields.has(key) && !/[-0-9]/.test(v))
              && !(objects.has(key) && v !== '{') && !(arrays.has(key) && v !== '[')
              && !(key === 'time' && v !== '{' && !/[-0-9]/.test(v));
          if ((dynamic || fields.has(key)) && supported) out[key] = this.value(!dynamic && (key === 'modelUsage' || key === 'models'), depth + 1, arrays.has(key));
          else this.skip();
        }
        this.ws(); if (this.peek() !== ',') break; this.take(); this.ws();
      }
      if (this.take() !== '}') throw new Error('Malformed metadata JSON');
      return out;
    }
    if (c === '[') {
      const out: unknown[] = []; this.take(); this.ws();
      while (this.peek() !== ']') {
        this.ws(); if (objectsOnly && this.peek() !== '{') this.skip(); else out.push(this.value(false, depth + 1));
        this.ws(); if (this.peek() !== ',') break; this.take(); this.ws();
      }
      if (this.take() !== ']') throw new Error('Malformed metadata JSON');
      return out;
    }
    if (c === '"') return this.string(true);
    let primitive = '';
    while (this.i < this.end && !/[\s,\]}:]/.test(this.peek())) primitive += this.take();
    if (!primitive) throw new Error('Malformed metadata JSON');
    return JSON.parse(primitive);
  }
  parse(allowed?: Set<string>): any {
    this.ws();
    if (allowed ? this.peek() !== '{' : !['{', '['].includes(this.peek())) throw new Error('Expected metadata object');
    const out = this.value(false, 0, true, allowed); this.ws();
    if (this.i !== this.end) throw new Error('Malformed metadata JSON');
    return out;
  }
}

export function parseMetadata(text: string): any { return new MetadataReader(text).parse(); }

// Two passes over each outer item make eligibility independent of JSON key
// order. Non-target text is never opened; inner request is never materialized.
export function parseUiMessages(text: string): any[] {
  const reader = new MetadataReader(text); const out: any[] = [];
  reader.ws(); if (reader.take() !== '[') throw new Error('Expected UI message array'); reader.ws();
  while (reader.peek() !== ']') {
    const start = reader.i; reader.skip(); const end = reader.i;
    const item = parseMetadata(text.slice(start, end));
    if (item.type === 'say' && item.say === 'api_req_started') {
      delete item.usage;
      const entry = new MetadataReader(text, false, start, end); entry.take(); entry.ws();
      while (entry.peek() !== '}') {
        const key = entry.string(true); entry.ws(); if (entry.take() !== ':') throw new Error('Malformed UI message');
        entry.ws(); const valueStart = entry.i; entry.skip();
        if (key === 'text' && text[valueStart] === '"') {
          item.usage = new MetadataReader(text, true, valueStart + 1, entry.i - 1).parse(uiUsageFields);
        }
        entry.ws(); if (entry.peek() !== ',') break; entry.take(); entry.ws();
      }
      out.push(item);
    }
    reader.ws(); if (reader.peek() !== ',') break; reader.take(); reader.ws();
  }
  if (reader.take() !== ']') throw new Error('Malformed UI message array');
  reader.ws(); if (reader.i !== text.length) throw new Error('Malformed UI message array');
  return out;
}
