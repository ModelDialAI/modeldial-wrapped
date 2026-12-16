// Only these metadata fields are decoded. Conversation bodies, tool arguments,
// instructions, paths, credentials and arbitrary string values are skipped.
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
providerData rawUsage requestModelId messageId completion_tokens prompt_cache_hit_tokens prompt_cache_write_tokens
cachedMissTokens cacheTokens cachedWriteTokens session_state conversation_metadata user_turn_metadatas rts_model_state model_info
input_token_count output_token_count end_timestamp seq isSeeded header config stream chunk cacheReadTokens cacheWriteTokens
_type ts harness cache_create cache_read`.split(/\s+/));
const numericFields = new Set(`input_tokens cached_input_tokens cache_write_input_tokens cache_creation_tokens cache_creation_input_tokens
cache_read_input_tokens output_tokens reasoning_output_tokens total_tokens input output cacheRead cacheWrite cache_read_tokens cache_write_tokens
reasoning total read write prompt candidates cached cached_tokens thoughts thoughts_tokens reasoning_tokens tool tool_tokens
prompt_tokens candidates_tokens promptTokenCount cachedContentTokenCount candidatesTokenCount thoughtsTokenCount toolUsePromptTokenCount totalTokenCount
inputTokens outputTokens cachedReadTokens cacheCreationTokens reasoningTokens totalTokens ephemeral_5m_input_tokens ephemeral_1h_input_tokens
completion_tokens prompt_cache_hit_tokens prompt_cache_write_tokens cachedMissTokens cacheTokens cachedWriteTokens
input_token_count output_token_count seq cacheReadTokens cacheWriteTokens cache_create cache_read`.split(/\s+/));
const objects = new Set(`message payload info usage usageMetadata tokens total_token_usage last_token_usage params update _meta subagent
thread_spawn history_base cache stats result data modelUsage models output_tokens_details cache_creation thread_token_usage thread_settings
providerData rawUsage session_state conversation_metadata rts_model_state model_info header config chunk`.split(/\s+/));
const arrays = new Set(['messages', 'stream', 'user_turn_metadatas']);

export function parseMetadata(text: string): any {
  let i = 0;
  const ws = () => { while (i < text.length && text.charCodeAt(i) <= 32) i++; };
  function endString(): void {
    i++;
    while (i < text.length) {
      const end = text.indexOf('"', i);
      if (end < 0) break;
      let slashes = 0;
      for (let k = end - 1; k >= i && text.charCodeAt(k) === 92; k--) slashes++;
      i = end + 1;
      if (slashes % 2 === 0) return;
    }
    throw new Error('Malformed metadata JSON');
  }
  function skip(): void {
    ws();
    const c = text[i];
    if (c === '"') { endString(); return; }
    if (c === '{' || c === '[') {
      let depth = 1; i++;
      const punctuation = /["{}\[\]]/g;
      while (i < text.length) {
        punctuation.lastIndex = i;
        const match = punctuation.exec(text);
        if (!match) break;
        i = match.index;
        if (text[i] === '"') endString();
        else {
          depth += text[i] === '{' || text[i] === '[' ? 1 : -1;
          i++; if (depth === 0) return;
        }
      }
      throw new Error('Malformed metadata JSON');
    }
    const start = i;
    while (i < text.length && !/[\s,\]}:]/.test(text[i])) i++;
    if (start === i) throw new Error('Malformed metadata JSON');
  }
  function value(dynamic = false, depth = 0, objectsOnly = false): any {
    if (depth > 80) throw new Error('Metadata nesting exceeds limit');
    ws();
    if (text[i] === '{') {
      const out = Object.create(null);
      i++; ws();
      while (text[i] !== '}') {
        if (text[i] !== '"') throw new Error('Malformed metadata JSON');
        const start = i; endString();
        const encoded = text.slice(start + 1, i - 1);
        const key: string = encoded.includes('\\') ? JSON.parse(text.slice(start, i)) : encoded;
        ws(); if (text[i++] !== ':') throw new Error('Malformed metadata JSON');
        ws();
        const supportedType = !(numericFields.has(key) && !/[-0-9]/.test(text[i]))
          && !(objects.has(key) && text[i] !== '{') && !(arrays.has(key) && text[i] !== '[')
          && !(key === 'time' && !/[{0-9]/.test(text[i]));
        if ((dynamic || fields.has(key)) && supportedType) out[key] = value(key === 'modelUsage' || key === 'models', depth + 1, arrays.has(key));
        else skip();
        ws();
        if (text[i] !== ',') break;
        i++; ws();
      }
      if (text[i++] !== '}') throw new Error('Malformed metadata JSON');
      return out;
    }
    if (text[i] === '[') {
      const out: unknown[] = []; i++; ws();
      while (text[i] !== ']') {
        ws();
        if (objectsOnly && text[i] !== '{') skip(); else out.push(value(false, depth + 1));
        ws();
        if (text[i] !== ',') break;
        i++;
      }
      if (text[i++] !== ']') throw new Error('Malformed metadata JSON');
      return out;
    }
    const start = i;
    if (text[i] === '"') {
      endString(); const encoded = text.slice(start + 1, i - 1);
      return encoded.includes('\\') ? JSON.parse(text.slice(start, i)) : encoded;
    }
    skip();
    const encoded = text.slice(start, i);
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(encoded)) return Number(encoded);
    return JSON.parse(encoded);
  }
  ws();
  if (text[i] !== '{' && text[i] !== '[') throw new Error('Expected metadata object');
  const out = value(false, 0, true); ws();
  if (i !== text.length) throw new Error('Malformed metadata JSON');
  return out;
}
