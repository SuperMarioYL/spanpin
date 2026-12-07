[English](./README.en.md) | **简体中文**

# spanpin

为 Claude Code 长会话做压缩留存审计的 CLI。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/hero-dark.svg">
    <img src="./assets/hero-light.svg" alt="spanpin：压缩前钉住约束，压缩后逐条核对 survived / paraphrased / laundered" width="900">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/SuperMarioYL/spanpin/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/SuperMarioYL/spanpin/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-A8690F">
  <img alt="Node >= 22" src="https://img.shields.io/badge/node-%3E%3D22-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Status" src="https://img.shields.io/badge/status-m1%2Bm2-A8690F">
</p>

<p align="center">
  <img src="https://readme-typing-svg.demolab.com?font=Fira+Code&weight=500&size=20&duration=3200&pause=900&color=E0A23C&center=true&vCenter=true&width=820&height=42&lines=%E5%8E%8B%E7%BC%A9%E4%B9%8B%E5%90%8E%EF%BC%8C%E4%BD%A0%E9%92%89%E4%BD%8F%E7%9A%84%E7%BA%A6%E6%9D%9F%E8%BF%98%E5%9C%A8%E5%90%97%EF%BC%9F;pin%20%E5%89%8D%E7%95%99%E5%AD%98%EF%BC%8C%E5%8E%8B%E7%BC%A9%E5%90%8E%E9%80%90%E6%9D%A1%E7%BB%93%E7%AE%97;%E8%A2%AB%E6%91%98%E8%A6%81%E5%90%9E%E6%8E%89%E7%9A%84%E9%82%A3%E6%9D%A1%EF%BC%8C%E6%A0%87%E6%88%90%20laundered%20span" alt="">
</p>

> 长会话被自动压缩后，你钉住的约束可能已经不在上下文里，而且没有任何告警。spanpin 在压缩前留存清单，压缩后逐条核对，把被摘要吞掉的那条标成 **laundered span**，并给出证据。

v0.2 只做两件事：`doctor` 判断这份 transcript 有没有可读的压缩前后对；`audit` 对每条 pin 给出 survived / paraphrased / laundered。回灌（`reinject`）与 HTML 报告属于 v0.3 的 m3，本版本会明确说明未实现，不会假装可用。

## 1 · 为什么需要它

把任务交给 Claude Code 跑上几个小时，你会在中途补一句「迁移只用 `pnpm db:migrate`，不要手写 SQL」，或者「不要动 public API 签名」。会话变长后，auto compaction 或 idle compaction 会用一段摘要替换上下文。摘要读起来逻辑完整，但它不会告诉你哪条约束没有进去。你通常要等到几小时后 agent 又开始手写 SQL，才意识到那条约束已经不在。

临时办法有三种：重述一遍、提前写进 `CLAUDE.md`、手动 `/compact` 时加 focus hint。`CLAUDE.md` 确实按构造存活，但会话中途的纠正、刚拍板的取舍、还没解决的开放问题，来不及写进去；focus hint 只对手动压缩生效，而且没有人验证结果。agent 运行时只保证会话继续，不保证你的约束继续。

spanpin 不压缩、不总结、不调用模型。它只维护一条可核对的账：压缩前的 pre 状态、压缩后的 summary、每条 pin 的判定与证据。

它与 Agent Memory 类工具不冲突：那类工具把整段会话压缩后注入未来会话，单位是 session；spanpin 只审计单个压缩边界，单位是 boundary。

## 2 · 核心原语：compaction-retention-manifest

一份在压缩前就存在、压缩后逐条结算的留存契约，落在 `.spanpin/manifest.yaml`：

