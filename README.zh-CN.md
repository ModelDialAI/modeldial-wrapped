<div align="center">
  <h1>@modeldial/wrapped</h1>
  <p><strong>本地优先、只读运行的 AI 编程 Agent 年度用量汇总 CLI。</strong></p>
  <p>扫描本机十五类 AI 编程工具日志，输出精简、可审计的 <code>md26-v1</code> JSON 摘要——绝不导出对话正文、提示词、代码或文件路径。</p>
  <p>
    <a href="README.md">English</a>
    · <a href="https://modeldial.com/wrapped/2026">ModelDial 2026 年度档案</a>
    · <a href="https://github.com/ModelDialAI/modeldial-wrapped">GitHub</a>
    · <a href="LICENSE">MIT 协议</a>
  </p>
  <p><code>0.2.0</code> · <code>Node.js >= 20.19</code> · <code>纯只读扫描</code> · <code>零遥测</code> · <code>仅 1 个纯 JS 运行时依赖 (fzstd)</code></p>
</div>

---

## 这是什么

一年下来，开发者的 AI 编程记录往往分散在 Codex、Claude Code、Antigravity、Grok、Gemini CLI、OpenCode、OpenClaw、DSH、Cline、Roo Code、Kilo Code、Kimi CLI、Kimi Code、ZCode 与 Qwen Code 多个本地工具中，各家的日志格式、流式分块、缓存口径以及 fork／重试行为各不相同。

