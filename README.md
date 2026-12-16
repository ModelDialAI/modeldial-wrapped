<div align="center">
  <h1>@modeldial/wrapped</h1>
  <p><strong>Local-first, read-only CLI for annual AI coding agent usage summaries.</strong></p>
  <p>Scan nine local AI coding tools and emit a compact, auditable <code>md26-v1</code> JSON report — without exporting conversation bodies, prompts, code, or file paths.</p>
  <p>
    <a href="README.zh-CN.md">简体中文</a>
    · <a href="https://modeldial.com/en/wrapped/2026">ModelDial 2026 Wrapped</a>
    · <a href="https://github.com/ModelDialAI/modeldial-wrapped">GitHub</a>
    · <a href="LICENSE">MIT License</a>
  </p>
  <p><code>Node.js >= 20.19</code> · <code>Read-Only Scan</code> · <code>Zero Telemetry</code> · <code>1 Runtime Dep (fzstd)</code></p>
</div>

---

## Why `@modeldial/wrapped`

Developers often split a year of coding across multiple local agents — Codex, Claude Code, Antigravity, Grok, Gemini CLI, OpenCode, and OpenClaw — each with different log formats, streaming chunk behavior, cache accounting, and fork/retry artifacts.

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
| **Never exported** | Prompts, conversation bodies, assistant responses, code snippets, tool arguments, session IDs, account identifiers, and local file paths. The streaming metadata parser skips non-metadata values without decoding them as text. |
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
  "generatedBy": "modeldial-wrapped@0.1.0",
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
| `--sources <csv>` | All 9 sources | Comma-separated subset: `codex,claude-code,antigravity,grok,gemini-cli,opencode,openclaw,pi,omp`. |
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
| `pi` | `~/.pi/agent/sessions/**/*.jsonl` (every file with a `session` header; `PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR` add custom locations) |
| `omp` | `~/.omp/agent/sessions/**/*.jsonl` and `~/.omp/profiles/*/agent/sessions/**/*.jsonl` (every file with a `session` header, including nested sub-sessions; `changes.jsonl` has no header and is skipped) |

Missing directories are normal and silently skipped. Only sources and models with positive tokens in the selected year (up to `asOf`) appear in the report.

- **Performance & decompression**: Codex uses up to 8 worker threads and selects Node.js built-in Zstandard first, then system `zstd`, then the streaming pure-JS `fzstd` fallback.
- **Read-only SQLite**: Opened via Node.js `node:sqlite` in read-only mode without querying message body blobs. On Node.js builds without `node:sqlite`, database stores are skipped with a coverage warning while JSON/JSONL sources continue working. OpenCode reads `message`, `session_message`, and legacy message files (session-only totals and part-only usage are not used); OpenClaw's separate SQLite stores are not currently parsed.

## Counting, Deduplication & Model Normalization

- **Disjoint integer buckets**: `input`, `cacheRead`, `cacheWrite`, and `output` are mutually exclusive nonnegative safe integers whose sum equals `totals.tokens`, `sum(families)`, and `sum(daily)`.
- **Codex**: Subtracts overlapping cache read/write from inclusive `input_tokens`; prefers advancing `last_token_usage` snapshots and monotonic deltas otherwise; strips verifiable physical fork-replay prefixes/suffixes against parent sessions while preserving genuine child turns via thread ownership markers; pairs response-backed usage records, cumulative snapshots, and compactions in two exact-first passes so no request is double-counted. If a fork parent is unavailable, usage is preserved with a `fork-parent-missing` warning.
- **Claude Code**: Deduplicates streaming chunks by message/request identity (retaining high-water bucket marks) and links cross-file requestless response chains via union-find while keeping distinct explicit `requestId`s separate.
- **Antigravity**: Keeps disjoint transcript buckets intact; deduplicates transcript vs. SQLite by primary response ID (never merging distinct responses that only share a `request_id`); uses single-use anonymous step slots so retries on the same step are preserved; excludes mirrored primary attempts in protobuf retry metadata while preserving output inclusive of reasoning.
- **Grok, Gemini CLI, OpenCode, OpenClaw**: Uses global Grok `eventId`s (not `promptId`), disambiguates inclusive vs. exclusive input and separate vs. inclusive reasoning using explicit totals, and attributes any unclassified total remainder to `output`.
- **Pi and OMP**: Both share one JSONL session format with disjoint `message.usage` buckets. Entries are identified by a short 8-hex id plus their timestamp, so forked sessions that copy ancestor entries verbatim deduplicate while unrelated entries that collide on id stay separate. OMP's `model_usage` side calls (titles, memory, review advisors) are counted under a separate key namespace. Real nested sub-sessions count; `changes.jsonl` has no session header and is ignored. If an explicit total exceeds the four buckets, the remainder is attributed to `output` (separately reported reasoning).
- **Model normalization & privacy redaction**: Strips recognized provider prefixes (`openai/`, `anthropic/`, `google/`, `gemini/`, `vertex_ai/`, `xai/`, `openrouter/...`). Preserves legitimate colon aliases (`gpt-x:fast`, `o3:high`, `qwen3:32b`, `llama3.2:latest`, `anthropic.claude-3-5-sonnet-20241022-v2:0`). Replaces drive/empty labels (`x:`, `C:`, `c:\foo`), emails, and local paths with `unknown`. Redacts any host-like alias — internal domains, FQDNs, `localhost`, IPv4, and IPv6 (including port, route, or bracketed prefixes/suffixes) — into deterministic `private-model-<12hex>` labels (48-bit SHA-256) in the `other` family across every output field, appending stable `-2`, `-3` suffixes if a report-local collision ever occurs.

## `md26-v1` Contract Details

- `asOf`: Current date in `--tz`, capped at `<year>-12-31`.
- `cacheHitRate`: `cacheRead / max(1, input + cacheRead + cacheWrite)`, rounded to 4 decimals.
- `peakModel`: Highest-token model on the highest-token day (earlier day wins ties; lexical order wins model ties).
- `recentHighlight`: Latest active month contributing at least 10% of yearly tokens, or the latest active month if it has at least 5 active days. `modelShareOfMonth` divides that single model's monthly tokens by **all** tokens in that month.
- Empty reports emit `[]`, `0` totals, and `null` for `peakModel` and `recentHighlight`.
- Output validation enforces a strict key whitelist, rejects unknown keys, checks all bucket/family/daily sums, and allows only `[a-zA-Z0-9._:+-]` (<= 64 chars) for model names, with narrow schema exceptions for `tz` (valid `Intl` IANA timezone) and `generatedBy` (`modeldial-wrapped@0.1.0`).

## Development & Verification

```sh
npm ci
npm run build
npm test
npm pack --dry-run
```

All tests run exclusively against synthetic temporary fixtures created in `os.tmpdir()` and cleaned up automatically. Real local user logs are never read during `npm test`.

## License & Attribution

MIT License — see [LICENSE](LICENSE).

Algorithm attribution and upstream MIT notice for adapted usage parsers — see [NOTICE](NOTICE).