```yaml
version: 1
pins:
  - id: pin_e2d3
    text: "迁移只用 pnpm db:migrate，不要手写 SQL"
    norm_sha: "e2d33eb6…"
    mode: reinject          # pin = 每轮常驻（v0.3）；reinject = 丢失时回灌（v0.3）
    source: { session: "8f3c1d2e…", turn: "1a000004…", ts: "2026-11-01T09:01:10.000Z" }
boundaries:
  - session: "8f3c1d2e…"
    uuid: "1a00000d…"
    at: "2026-11-01T09:40:00.000Z"
    pre: ".spanpin/runs/8f3c1d2e…/pre-001.json"
    trigger: auto
    post_summary: "4d0e38e0…"
    verdicts:
      - { pin: pin_e2d3, status: survived, evidence: "迁移只用 pnpm db:migrate，不要手写 SQL。" }
      - { pin: pin_a83c, status: laundered, evidence: "no matching span in post state" }
```

判定是三值，不是布尔：

| 状态 | 含义 | 你该做什么 |
| --- | --- | --- |
| `survived` | 规范化后的 pin 文本仍原样出现在 post 状态里 | 不用管 |
| `paraphrased` | 措辞被改写，内容 token 召回率 ≥ 0.75 | 检查可执行细节是否还在，必要时重述 |
| `laundered` | 摘要吞掉了它，post 里找不到对应片段 | 用证据片段把约束贴回上下文 |

`paraphrased` 单独成态，是为了避免把「改写」误报成「存活」：`pnpm db:migrate` 变成「用迁移命令」时，措辞还在，可执行细节已经丢了。

## 3 · 它怎么工作

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/process-dark.svg">
    <img src="./assets/process-light.svg" alt="spanpin 生命周期：pin、PreCompact 快照、压缩、三分支审计、v0.3 回灌" width="820">
  </picture>
</p>

1. `pin` 把一条约束写进 manifest，规范化为 sha256 指纹；同一条重复 pin 会被去重。
2. PreCompact hook 在压缩前把当前上下文写成 `.spanpin/runs/<session>/pre-NNN.json`。hook 的 stdout 必须为空，否则会被 Claude Code 当成 `newCustomInstructions`。
3. harness 执行压缩，用 summary 替换上下文。spanpin 不参与、不修改这一步。
4. `audit` 读取最近一个 `compact_boundary` 和紧随其后的 summary，对每条 pin 做确定性判定，并把 verdict 写回 manifest。
5. `reinject` 会在 v0.3 把丢失的约束送回下一轮；本版本只打印说明并退出。

架构上只有一个 Node 进程，没有 daemon、没有服务端，`.spanpin/` 是唯一状态：

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/architecture-dark.svg">
    <img src="./assets/architecture-light.svg" alt="spanpin 架构：transcript reader、boundary detector、pin store、presence auditor、report panel" width="820">
  </picture>
</p>

| 模块 | 位置 | 职责 |
| --- | --- | --- |
| Transcript reader | `src/transcript/reader.ts` | JSONL → `Span[]`；展平 `message.content`，区分人类输入与工具结果 |
| Boundary detector | `src/transcript/boundary.ts` | 只认 `type:"system"` / `subtype:"compact_boundary"`；配对 summary；缺失时返回空 |
| Pin store | `src/manifest/pins.ts` | manifest 读写、文本归一化、`norm_sha`、原子写入 |
| Presence auditor | `src/audit/presence.ts` | 规范化包含 → token 召回 ≥ 0.75 → laundered |
| Hook installer | `src/hooks/install.ts` | 按 key 合并 `settings.json`，只追加，不覆盖 |
| Hook channel | `src/hooks/channel.ts` | 解析 PreCompact stdin，静默写快照 |
| Panel | `src/report/panel.ts` | 终端 pre/post 面板与 doctor 事实清单 |

边界检测不做推断。没有 `compact_boundary` 记录就是 NO-GO，正常会话不会被当成「压缩后样本」放行。

## 4 · 10 分钟快速开始

需要 Node 22+、git、macOS 或 Linux（Windows 走 WSL）。仓库自带一份**合成**压缩样本，所以不用先跑真实长会话就能看到完整结果。