`@modeldial/wrapped` 以**严格只读**方式扫描这些本地日志，执行确定性的去重与四桶口径归一化，对内网主机名／IP 别名自动脱敏，最终生成一份约 8 KB 的 `md26-v1` JSON 汇总。你可以直接自己留存核对，也可以离线导入 [ModelDial 2026 年度档案](https://modeldial.com/wrapped/2026)，在浏览器本地生成交互式回顾与分享海报。

全部解析器均由本仓库独立维护（部分算法移植自 MIT 开源项目，归属与完整许可见 [NOTICE](NOTICE)）。构建与运行均不安装、不调用外部用量 CLI，也不需要编译任何 C/Rust 原生扩展；唯一运行时依赖是纯 JavaScript 的 Zstandard 回退库 [`fzstd`](https://www.npmjs.com/package/fzstd)。

## 快速开始

需要 **Node.js 20.19 或更新版本**。推荐使用 Node.js 22.15+（内置原生 Zstandard 与 `node:sqlite`），扫描更快且数据库覆盖最完整。

```sh
# 默认输出带 MD26 代码块围栏的 JSON 到 stdout（简短摘要与隐私提示输出到 stderr）
npx @modeldial/wrapped

# 严格零云端、零剪贴板路径：本地导出原始 JSON 文件后直接拖入浏览器
npx @modeldial/wrapped --out md26.json

# 指定年份、时区、原始 JSON 或数据源
npx @modeldial/wrapped --year 2026 --tz Asia/Shanghai --json
npx @modeldial/wrapped --sources codex,claude-code,grok --out wrapped.json
npx @modeldial/wrapped --copy --verbose
```

> [!TIP]
> 如需运行时完全离线、不访问包仓库，请先安装一次（`npm install -g @modeldial/wrapped`），之后在本地终端直接运行 `modeldial-wrapped --out md26.json`。

## 隐私与导出边界

隐私边界是本工具的核心约束。运行前请了解以下精确范围：

| 维度 | 具体行为与边界 |
| --- | --- |
| **导出 JSON 包含的内容** | 仅包含模型名（内网主机名与 IP 自动脱敏为 `private-model-<12hex>`，邮箱与路径别名自动剔除）、活跃日期（`YYYY-MM-DD`，稀疏日表以年内日期序号表示）、Agent 名称、按日汇总的 Token 数（按月汇总可由日表直接推导）以及单个近期月份模型亮点。 |
| **绝不导出的内容** | 对话正文、提示词、模型回复、代码片段、工具参数、会话 ID、账号标识与本地文件路径。元数据解析器按词法跳过正文与路径值，不对这些值执行 JSON 反序列化。 |
| **本地文件访问** | 仅对已知本地 Agent 日志目录执行只读扫描，绝不写缓存、配置或修改原日志；只有显式传入 `--out <file>` 时才以 `0600` 权限写出指定的报告文件。不遍历符号链接、`node_modules` 与 `.git`。 |
| **联网行为** | 已安装的 CLI 运行时**完全不联网、零上传、零遥测**。首次通过 `npx` 执行时，npm 会访问包仓库下载本包。 |
| **剪贴板同步提示** | 使用 `--copy`（或手动复制 stdout）会把汇总文本放入系统剪贴板，可能进入操作系统或剪贴板工具管理的**剪贴板历史**与**云剪贴板**跨设备同步。 |
| **第三方 AI Agent 上下文边界** | 若你让**第三方 AI Agent** 代为执行本命令，命令行输出的约 8 KB 汇总文本会经过该 Agent 的**对话上下文**及其对应的云端服务。如需严格零云端、零剪贴板，请直接在本地终端运行已安装的 `modeldial-wrapped --out md26.json`，再将文件拖入浏览器的本地打开视图。 |

## 输出示例（`md26-v1`）

写入 stdout、文件或剪贴板前，CLI 会先执行严格字段白名单与数学加总校验：

```json
{
  "schema": "md26-v1",
  "year": 2026,
  "generatedBy": "modeldial-wrapped@0.2.0",
  "asOf": "2026-12-14",
  "tz": "Asia/Shanghai",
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

`daily` 每行格式为 `[dayOfYear, openai, grok, gemini, claude, other]`，`dayOfYear` 从 `0`（1 月 1 日）起严格升序且不重复。完整类型定义见 [src/types.ts](src/types.ts)。

## 命令行选项

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `--year <YYYY>` | `2026` | 统计年份（`1970`–`9999`）。 |
| `--tz <IANA>` | 系统本地时区 | 合法的 `Intl` IANA 时区（如 `Asia/Shanghai`、`America/Los_Angeles`、`UTC`）。 |
| `--sources <csv>` | 全部 15 个来源 | 逗号分隔的来源子集：`codex,claude-code,antigravity,gemini-cli,grok,opencode,openclaw,dsh,cline,roo-code,kilo-code,kimi-cli,qwen-code,zcode,kimi-code`。 |
| `--json` | 关闭 | 直接向 stdout 输出原始 `md26-v1` JSON（不含 `MD26` 围栏）。 |
| `--out <file>` | 无 | 同时以 `0600` 权限写出原始 `md26-v1` JSON 到本地文件。 |
| `--copy` | 关闭 | 同时复制原始 JSON 到系统剪贴板（`pbcopy`／`wl-copy`／`xclip`／`clip.exe`）。 |
| `--verbose` | 关闭 | 向 stderr 输出各来源文件数、记录数、耗时与覆盖率诊断。 |
| `--help`, `-h` | — | 显示帮助并退出（不触发扫描）。 |
| `--version`, `-v` | — | 显示版本号并退出（不触发扫描）。 |

任何影响扫描覆盖率的异常（不可读目录／文件、损坏 JSONL 行、缺失 fork 父会话、缺少 `node:sqlite` 或未解码 protobuf）都会**默认输出到 stderr**，不依赖 `--verbose`，在 `--json` 模式下同样提示。完整空扫描输出 `0 records found`；不完整扫描明确输出 `partial scan coverage`。

## 支持的数据源

| 来源标识 | 本地扫描路径 |
| --- | --- |
| `codex` | `~/.codex/sessions`、`~/.codex/archived_sessions` 及 `CODEX_HOME` 下对应目录（`.jsonl`、`.jsonl.zst`） |
| `claude-code` | `~/.claude/projects`、`~/.config/claude/projects` 与 `CLAUDE_CONFIG_DIR/projects` |
| `antigravity` | T3 Antigravity 各供应商目录中的 `transcript.jsonl`，以及 `~/.gemini/antigravity`、`~/.gemini/antigravity-cli` 会话数据库 |
| `grok` | `~/.grok/sessions/**/updates.jsonl`（必要时从同目录 `summary.json` 补全模型名） |
| `gemini-cli` | `~/.gemini/tmp/*/chats/*.json` 与 `*.jsonl` |
| `opencode` | `~/.local/share/opencode/opencode.db` 与旧版 `storage/message/*.json` |
| `openclaw` | `~/.openclaw/agents/**/sessions/*.jsonl`（含 `.jsonl.reset.*`、`.jsonl.deleted.*` 存档） |
| `dsh` | `~/.dsh/sessions/**/session[.vN].jsonl[.zstd]` 与 `DSH_HOME/sessions`；每个会话仅取最高有效 generation |
| `cline` | 扩展 `saoudrizwan.claude-dev/tasks/*/ui_messages.json`；`CLINE_DIR`（默认 `~/.cline`）下 `data/tasks`、`CLINE_DATA_DIR/tasks`；SDK `<session-root>/<rootSessionID>/*.messages.json` |
| `roo-code` | 扩展 `rooveterinaryinc.roo-cline/tasks/*/ui_messages.json`；`$HOME/.vscode-mock/global-storage/tasks`（回退 `USERPROFILE` 或系统用户目录）；不扫描 `~/.roo` |
| `kilo-code` | 扩展 `kilocode.kilo-code/tasks/*/ui_messages.json`；`~/.kilocode/cli/global/tasks`；`$XDG_DATA_HOME/kilo`（默认 `~/.local/share/kilo`） 下 `kilo.db`、`kilo-*.db`、`storage/message/*/*.json`、`storage/part/*/*.json`，以及 `KILO_DB` |
| `kimi-cli` | `$KIMI_SHARE_DIR/sessions/**/wire.jsonl`（默认 `~/.kimi/sessions`），含 `subagents/<agentID>/wire.jsonl`；环境变量中的 `~` 不自动展开 |
| `kimi-code` | `$KIMI_CODE_HOME/sessions/**/wire.jsonl`（兼容 `KIMI_CODE_SHARE_DIR`；默认 `~/.kimi-code/sessions`；当前布局为 `agents/<agentID>/wire.jsonl`）；仅读取 `context.append_loop_event` 的 `step.end` 与 `usage.record` 元数据 |
| `qwen-code` | `QWEN_RUNTIME_DIR`（回退 `QWEN_HOME`，默认 `~/.qwen`） 下 `usage/token-usage-*.jsonl`、`projects/*/chats/*.jsonl`；基础根与运行根下的 `tmp/*/chats/session-*.json` |
| `zcode` | `$ZCODE_HOME/cli/db/db.sqlite`（默认 `~/.zcode/cli/db/db.sqlite`）或显式 `ZCODE_DB`；只读 SQLite 投影 `model_usage` 表（绝不查询 message／part 正文） |

Cline 系列扩展的应用目录为 macOS 的 `~/Library/Application Support/<app>/User`、Linux 的 `${XDG_CONFIG_HOME || ~/.config}/<app>/User`、Windows 的 `${APPDATA || ~/AppData/Roaming}/<app>/User`。`<app>` 包括 `Code`、`Code - Insiders`、`Cursor`、`Windsurf`、`VSCodium`；同时支持 `globalStorage/<extension>/tasks` 与 `profiles/*/globalStorage/<extension>/tasks`，`VSCODE_APPDATA` 可补充指定应用数据根。Cline SDK 会话根为 `CLINE_SESSION_DATA_DIR`，否则取 `(CLINE_DATA_DIR || (CLINE_DIR || ~/.cline)/data)/sessions`，覆盖主代理、子代理与 `<agentID>__<taskID>.messages.json` 团队任务。Kilo 在三个平台均使用 XDG 数据根，相对 `KILO_DB` 在该根下解析，绝对路径直接使用；其数据与 OpenCode 分开扫描。

不存在的数据源正常跳过；报告仅包含目标年份截至 `asOf` 且 Token 数为正的来源与模型。

- **性能与解压**：Codex 默认使用最多 8 个工作线程，优先调用 Node.js 内置 Zstandard，其次回退系统 `zstd`，最后回退流式纯 JavaScript 的 `fzstd`。`.zst` 与 `.zstd` 均逐帧完整读取串联数据，原生解码器每帧重建；原生与 JS 路径均按 RFC 8878 检查帧头（忽略未用位 bit 4、拒绝保留位 bit 3）、帧边界、声明长度及存在的 XXH64 校验和，后续坏帧或截断会报错，不会静默停在第一帧。无校验和压缩块的完整位流合法性校验需依赖 Node.js 22.15+ 内置 Zstandard 或系统 `zstd`（纯 JS `fzstd` 回退层依赖帧头、窗口、长度与校验和校验）。
- **只读 SQLite**：通过 Node.js `node:sqlite` 以只读模式查询数值与模型元数据，绝不读取消息正文 blob。在缺少 `node:sqlite` 的旧版 Node.js 上会跳过数据库并输出覆盖告警，JSON／JSONL 来源仍正常工作。OpenCode 读取 `message`、`session_message` 与旧版消息文件（暂不使用 session 聚合或独立 part 用量）；OpenClaw 的独立 SQLite 暂不解析。

## 计数、去重与模型脱敏规则

- **四桶互斥非负整数**：`input`、`cacheRead`、`cacheWrite`、`output` 互不重叠，严格满足 `四桶之和 === totals.tokens === 五阵营之和 === 日表之和`。
- **Codex**：从包含缓存的 `input_tokens` 中扣除缓存读写；优先取累计推进时的单次请求用量，否则按单调差值计算；按父子会话前缀／后缀与线程归属标记剔除可验证的物理 fork 重放；在 `finish()` 阶段按「先精确匹配累计值、再弱匹配缺累计值、最后保留独立 compaction」分阶段配对，杜绝乱序交错双算。父会话缺失时保留用量并输出 `fork-parent-missing` 警告。
- **Claude Code**：按消息与请求标识合并流式分块并保留各桶高水位；跨文件无 `requestId` 的响应链通过并查集合并，同时保持显式不同 `requestId` 的独立统计。
- **Antigravity**：转写日志三桶原生互斥；双源去重优先使用主响应 ID（不会将仅共享 `request_id` 的独立响应误合并），匿名步骤采用单次可消费槽位池以保留同步骤真实重试；protobuf 元数据保留重试并剔除单份主请求镜像，输出包含推理。
- **Grok、Gemini CLI、OpenCode、OpenClaw**：Grok 按全局 `eventId`（而非 `promptId`）去重；Gemini、OpenCode、OpenClaw 借助显式总量区分历史输入格式及独立／已包含推理，未分类余量归入 `output`。
- **DSH**：每个会话仅取最高有效 generation，同代并存时优先普通 JSONL；剔除 seed 边界前的继承前缀或旧版 `seedLength` 前缀，保留独立子会话的新调用。同 turn／step 的后值替换前值，允许下降；`llm/retry-started` 关闭替换槽，使重试单独计量。直接 usage 优先于 stream 最后一个 usage chunk，输出已含推理。
- **Cline／Roo／旧 Kilo**：仅统计最终快照的 `say + api_req_started`。专用提取器先判定类型，兼容任意键序；非目标 `text` 不反序列化，目标内层 `request` 直接跳过。不叠加 `api_req_finished`、对话历史或父级汇总。Cline 已归一 provider 直接保留四桶；旧 `openai` 适配器从包含缓存的输入中扣除封顶缓存读，并忽略与未缓存输入重叠的 cache-miss writes。缺模型时按请求时间匹配 `task_metadata.json.model_usage` 中最近生效记录。Roo／旧 Kilo 从包含缓存的输入中同时扣除两类缓存。
- **Cline SDK**：按 assistant 消息 ID 对主代理、子代理、团队快照去重；从输入中扣除两类缓存，输出中的推理不另加。扣除后为负则记录 `usage-bucket-anomaly` 并跳过。
- **当前 Kilo**：跨数据库全局按 SQLite v2 > v1 > JSON 优先级去重，并通过带类型校验的 SQLite 标量投影防止非标量正文对象进入内存；已有消息用量覆盖其 part，否则按 `step-finish` ID 在 SQLite／JSON 间去重。结合 total 判断推理是否已包含在输出内。同时排除可解析的 v2 fork 前缀及 `Session.fork()` 生成新 ID 且清零 cost 的复制副本（保留真实免费模型调用及父会话已删后的单份记录）；无法区分时输出 `fork-boundary-unresolved`。零 Token 迁移占位不会遮蔽旧 UI 的真实用量。
- **Kimi CLI**：逐步累加 `StatusUpdate` 的 `input_other`、缓存读、缓存创建与输出，不加聚合 input／total。按 provider 消息 ID 跨文件去除 fork 复制前缀；无 ID 时保留每个文件／行的步骤。独立子代理文件优先于父级嵌套镜像，子文件缺失才回退嵌套事件。外层 epoch 秒转换为整数毫秒；不从 Agent 名称推断模型。
- **Kimi Code**：扫描 `sessions/**/` 下各代理的 `wire.jsonl`（当前布局为 `sessions/**/agents/*/`）。`step.end` 事件与 `usage.record` 账本均使用互斥的 `inputOther`、`inputCacheRead`、`inputCacheCreation`、`output` 四桶。turn 作用域的 `usage.record` 与 `step.end` 携带相同的四桶数值，因此按「代理 + 精确四桶 + 最近时间」配对后只计一次；prediction／session 作用域账本与未配对的 `step.end` 或账本条目仍是真实计费调用并保留。模型优先取 `step.end.model`，否则取配对账本条目的模型；两者都缺失的未配对步骤保持 `unknown`。`step.end` 以全局 `messageId`（回退 `uuid`）为键，复制的代理文件不会重复计数；无 ID 的账本条目按文件／行保留。若配对的 `step.end` 时间戳无效，则改用账本时间戳。
- **ZCode**：通过只读 `node:sqlite` 打开 `db.sqlite`，仅选择 `model_usage` 表的元数据列。ZCode 的 `input_tokens` 是含缓存的供应商口径（`computed_total_tokens = input_tokens + output_tokens`），因此从输入中扣除 `cache_read_input_tokens` 与 `cache_creation_input_tokens`；扣减后为负时输出 `usage-bucket-anomaly`。主键 `id` 对应每一次真实计费尝试（含重试）；缺少 ID 告警 `usage-id-missing`，重复 ID 告警 `usage-id-duplicate`，零 Token 行静默跳过，`started_at` 缺失时回退 `completed_at`。绝不读取 `message`／`part` 正文、提示词或错误文本。
- **Qwen Code**：主账按 ID 去重，时间取 ISO `timestamp`，输入扣除封顶缓存读，缓存写为零。OpenAI／Responses／Qwen OAuth 与订阅输出已含 thoughts；其他认证类型补加独立 thoughts，存在显式总量时防止重复。旧 JSON 仅读 `qwen` 消息，不另加 tool 第五桶。当前聊天只补严格早于最早主账的前缀，或带未见 execution ID 且严格晚于最新主账的尾段；跳过 system／`ui_telemetry`。
- **证据缺口**：缺少模型标识时填 `unknown`，不用 Agent 名称冒充模型。异常四桶、不可读文件与未解 fork 边界均保留覆盖率告警。缺少稳定 ID 的任意导出副本无法可靠跨文件去重，不通过正文相似度猜测。
- **模型归一化与隐私脱敏**：剥离已知供应商前缀（如 `openai/`、`anthropic/`、`google/`、`openrouter/...`、`deepseek/`、`moonshot/`、`moonshotai/`、`kimi/`、`qwen/`、`dashscope/`、`alibaba/`、`zhipu/`、`z-ai/`、`zai/`、`minimax/`、`mistralai/`、`meta-llama/`）；保留合法冒号模型别名（如 `gpt-x:fast`、`o3:high`、`qwen3:32b`、`llama3.2:latest`、`anthropic.claude-3-5-sonnet-20241022-v2:0`）；盘符／空标签（`x:`、`C:`、`c:\foo`）、邮箱与本地路径统一归为 `unknown`。凡包含内网主机名、域名、`localhost`、IPv4 或 IPv6（含端口、括号及 `route:` 等多段冒号前后缀）的别名，在全部输出字段中确定性脱敏为 `private-model-<12hex>`（SHA-256 前 48 位，归入 `other`），若同报告内发生哈希碰撞则稳定追加 `-2`、`-3` 后缀以防合并。

## `md26-v1` 协议要点

- `asOf`：目标时区当天日期，上限为目标年份 `12-31`。
- `cacheHitRate`：`cacheRead / max(1, input + cacheRead + cacheWrite)`，保留四位小数。
- `peakModel`：总 Token 最高日的主模型（同量取较早日期，同量模型按字典序）。
- `recentHighlight`：最近一个占全年 ≥ 10% Token 的活跃月份，或活跃天数 ≥ 5 天的最近活跃月份；`modelShareOfMonth` 为单模型占该月**全部模型**总量的比例。
- 空报告输出空数组、零计数与 `null` 峰值／亮点字段。
- 输出校验执行严格白名单，模型字段仅允许 `[a-zA-Z0-9._:+-]`（≤ 64 字符），仅对 `tz`（真实 `Intl` IANA 时区）与 `generatedBy`（`modeldial-wrapped@0.2.0`）保留精确例外。

## 开发与验证

```sh
npm ci
npm run build
npm test
npm pack --dry-run
```

测试仅在 `os.tmpdir()` 构造合成样本并在结束后自动清理，运行 `npm test` 绝不读取真实个人日志。覆盖原生／系统／纯 JS 解压、多帧与坏帧、15 源发现、JSON 键序倒置、四桶异常、fork、子代理及跨存储去重。macOS／Linux／Windows 路径规则以合成目录验证，不等于各系统真实安装端到端验收。

新增适配器以这些固定上游契约为边界：[DSH `5cbf6b8`](https://github.com/deepseek-ai/deepseek-harness/tree/5cbf6b8)、[Cline `df56020`](https://github.com/cline/cline/tree/df56020) 与 [v3.72.0](https://github.com/cline/cline/tree/v3.72.0)、[Roo Code `b867ec9`](https://github.com/RooCodeInc/Roo-Code/tree/b867ec9)、[Kilo `e967b0f`](https://github.com/Kilo-Org/kilocode/tree/e967b0f) 与旧版 `ae046ac`、[Kimi CLI `9ab1286`](https://github.com/MoonshotAI/kimi-cli/tree/9ab1286)、[Qwen Code `0e31c3f`](https://github.com/QwenLM/qwen-code/tree/0e31c3f)／[v0.2.3](https://github.com/QwenLM/qwen-code/tree/v0.2.3)。ZCode（`~/.zcode/cli/db/db.sqlite` 的 `model_usage`）与 Kimi Code（`~/.kimi-code/sessions/**/wire.jsonl`）以 2026-12-17 本机观察到的本地存储契约为准。后续格式变化可能需要更新适配。SQLite 数据源需要 Node 内置 `node:sqlite`；缺失时提示覆盖不足，不把未读取的数据当作零使用。

## 许可与致谢

MIT 开源协议，详见 [LICENSE](LICENSE)。

上游解析算法致谢与完整 MIT 声明，详见 [NOTICE](NOTICE)。
