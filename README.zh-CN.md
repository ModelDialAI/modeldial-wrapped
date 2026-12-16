<div align="center">
  <h1>@modeldial/wrapped</h1>
  <p><strong>本地优先、只读运行的 AI 编程 Agent 年度用量汇总 CLI。</strong></p>
  <p>扫描本机 AI 编程工具日志，输出精简、可审计的 <code>md26-v1</code> JSON 摘要——绝不导出对话正文、提示词、代码或文件路径。</p>
  <p>
    <a href="README.md">English</a>
    · <a href="https://modeldial.com/wrapped/2026">ModelDial 2026 年度档案</a>
    · <a href="https://github.com/ModelDialAI/modeldial-wrapped">GitHub</a>
    · <a href="LICENSE">MIT 协议</a>
  </p>
  <p><code>Node.js >= 20.19</code> · <code>纯只读扫描</code> · <code>零遥测</code> · <code>仅 1 个纯 JS 运行时依赖 (fzstd)</code></p>
</div>

---

## 这是什么

一年下来，开发者的 AI 编程记录往往分散在 Codex、Claude Code、Antigravity、Grok、Gemini CLI、OpenCode 与 OpenClaw 多个本地工具中，各家的日志格式、流式分块、缓存口径以及 fork／重试行为各不相同。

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
| **绝不导出的内容** | 对话正文、提示词、模型回复、代码片段、工具参数、会话 ID、账号标识与本地文件路径。流式元数据解析器会跳过正文与路径字段的字节，不将其解码为文本。 |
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
  "generatedBy": "modeldial-wrapped@0.1.0",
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
| `--sources <csv>` | 全部来源 | 逗号分隔的来源子集：`codex,claude-code,antigravity,grok,gemini-cli,opencode,openclaw,codebuddy,cursor,kiro,kiro-crew,dsh`。 |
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
| `codebuddy` | `~/.codebuddy/projects/**/*.jsonl` 下的 CLI 项目日志。IDE 扩展诊断日志暂未覆盖。 |
| `cursor` | 在 `CURSOR_USAGE_CSV` 指定本地已有的 Cursor 用量 CSV。扫描过程无需登录或下载数据。 |
| `kiro` | `~/.kiro/sessions/cli/**/*.json` 中明确记录的输入和输出 Token。IDE 上下文占比和 CLI SQLite 暂未覆盖。 |
| `kiro-crew` | `~/.kiro/crew/usage/tokens/` 或 `KIROCREW_HOME` 下 KAS 后端按日保存的用量记录。默认目录无记录时读取旧版 `~/.kirocrew`。排除其他后端记录，避免与其原生日志重复计数。 |
| `dsh` | `~/.dsh/sessions` 或 `DSH_HOME` 下的 DeepSeek Harness JSONL 和 `.jsonl.zstd`，每个会话按最新一代日志统计，跳过 fork 继承历史。 |

不存在的数据源正常跳过；报告仅包含目标年份截至 `asOf` 且 Token 数为正的来源与模型。

- **性能与解压**：Codex 默认使用最多 8 个工作线程，优先调用 Node.js 内置 Zstandard，其次回退系统 `zstd`，最后回退流式纯 JavaScript 的 `fzstd`。
- **只读 SQLite**：通过 Node.js `node:sqlite` 以只读模式查询数值与模型元数据，绝不读取消息正文 blob。在缺少 `node:sqlite` 的旧版 Node.js 上会跳过数据库并输出覆盖告警，JSON／JSONL 来源仍正常工作。OpenCode 读取 `message`、`session_message` 与旧版消息文件（暂不使用 session 聚合或独立 part 用量）；OpenClaw 的独立 SQLite 暂不解析。

## 计数、去重与模型脱敏规则

- **四桶互斥非负整数**：`input`、`cacheRead`、`cacheWrite`、`output` 互不重叠，严格满足 `四桶之和 === totals.tokens === 五阵营之和 === 日表之和`。
- **Codex**：从包含缓存的 `input_tokens` 中扣除缓存读写；优先取累计推进时的单次请求用量，否则按单调差值计算；按父子会话前缀／后缀与线程归属标记剔除可验证的物理 fork 重放；在 `finish()` 阶段按「先精确匹配累计值、再弱匹配缺累计值、最后保留独立 compaction」分阶段配对，杜绝乱序交错双算。父会话缺失时保留用量并输出 `fork-parent-missing` 警告。
- **Claude Code**：按消息与请求标识合并流式分块并保留各桶高水位；跨文件无 `requestId` 的响应链通过并查集合并，同时保持显式不同 `requestId` 的独立统计。
- **Antigravity**：转写日志三桶原生互斥；双源去重优先使用主响应 ID（不会将仅共享 `request_id` 的独立响应误合并），匿名步骤采用单次可消费槽位池以保留同步骤真实重试；protobuf 元数据保留重试并剔除单份主请求镜像，输出包含推理。
- **Grok、Gemini CLI、OpenCode、OpenClaw**：Grok 按全局 `eventId`（而非 `promptId`）去重；Gemini、OpenCode、OpenClaw 借助显式总量区分历史输入格式及独立／已包含推理，未分类余量归入 `output`。
- **模型归一化与隐私脱敏**：剥离已知供应商前缀（如 `openai/`、`anthropic/`、`google/`、`openrouter/...`）；保留合法冒号模型别名（如 `gpt-x:fast`、`o3:high`、`qwen3:32b`、`llama3.2:latest`、`anthropic.claude-3-5-sonnet-20241022-v2:0`）；盘符／空标签（`x:`、`C:`、`c:\foo`）、邮箱与本地路径统一归为 `unknown`。凡包含内网主机名、域名、`localhost`、IPv4 或 IPv6（含端口、括号及 `route:` 等多段冒号前后缀）的别名，在全部输出字段中确定性脱敏为 `private-model-<12hex>`（SHA-256 前 48 位，归入 `other`），若同报告内发生哈希碰撞则稳定追加 `-2`、`-3` 后缀以防合并。

## `md26-v1` 协议要点

- `asOf`：目标时区当天日期，上限为目标年份 `12-31`。
- `cacheHitRate`：`cacheRead / max(1, input + cacheRead + cacheWrite)`，保留四位小数。
- `peakModel`：总 Token 最高日的主模型（同量取较早日期，同量模型按字典序）。
- `recentHighlight`：最近一个占全年 ≥ 10% Token 的活跃月份，或活跃天数 ≥ 5 天的最近活跃月份；`modelShareOfMonth` 为单模型占该月**全部模型**总量的比例。
- 空报告输出空数组、零计数与 `null` 峰值／亮点字段。
- 输出校验执行严格白名单，模型字段仅允许 `[a-zA-Z0-9._:+-]`（≤ 64 字符），仅对 `tz`（真实 `Intl` IANA 时区）与 `generatedBy`（`modeldial-wrapped@0.1.0`）保留精确例外。

## 开发与验证

```sh
npm ci
npm run build
npm test
npm pack --dry-run
```

全部测试仅在 `os.tmpdir()` 中构造合成样本并在结束后自动清理，运行 `npm test` 绝不读取真实个人日志。

## 许可与致谢

MIT 开源协议，详见 [LICENSE](LICENSE)。

上游解析算法致谢与完整 MIT 声明，详见 [NOTICE](NOTICE)。