```bash
git clone https://github.com/SuperMarioYL/spanpin.git
cd spanpin
npm ci
npm run build

# 1. 载入合成 pre 快照（真实使用中由 PreCompact hook 写入）
mkdir -p .spanpin/runs/8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f
cp examples/synthetic-compacted-snapshot.json \
  .spanpin/runs/8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f/pre-001.json

# 2. 读压缩边界，判断有没有可读的 pre/post 对
node dist/cli.js doctor \
  --transcript examples/synthetic-compacted-session.jsonl \
  --project . --no-color

# 3. 安装 PreCompact 快照 hook（只写项目级配置）
node dist/cli.js init --scope project

# 4. 钉住三条约束
node dist/cli.js pin "迁移只用 pnpm db:migrate，不要手写 SQL"
node dist/cli.js pin "删除数据前必须先确认备份"
node dist/cli.js pin "所有时间戳统一用 UTC，不要用本地时区"

# 5. 逐条结算；有 laundered 时退出码为 1
node dist/cli.js audit \
  --transcript examples/synthetic-compacted-session.jsonl \
  --project . --no-color
```

预期输出的最后三行：

```text
  ✓ survived    pin_e2d3   迁移只用 pnpm db:migrate，不要手写 SQL
  ✓ survived    pin_9b06   删除数据前必须先确认备份
  ✗ laundered   pin_a83c   所有时间戳统一用 UTC，不要用本地时区

  2 survived · 0 paraphrased · 1 laundered
  exit 1 laundered spans found — these constraints are no longer in context
```

`examples/synthetic-compacted-session.jsonl` 是合成样本，会话与时间线都是构造的。`examples/synthetic-compacted-snapshot.json` 是对应的合成 pre 快照（`captured_at` 早于边界），用来代替真实会话里由 PreCompact hook 写下的文件。它们只用来演示管线，不代表真实压缩行为。

`audit` 只接受**边界之前**的 PreCompact 快照作为 pre 状态。没有快照、快照晚于边界、或边界时间不可解析时，它一律 fail closed（退出码 3），不会从 transcript 事后拼出 pre 状态。

在真实项目里使用时：

```bash
npm link                 # 之后可以直接用 spanpin
spanpin init             # 默认同时写 user 与 project 两级 settings
# 照常跑长会话，中途 spanpin pin "..." 或 spanpin pin --last
# 触发 /compact 或等自动压缩
spanpin audit
```

`init` 会把 hook 命令写成当前 `node` 与 `dist/cli.js` 的绝对路径。如果你移动了仓库或重新构建到别的目录，重新跑一次 `spanpin init`：它会识别自己写入的 PreCompact 命令并更新为当前路径，不会重复追加，也不会动你的其他 hook。

## 5 · 演示

<p align="center">
  <img src="./assets/demo.gif" alt="spanpin 终端演示：doctor 判 GO，pin 三条约束，audit 得到 2 survived / 0 paraphrased / 1 laundered" width="860">
</p>

29 秒，单窗口，输入是仓库里的合成样本与合成 pre 快照：`doctor` 先判 GO 并显示 snapshot 命中，随后三条 pin，最后 `audit` 从该快照结算出 2 survived / 0 paraphrased / 1 laundered，退出码 1。录制脚本在 [`assets/demo.tape`](./assets/demo.tape)，可用 `vhs assets/demo.tape` 重录。

原始命令、完整输出、实现版本与限制都记录在 [`docs/demo-results.json`](./docs/demo-results.json)。v0.3 录制会把 `reinject` 与 `report --html` 接在后面；本版本的 GIF 不包含这两个步骤。

## 6 · 命令与退出码

| 命令 | 作用 | 状态 |
| --- | --- | --- |
| `spanpin doctor` | 读最新 transcript，输出边界、pre/post、summary、pin 定位情况与 GO / NO-GO | v0.1 |
| `spanpin init` | 安装 PreCompact 快照 hook，按 key 合并，幂等 | v0.1 |
| `spanpin pin <text>` | 声明一条约束，写入 manifest | v0.1 |
| `spanpin pin --last` | 把 transcript 最后一条人类输入收进 manifest | v0.1 |
| `spanpin audit` | 对最近边界做三分支判定，打印 pre/post 面板 | v0.1 |
| `spanpin reinject` | 打印或注入丢失约束 | v0.3（m3） |
| `spanpin report --html` | 生成自包含 HTML 报告 | v0.3（m3） |
| `spanpin hook precompact` | 内部 hook 入口，读 stdin，静默写快照 | 内部 |

