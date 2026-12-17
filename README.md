<div align="center">
  <h1>@modeldial/wrapped</h1>
  <p><strong>Local-first, read-only CLI for annual AI coding agent usage summaries.</strong></p>
  <p>Scan fifteen local AI coding tools and emit a compact, auditable <code>md26-v1</code> JSON report — without exporting conversation bodies, prompts, code, or file paths.</p>
  <p>
    <a href="README.zh-CN.md">简体中文</a>
    · <a href="https://modeldial.com/en/wrapped/2026">ModelDial 2026 Wrapped</a>
    · <a href="https://github.com/ModelDialAI/modeldial-wrapped">GitHub</a>
    · <a href="LICENSE">MIT License</a>
  </p>
  <p><code>0.2.0</code> · <code>Node.js >= 20.19</code> · <code>Read-Only Scan</code> · <code>Zero Telemetry</code> · <code>1 Runtime Dep (fzstd)</code></p>
</div>

---

## Why `@modeldial/wrapped`

Developers often split a year of coding across multiple local agents — Codex, Claude Code, Antigravity, Grok, Gemini CLI, OpenCode, OpenClaw, DSH, Cline, Roo Code, Kilo Code, Kimi CLI, Kimi Code, ZCode, and Qwen Code — each with different log formats, streaming chunk behavior, cache accounting, and fork/retry artifacts.

