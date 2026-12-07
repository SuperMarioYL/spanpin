# 验证记录 — m1 门

> 状态：**技术实现完成，研究门未关闭**
> 最后更新：2026-11-02
> 适用范围：spanpin v0.2.0，m1（doctor）+ m2（init / pin / audit）

## 1. m1 的验收标准

按计划，m1 不是“代码能跑”就算通过，需要同时满足：

1. `spanpin doctor` 能读出最新 Claude Code 会话的 transcript 路径、span 数、最近压缩边界时间、pre 快照是否存在、summary 是否可读、pin 能否在 pre 中定位。
2. 拿到至少一份**真实 auto-compaction** 的可读 pre/post 对。
3. 边界记录缺失时必须判 NO-GO，不能推断放行。
4. 收集 2 条带日期的“约束被压缩丢掉”的外部用户报告。
5. 完成 5 次访谈；若少于 2 人能说出具体丢失的约束，m1 判 FAIL。

第 1、3 条已由实现和测试覆盖；第 2、4、5 条需要真实会话与真实用户，截至本文件更新时**尚未取得**。

## 2. 已收集的证据（带日期）

| 日期 | 来源 | 说明了什么 | 能证明什么 / 不能证明什么 |
| --- | --- | --- | --- |
| 2026-10-20 | Claude Code changelog v2.1.305 | 修复“压缩被迫舍弃最旧消息时没有告知会话” | 厂商承认静默丢弃存在；不是用户自己的约束丢失报告 |
| 2026-10-30 | Claude Code changelog v2.1.314 | idle compaction 扩展到 VS Code / Desktop，200K+ token 的闲置会话也会被压缩 | 压缩正在变成无人值守行为；仍不是用户损失报告 |
| 2026-10-21 | arXiv 2610.29869《Compaction Laundering》 | 压缩是真实的信任边界；扁平化 harness 会破坏消息来源 | 机制证据；Claude Code 不在其测试的 9 个 harness 中，不能直接外推 |
| 2026-11-02 | 本机 Claude Code transcript 扫描 | 244 份 transcript、17,001 条 JSONL 记录、0 条真实 `compact_boundary`、0 条 summary 记录、0 条解析失败 | 真实样本缺失，fail closed 行为有现实依据 |
| 2026-11-02 | CLI 端到端运行 | 对合成压缩样本 `doctor` 判 GO；对真实 transcript 判 NO-GO；`audit` 输出 2 survived / 0 paraphrased / 1 laundered，退出码 1 | 实现路径可用；判定质量仍需真实样本检验 |

> 说明：本机扫描中曾出现一次 `compact_boundary` 字符串命中，但它位于某个 subagent 的 tool_result 里，是一段被打包进 transcript 的源码文本，不是真正的压缩边界记录。

## 3. 仍然缺失的两类证据（硬门）

### 3.1 两条带日期的用户丢失报告

| # | 日期 | 来源 / 链接 | 具体丢失的约束、纠正或未决问题 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | — | 待填（issue / 论坛 / 私信） | 待填 | **未收集** |
| 2 | — | 待填 | 待填 | **未收集** |

填写标准：必须能指出**具体是哪条约束**在压缩后消失，而不只是“感觉上下文丢了”。只收“有日期、可回链、可复述”的报告；不要用论文标题或 changelog 条目充数，也不要编造引用。

### 3.2 五次访谈

| # | 受访者类型 | 在会话中途说过、但没写进 CLAUDE.md / AGENTS.md 的约束 | 压缩后是否消失 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | 长会话 Claude Code 用户 | 待填 | 待填 | **未执行** |
| 2 | 长会话 Claude Code 用户 | 待填 | 待填 | **未执行** |
| 3 | 平台 / 基础设施工程师 | 待填 | 待填 | **未执行** |
| 4 | 使用 Anthropic 兼容端点的国产模型用户 | 待填 | 待填 | **未执行** |
| 5 | 多 agent / teammate 工作流用户 | 待填 | 待填 | **未执行** |