常用参数：`--transcript <path>`、`--session <id>`、`--project <dir>`、`--claude-dir <dir>`、`--json`、`--no-color`。`init` 额外支持 `--scope user|project|both` 与 `--dry-run`；`pin` 支持 `--mode reinject|pin`。

退出码是给脚本用的：

| 退出码 | 含义 |
| --- | --- |
| `0` | 所有被评估的 pin 都有结论（可能有 paraphrased） |
| `1` | 存在 laundered，或 `doctor` 判 NO-GO |
| `2` | 用法 / 配置错误（含未知命令、未知参数、无参数），或调用了 v0.3 命令 |
| `3` | fail closed：没有边界记录、边界后没有可读 summary，或没有边界前可用的 pre 快照 |

`audit --json` 输出可以直接接 jq：

```json
{
  "session": "8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f",
  "boundary": { "at": "2026-11-01T09:40:00.000Z", "trigger": "auto" },
  "pre": {
    "source": "snapshot",
    "path": ".spanpin/runs/8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f/pre-001.json",
    "span_count": 12
  },
  "post": { "chars": 142, "summary_sha": "4d0e38e0…" },
  "counts": { "survived": 2, "paraphrased": 0, "laundered": 1, "skipped": 0 },
  "exit_code": 1
}
```

## 7 · 判定规则

判定全程确定性，不调用模型，不依赖网络：

1. **归一化**：NFKC、转小写、去掉标点/空白，保留字母与数字。`pnpm db:migrate` 与 `pnpm db migrate` 视为同一段文本。
2. **`survived`**：归一化后的 pin 是 post 文本的连续子串；纯 ASCII 的 pin 还要求词边界，避免 `utc` 命中 `utcx`。词边界只对 ASCII 字符生效，所以 `用utc记录` 仍算命中。
3. **token 召回**：英文按单词切分，中文按字符 bigram 切分；召回率 = 命中 token / pin token。阈值 `0.75`。
4. **`paraphrased`**：不在 post 中原样出现，但召回率 ≥ 0.75。
5. **`laundered`**：召回率 < 0.75。证据优先给最接近的 post 句子；重叠太少时明确写 `no matching span in post state`。

如果某条 pin 在 pre 状态里根本不存在（比如它是为别的会话声明的），audit 会标成 `skipped`，而不是误判成 laundered。pre 状态只取边界之前最近一次 PreCompact 快照；没有快照、快照晚于边界、或边界时间不可解析时，audit 一律以退出码 3 fail closed，不会从 transcript 事后重建 pre 状态。

这意味着阈值是公开的、可复现的，也意味着它会误判：大幅改写的约束可能落进 `paraphrased`，短文本也可能产生偶然重叠。v0.2 不用 LLM 掩盖这个问题。

## 8 · 配置与本地状态

`spanpin init` 只做追加式合并，不改其他 key：

```json
{
  "hooks": {
    "PreCompact": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "\"/usr/local/bin/node\" \"/path/to/spanpin/dist/cli.js\" hook precompact"
          }
        ]
      }
    ]
  }
}
```

- `--scope user` 写 `~/.claude/settings.json`；`--scope project` 写 `<project>/.claude/settings.json`；默认两级都写。
- 已存在任何包含 `hook precompact` 的命令时不会重复添加；重复执行 `init` 是幂等的。
- 遇到非法 JSON 或形状不对的 `hooks` 值时直接报错退出，不会覆盖用户配置。
- `CLAUDE_CONFIG_DIR` 可以覆盖 `~/.claude`；`SPANPIN_PROJECT` 可以覆盖默认项目目录。
- manifest 在 `.spanpin/manifest.yaml`，快照在 `.spanpin/runs/<session>/pre-NNN.json`，写入权限为 `0600`；建议把 `.spanpin/` 加进项目的 `.gitignore`。
- PreCompact handler 永远静默、永远退出 0。快照失败不会阻塞压缩；失败会在下一次 `spanpin doctor` 里以 `snapshot missing` 的形式暴露。