`@modeldial/wrapped` scans those local logs in read-only mode, applies deterministic deduplication and token-bucket normalization, redacts private host/IP aliases, and writes a compact (~8 KB) `md26-v1` JSON summary that you can inspect yourself or load offline into [ModelDial 2026 Wrapped](https://modeldial.com/en/wrapped/2026) to render an interactive recap and poster.

All parsers are maintained directly in this repository (with MIT upstream algorithm attribution in [NOTICE](NOTICE)). No external usage CLI is installed or executed, and no native C/Rust addon compilation is required — the only runtime dependency is the pure-JavaScript Zstandard fallback [`fzstd`](https://www.npmjs.com/package/fzstd).

## Quick Start

Requires **Node.js 20.19 or newer**. Node.js 22.15+ (with built-in Zstandard and `node:sqlite`) is recommended for the fastest scans and full SQLite coverage.

```sh
# Print a fenced MD26 JSON block to stdout (summary & privacy notice go to stderr)
npx @modeldial/wrapped

# Strict zero-cloud, zero-clipboard path: write raw JSON locally and drag it into the browser
npx @modeldial/wrapped --out md26.json

# Customize year, timezone, output format, or sources
npx @modeldial/wrapped --year 2026 --tz Asia/Shanghai --json
npx @modeldial/wrapped --sources codex,claude-code,grok --out wrapped.json
npx @modeldial/wrapped --copy --verbose
```

> [!TIP]
> For strict offline execution without touching the npm registry at runtime, install the package once (`npm install -g @modeldial/wrapped`) and run `modeldial-wrapped --out md26.json` directly in a local terminal.

## Privacy & Export Boundaries

Security and auditability are core design constraints, not marketing claims. Before running the CLI, review the exact data boundaries:

| Category | Behavior |
| --- | --- |
| **Included in exported JSON** | Model names (internal hostnames and IPs redacted to `private-model-<12hex>`; email and path aliases removed), active dates (`YYYY-MM-DD` via day-of-year indices), Agent names, daily aggregate Token counts (from which monthly totals are derived), and a single monthly model highlight. |
| **Never exported** | Prompts, conversation bodies, assistant responses, code snippets, tool arguments, session IDs, account identifiers, and local file paths. The metadata parser lexically skips body and path values without JSON-decoding them. |
| **Filesystem access** | Strictly read-only across known local agent log directories. Never writes caches, config, or modified logs; only `--out <file>` writes the explicitly requested JSON file (`0600` permissions). Symlinks, `node_modules`, and `.git` directories are skipped. |
| **Network access** | The installed CLI makes **zero network requests**. Running via `npx` on first use may contact the npm registry to download the package. |
| **Clipboard sync caveat** | Using `--copy` (or manually copying stdout) places the summary text in your system clipboard, which may enter OS **clipboard history** or **cloud clipboard** synchronization managed by your OS or clipboard manager. |
| **Third-party AI Agent caveat** | When you ask a **third-party AI Agent** to run this CLI for you, the printed ~8 KB summary passes through that Agent's **conversation context** and its cloud provider. For strict zero-cloud, zero-clipboard processing, run `modeldial-wrapped --out md26.json` directly in your local terminal and drag `md26.json` into the browser's local-open view. |

## Example Output (`md26-v1`)

Every emitted report passes strict whitelist and mathematical sum validation before reaching stdout, `--out`, or `--copy`:

```json
{
  "schema": "md26-v1",
  "year": 2026,
  "generatedBy": "modeldial-wrapped@0.2.0",
  "asOf": "2026-12-14",
  "tz": "UTC",
  "sources": ["claude-code", "codex", "gemini-cli"],
  "modelsCount": 4,
  "agentsCount": 3,
  "cacheHitRate": 0.7812,
  "totals": {
    "tokens": 124500000,
    "input": 24000000,
    "cacheRead": 93750000,
    "cacheWrite": 2250000,
    "output": 4500000
  },
  "families": {
    "openai": 82000000,
    "grok": 0,
    "gemini": 28500000,
    "claude": 14000000,
    "other": 0
  },
  "peakModel": "gpt-5.4",
  "topModels": [
    { "model": "gpt-5.4", "family": "openai", "tokens": 82000000 },
    { "model": "gemini-2.5-pro", "family": "gemini", "tokens": 28500000 },
    { "model": "claude-sonnet-4-5", "family": "claude", "tokens": 14000000 }
  ],
  "recentHighlight": {
    "month": 12,
    "family": "gemini",
    "model": "gemini-2.5-pro",
    "modelShareOfMonth": 0.7125
  },
  "daily": [
    [60, 4200000, 0, 0, 1200000, 0],
    [340, 1100000, 0, 5800000, 0, 0]
  ]
}
```

Each `daily` row is `[dayOfYear, openai, grok, gemini, claude, other]` with zero-based ascending `dayOfYear` (`0` = Jan 1). Full TypeScript types live in [src/types.ts](src/types.ts).

## CLI Options

| Flag | Default | Description |
| --- | --- | --- |
| `--year <YYYY>` | `2026` | Calendar year to report (`1970`–`9999`). |
| `--tz <IANA>` | System local zone | Valid `Intl`-supported IANA timezone (e.g. `Asia/Shanghai`, `America/Los_Angeles`, `UTC`). |
| `--sources <csv>` | All 15 sources | Comma-separated subset: `codex,claude-code,antigravity,gemini-cli,grok,opencode,openclaw,dsh,cline,roo-code,kilo-code,kimi-cli,qwen-code,zcode,kimi-code`. |
| `--json` | Off | Emit raw `md26-v1` JSON to stdout instead of a fenced `MD26` block. |
| `--out <file>` | None | Write raw `md26-v1` JSON to a local file (`0600`). |
| `--copy` | Off | Copy raw `md26-v1` JSON to the system clipboard (`pbcopy` / `wl-copy` / `xclip` / `clip.exe`). |
| `--verbose` | Off | Print per-source counts, timings, and coverage diagnostics to stderr. |
| `--help`, `-h` | — | Show CLI usage and exit without scanning. |
| `--version`, `-v` | — | Print package version and exit without scanning. |

Coverage-impacting warnings (unreadable directories/files, malformed JSONL records, missing fork parents, unavailable `node:sqlite`, or undecoded protobuf metadata) always print to `stderr`, even without `--verbose` or with `--json`. A complete empty scan prints `0 records found`; an incomplete scan explicitly prints `partial scan coverage`.

## Supported Local Sources

| Source | Scanned Paths |
| --- | --- |
| `codex` | `~/.codex/sessions`, `~/.codex/archived_sessions`, and matching folders under `CODEX_HOME` (`.jsonl` and `.jsonl.zst`) |
| `claude-code` | `~/.claude/projects`, `~/.config/claude/projects`, and `CLAUDE_CONFIG_DIR/projects` |
| `antigravity` | T3 Antigravity provider `transcript.jsonl` files, plus conversation SQLite DBs under `~/.gemini/antigravity` and `~/.gemini/antigravity-cli` |
| `grok` | `~/.grok/sessions/**/updates.jsonl` (with optional model fallback from sibling `summary.json`) |
| `gemini-cli` | `~/.gemini/tmp/*/chats/*.json` and `*.jsonl` |
| `opencode` | `~/.local/share/opencode/opencode.db` and legacy `storage/message/*.json` |
| `openclaw` | `~/.openclaw/agents/**/sessions/*.jsonl` (including `.jsonl.reset.*` and `.jsonl.deleted.*` archives) |
| `dsh` | `~/.dsh/sessions/**/session[.vN].jsonl[.zstd]` and `DSH_HOME/sessions`; highest valid generation per session only |
| `cline` | Extension `saoudrizwan.claude-dev/tasks/*/ui_messages.json`; `CLINE_DIR` (default `~/.cline`)/`data/tasks`, `CLINE_DATA_DIR/tasks`; SDK `<session-root>/<rootSessionID>/*.messages.json` |
| `roo-code` | Extension `rooveterinaryinc.roo-cline/tasks/*/ui_messages.json`; `$HOME/.vscode-mock/global-storage/tasks` (`USERPROFILE` or the OS home as fallback) (not `~/.roo`) |
| `kilo-code` | Extension `kilocode.kilo-code/tasks/*/ui_messages.json`; `~/.kilocode/cli/global/tasks`; `$XDG_DATA_HOME/kilo` (default `~/.local/share/kilo`): `kilo.db`, `kilo-*.db`, `storage/message/*/*.json`, `storage/part/*/*.json` and `KILO_DB` |
| `kimi-cli` | `$KIMI_SHARE_DIR/sessions/**/wire.jsonl` (default `~/.kimi/sessions`), including `subagents/<agentID>/wire.jsonl`; no `~` expansion in the environment override |
| `kimi-code` | `$KIMI_CODE_HOME/sessions/**/wire.jsonl` (also `KIMI_CODE_SHARE_DIR`; default `~/.kimi-code/sessions`; current layout `agents/<agentID>/wire.jsonl`); reads `context.append_loop_event` `step.end` and `usage.record` metadata only |
| `qwen-code` | `<runtime>/usage/token-usage-*.jsonl` (`QWEN_RUNTIME_DIR`, then `QWEN_HOME`, then `~/.qwen`) and `projects/*/chats/*.jsonl`; `tmp/*/chats/session-*.json` under both base and runtime roots |
| `zcode` | `$ZCODE_HOME/cli/db/db.sqlite` (default `~/.zcode/cli/db/db.sqlite`) or an explicit `ZCODE_DB`; read-only SQLite projection of the `model_usage` table (message/part bodies never queried) |

Cline-family extension paths use `~/Library/Application Support/<app>/User` on macOS, `${XDG_CONFIG_HOME || ~/.config}/<app>/User` on Linux, and `${APPDATA || ~/AppData/Roaming}/<app>/User` on Windows. Apps are `Code`, `Code - Insiders`, `Cursor`, `Windsurf`, and `VSCodium`. Both `globalStorage/<extension>/tasks` and `profiles/*/globalStorage/<extension>/tasks` are supported; `VSCODE_APPDATA` adds an explicit app-data root. Cline's SDK session root is `CLINE_SESSION_DATA_DIR` or `(CLINE_DATA_DIR || (CLINE_DIR || ~/.cline)/data)/sessions`; lead, subagent and `<agentID>__<taskID>.messages.json` team snapshots are included. Kilo uses the XDG data root on all three platforms; relative `KILO_DB` paths resolve inside that root, while absolute paths remain absolute. Its store is separate from OpenCode's.

Missing directories are normal and silently skipped. Only sources and models with positive tokens in the selected year (up to `asOf`) appear in the report.

- **Performance & decompression**: Codex uses up to 8 worker threads and selects Node.js built-in Zstandard first, then system `zstd`, then the streaming pure-JS `fzstd` fallback. Both `.zst` and `.zstd` readers handle concatenated frames; native decoders restart per frame. Frame headers (ignoring RFC 8878 unused bit 4 while rejecting reserved bit 3), boundaries, declared content sizes, and available XXH64 checksums are validated in the native and JS paths; corrupt or truncated later frames raise an error rather than silently ending at frame one. Full compressed-block bitstream validation on checksumless frames requires Node.js 22.15+ built-in Zstandard or system `zstd` (the pure-JS `fzstd` fallback relies on frame/window/size/checksum checks).
- **Read-only SQLite**: Opened via Node.js `node:sqlite` in read-only mode without querying message body blobs. On Node.js builds without `node:sqlite`, database stores are skipped with a coverage warning while JSON/JSONL sources continue working. OpenCode reads `message`, `session_message`, and legacy message files (session-only totals and part-only usage are not used); OpenClaw's separate SQLite stores are not currently parsed.

## Counting, Deduplication & Model Normalization

- **Disjoint integer buckets**: `input`, `cacheRead`, `cacheWrite`, and `output` are mutually exclusive nonnegative safe integers whose sum equals `totals.tokens`, `sum(families)`, and `sum(daily)`.
- **Codex**: Subtracts overlapping cache read/write from inclusive `input_tokens`; prefers advancing `last_token_usage` snapshots and monotonic deltas otherwise; strips verifiable physical fork-replay prefixes/suffixes against parent sessions while preserving genuine child turns via thread ownership markers; pairs response-backed usage records, cumulative snapshots, and compactions in two exact-first passes so no request is double-counted. If a fork parent is unavailable, usage is preserved with a `fork-parent-missing` warning.
- **Claude Code**: Deduplicates streaming chunks by message/request identity (retaining high-water bucket marks) and links cross-file requestless response chains via union-find while keeping distinct explicit `requestId`s separate.
- **Antigravity**: Keeps disjoint transcript buckets intact; deduplicates transcript vs. SQLite by primary response ID (never merging distinct responses that only share a `request_id`); uses single-use anonymous step slots so retries on the same step are preserved; excludes mirrored primary attempts in protobuf retry metadata while preserving output inclusive of reasoning.
- **Grok, Gemini CLI, OpenCode, OpenClaw**: Uses global Grok `eventId`s (not `promptId`), disambiguates inclusive vs. exclusive input and separate vs. inclusive reasoning using explicit totals, and attributes any unclassified total remainder to `output`.
- **DSH**: Reads only the highest valid session generation (plain JSONL wins a same-generation tie). Excludes seeded/fork prefixes through the seed boundary, or the legacy `seedLength` prefix, while retaining independent child work. Same-turn/step settlements replace the previous sample, including decreases; `llm/retry-started` closes that slot and starts another billable attempt. Direct usage wins over the last usage chunk; output already includes reasoning.
- **Cline / Roo / legacy Kilo**: Reads only final `say` + `api_req_started` snapshot entries. A dedicated two-pass extractor checks eligibility regardless of key order, never JSON-decodes non-target `text`, and lexically skips the inner `request`. No `api_req_finished`, conversation history or parent summary totals are added. Cline's normalized providers already have disjoint buckets; its legacy `openai` adapter instead subtracts capped cache reads from inclusive input and discards overlapping cache-miss writes. Cline model history is matched by the last `task_metadata.json.model_usage` entry effective at the request timestamp. Roo and legacy Kilo subtract both caches from inclusive input.
- **Cline SDK**: Deduplicates assistant message IDs across lead, subagent and team snapshots. Input includes both cache classes, which are subtracted once; reasoning is already in output. Negative residual input is skipped with `usage-bucket-anomaly`.
- **Current Kilo**: Globally prefers SQLite v2 message IDs over v1 and JSON copies across databases using type-checked scalar SQLite projections. Message usage covers its steps; otherwise `step-finish` part IDs deduplicate across SQLite/JSON. Reasoning is added only beyond the reported total's already-counted output. Both explicit v2 fork boundaries and legacy `Session.fork()` zero-cost cloned message/part copies are excluded (preserving genuine free-model work and deleted-parent usage); unresolvable boundaries produce `fork-boundary-unresolved`. Zero-token migration placeholders do not hide legacy UI usage.
- **Kimi CLI**: Counts each `StatusUpdate` step's disjoint `input_other`, cache-read, cache-creation and output counters, never aggregate input/total. Provider message IDs deduplicate copied fork prefixes globally; without an ID, each file/line occurrence remains a separate step. Independent subagent files override their parent's nested mirrors; missing child files use the nested fallback. Wire timestamps are epoch seconds, converted to integer milliseconds.
- **Kimi Code**: Reads each agent's `wire.jsonl` under `sessions/**/` (current layout `sessions/**/agents/*/`). `step.end` events and `usage.record` ledger entries use disjoint `inputOther`, `inputCacheRead`, `inputCacheCreation`, and `output` buckets. Turn-scope ledger entries mirror `step.end` with identical buckets, so they are paired by agent + exact bucket tuple + nearest timestamp and counted once; prediction/session-scope ledger entries and unmatched `step.end` or ledger records remain billable and are kept. The model comes from `step.end.model` when present, otherwise from the paired ledger entry; unmatched steps without either stay `unknown`. `step.end` keys use the global `messageId` (falling back to `uuid`), so copied agent files do not double-count; ID-less ledger records stay distinct per file/line. If a paired step timestamp is invalid, the ledger's timestamp is used instead.
- **ZCode**: Opens `db.sqlite` through read-only `node:sqlite` and selects only `model_usage` metadata columns. ZCode stores provider-inclusive `input_tokens` (`computed_total_tokens = input_tokens + output_tokens`), so `cache_read_input_tokens` and `cache_creation_input_tokens` are subtracted from input; residual-negative rows emit `usage-bucket-anomaly`. Every primary-key `id` is one billable attempt (including retries); missing IDs warn `usage-id-missing`, duplicate IDs warn `usage-id-duplicate`, zero-token rows are skipped silently, and `started_at` falls back to `completed_at` when absent. `message`/`part` bodies, prompts and error text are never read.
- **Qwen Code**: The ISO-timestamped main ledger deduplicates by `id`, subtracts capped cached tokens from inclusive input and keeps cache writes at zero. OpenAI, Responses and Qwen OAuth/subscription output includes thoughts; other auth types add separate thoughts, capped by an explicit total when present. Legacy JSON reads only `qwen` messages and does not invent a fifth tool bucket. Current assistant chat records only supplement the strictly earlier ledger prefix, or an unseen execution ID strictly beyond its latest timestamp; system/`ui_telemetry` records are excluded.
- **Missing evidence**: A missing model is `unknown`, never the agent's name. Invalid bucket arithmetic, unreadable data and unresolved fork boundaries remain visible coverage warnings. Usage without stable IDs cannot be deduplicated reliably across arbitrary exports; no heuristic body matching is used.
- **Model normalization & privacy redaction**: Strips recognized provider prefixes (`openai/`, `anthropic/`, `google/`, `gemini/`, `vertex_ai/`, `xai/`, `openrouter/...`, `deepseek/`, `moonshot/`, `moonshotai/`, `kimi/`, `qwen/`, `dashscope/`, `alibaba/`, `zhipu/`, `z-ai/`, `zai/`, `minimax/`, `mistralai/`, `meta-llama/`). Preserves legitimate colon aliases (`gpt-x:fast`, `o3:high`, `qwen3:32b`, `llama3.2:latest`, `anthropic.claude-3-5-sonnet-20241022-v2:0`). Replaces drive/empty labels (`x:`, `C:`, `c:\foo`), emails, and local paths with `unknown`. Redacts any host-like alias — internal domains, FQDNs, `localhost`, IPv4, and IPv6 (including port, route, or bracketed prefixes/suffixes) — into deterministic `private-model-<12hex>` labels (48-bit SHA-256) in the `other` family across every output field, appending stable `-2`, `-3` suffixes if a report-local collision ever occurs.

## `md26-v1` Contract Details

- `asOf`: Current date in `--tz`, capped at `<year>-12-31`.
- `cacheHitRate`: `cacheRead / max(1, input + cacheRead + cacheWrite)`, rounded to 4 decimals.
- `peakModel`: Highest-token model on the highest-token day (earlier day wins ties; lexical order wins model ties).
- `recentHighlight`: Latest active month contributing at least 10% of yearly tokens, or the latest active month if it has at least 5 active days. `modelShareOfMonth` divides that single model's monthly tokens by **all** tokens in that month.
- Empty reports emit `[]`, `0` totals, and `null` for `peakModel` and `recentHighlight`.
- Output validation enforces a strict key whitelist, rejects unknown keys, checks all bucket/family/daily sums, and allows only `[a-zA-Z0-9._:+-]` (<= 64 chars) for model names, with narrow schema exceptions for `tz` (valid `Intl` IANA timezone) and `generatedBy` (`modeldial-wrapped@0.2.0`).

## Development & Verification

```sh
npm ci
npm run build
npm test
npm pack --dry-run
```

Tests use synthetic temporary fixtures in `os.tmpdir()` and clean them automatically. Real local user logs are never read during `npm test`. Native, system and pure-JS decompression paths, checksummed concatenated/bad frames, all fifteen sources, reversed JSON key order, usage anomalies, forks and subagent/store deduplication are covered. Platform-specific path rules use synthetic macOS/Linux/Windows roots; this is not a live installation test on every OS.

The six additional adapters target these upstream contracts: [DSH `5cbf6b8`](https://github.com/deepseek-ai/deepseek-harness/tree/5cbf6b8), [Cline `df56020`](https://github.com/cline/cline/tree/df56020) and [v3.72.0](https://github.com/cline/cline/tree/v3.72.0), [Roo Code `b867ec9`](https://github.com/RooCodeInc/Roo-Code/tree/b867ec9), [Kilo `e967b0f`](https://github.com/Kilo-Org/kilocode/tree/e967b0f) and legacy `ae046ac`, [Kimi CLI `9ab1286`](https://github.com/MoonshotAI/kimi-cli/tree/9ab1286), and [Qwen Code `0e31c3f`](https://github.com/QwenLM/qwen-code/tree/0e31c3f) / [v0.2.3](https://github.com/QwenLM/qwen-code/tree/v0.2.3). ZCode (`~/.zcode/cli/db/db.sqlite` `model_usage`) and Kimi Code (`~/.kimi-code/sessions/**/wire.jsonl`) follow the local store contracts observed on the ModelDial workstation (2026-12-17). Later formats may need another adapter update. SQLite-backed stores require a Node build with `node:sqlite`; absence produces a coverage warning, not an invented zero-use result.

## License & Attribution

MIT License — see [LICENSE](LICENSE).

Algorithm attribution and upstream MIT notice for adapted usage parsers — see [NOTICE](NOTICE).