提问方式：问“最近一次长会话里，你说过哪条约束、纠正或未决问题，是没写进 CLAUDE.md 的？压缩后它还在吗？”——不要泛问“你觉得压缩会不会丢东西”。

判定：5 人中少于 2 人能说出具体丢失项 → 按计划 kill criterion，m1 FAIL，停止进入后续公开宣传。

## 4. 技术验收记录

### 4.1 合成样本（可复现，明确标注 synthetic）

- 输入：`examples/synthetic-compacted-session.jsonl`
- 会话：15 个 span，1 个 `type:"system"` / `subtype:"compact_boundary"`，142 字 summary
- pre 快照：`examples/synthetic-compacted-snapshot.json`，`captured_at` 为 `2026-11-01T09:39:00.000Z`（早于 09:40 边界），12 个 span；audit 只接受这种边界前快照，不做事后重建
- `doctor`：GO，边界时间 `2026-11-01T09:40:00.000Z`，pre snapshot 12 spans，summary 可读
- `pin` × 3 后 `audit`：2 survived、0 paraphrased、1 laundered，退出码 1
- 未提供快照时 `audit`：NO-GO，退出码 3
- 完整命令与原始输出：[`docs/demo-results.json`](./demo-results.json)

### 4.2 真实 transcript（拒绝放行）

- 输入：本机一份 230-span 的真实 Claude Code 会话（不含压缩边界）
- `doctor`：**NO-GO**，原因 `no compact_boundary record in transcript (fail closed; no inference)`
- 结论：没有边界记录时工具不会猜测、不会把普通会话当成压缩后样本。这是设计要求的 fail-closed 行为。

### 4.3 测试

- `npm test`：8 个测试文件、102 个测试全部通过
- 覆盖：transcript 解析、边界检测、summary 配对、manifest 读写与去重、三值判定、token 召回阈值、hook 安装幂等性、符号链接 settings 写入与 `.bak`、PreCompact 快照、边界前快照选择（缺失/不可解析边界时间一律拒绝）、CLI 退出码（含未知命令/参数映射为 2）、JSON 输出、m3 stub 边界

## 5. m1 门结论

- **代码实现**：完成（m1 doctor + m2 init / pin / audit）。
- **研究门**：**未关闭**。真实 pre/post 对 0 份；外部丢失报告 0/2；访谈 0/5。
- 因此本仓库不宣称 m1 已通过产品验收，也不宣称判定准确率。合成样本只证明管线可运行，不证明真实压缩场景下的判定质量。
- 在拿到至少一份真实 auto-compaction 的可读 pre/post 对之前，不应把 `spanpin audit` 的结果当作生产结论使用。

## 6. 复现命令

```bash
npm install
npm run build

# 1. 合成样本的 GO / NO-GO
node dist/cli.js doctor --transcript examples/synthetic-compacted-session.jsonl --project . --no-color

# 2. 声明三条约束
node dist/cli.js pin "迁移只用 pnpm db:migrate，不要手写 SQL"
node dist/cli.js pin "删除数据前必须先确认备份"
node dist/cli.js pin "所有时间戳统一用 UTC，不要用本地时区"

# 3. 载入合成 pre 快照，再对压缩后的 transcript 做三分支判定；有 laundered 时退出码为 1
mkdir -p .spanpin/runs/8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f
cp examples/synthetic-compacted-snapshot.json \
  .spanpin/runs/8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f/pre-001.json
node dist/cli.js audit --transcript examples/synthetic-compacted-session.jsonl --project . --no-color

# 4. 测试
npm test
```

## 7. 下一步（按优先级）

1. 在真实项目里执行 `spanpin init`，跑一次长会话并触发 auto compaction（或 `/compact`）。
2. 确认 `.spanpin/runs/<session>/pre-NNN.json` 落盘，且 `spanpin doctor` 变为 GO。
3. 用真实 pre/post 对校准 `paraphrased` 的阈值与 evidence 片段，记录误判样本。
4. 补齐 2 条带日期的用户报告与 5 次访谈，回填本文件。
5. 只有第 2–4 步完成后，才进入 m3（reinject / HTML report / 30 秒 gif）与公开发布。