## 9 · 集成范围

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/integrations-dark.svg">
    <img src="./assets/integrations-light.svg" alt="spanpin 集成：Claude Code JSONL、PreCompact hook、manifest、快照、终端面板、JSON；HTML 报告与 UserPromptSubmit 为 v0.3" width="820">
  </picture>
</p>

v0.2 只读 Claude Code 的 transcript JSONL，以及它的 PreCompact hook 输入。字段形状以真实 transcript 为准：`uuid` / `timestamp` / `parentUuid` / `sessionId` 在顶层，`role` / `text` 在 `message.content` 里；user 是字符串或 block 数组，assistant 是 block 数组。

国内模型通过 Anthropic 兼容端点驱动 Claude Code（例如智谱 GLM Coding Plan、Moonshot Kimi、阿里云百炼 Qwen3-Coder）时，最终落盘的仍是同一种 transcript，因此同一套审计适用。v0.2 没有针对这些端点单独做兼容测试，也不对它们的计费或压缩阈值作任何承诺。

明确不做：

- Codex 与 OpenAI Responses：记录形状不同（`type:"compacted"`、`replacement_history`），Responses 的压缩后状态还是不可读的加密项，需要独立适配器。
- 修改 harness 的压缩器、prompt 或二进制；spanpin 不声称修复 laundering，只做发现与（v0.3）回灌。
- 没装 hook 之前已经发生的历史压缩：没有 pre 快照，不做事后重建。
- 多 agent / teammate 会话的合并审计；v0.2 只认单会话 transcript。
- 语义嵌入、向量库、跨会话长期记忆、Web UI、账号体系、Windows 原生运行。

## 10 · 验证状态与局限

这一版实现完成的是 **m1（doctor）+ m2（init / pin / audit）**，但 m1 的研究门还没有关闭：

- 本机 244 份 Claude Code transcript、17,001 条 JSONL 记录中，真实 `compact_boundary` 记录为 0，真实 summary 记录也是 0。所以仓库里的演示只能使用合成样本。
- 计划要求的两条「带日期的用户丢失报告」与五次访谈尚未收集；在拿到至少一份真实 auto-compaction 的可读 pre/post 对之前，不应把 `audit` 的判定当作生产结论。
- 完整证据、缺口与复现命令记录在 [`docs/validation.md`](./docs/validation.md)。

其他限制：

- `paraphrased` 是风险提示，不是证明；阈值 0.75 是固定值，没有按领域调参。
- 短 pin 或高度模板化的句子可能产生偶然的 token 重叠。
- `reinject` 与 `report --html` 是 v0.3 的 m3，本版本调用会以退出码 2 说明未实现。
- 只保证 macOS 与 Linux；Windows 请走 WSL。

## 11 · Roadmap

| 版本 | 内容 | 状态 |
| --- | --- | --- |
| v0.1.0 | `doctor`、`init`、`pin`、`audit`、manifest、PreCompact 快照、三分支面板、JSON 输出 | 已发布 |
| v0.2.0 | 审计正确性修复：ASCII pin 紧贴中文的定位、英文证据片段、无 uuid 边界去重、不可用快照一律 fail closed | 当前 |
| v0.3.0 | `reinject` 与 UserPromptSubmit 自动注入、自包含 HTML 报告、m3 演示重录 | 计划 |
| v0.4.0 | 真实样本校准、误判率公开、更多 harness 适配器评估 | 计划 |

v0.2 免费、开源、MIT，没有账号、没有托管服务、没有付费墙。

## License

MIT。见 [`LICENSE`](./LICENSE)。

<p align="center"><sub><a href="./LICENSE">MIT</a> © 2026 SuperMarioYL</sub></p>
