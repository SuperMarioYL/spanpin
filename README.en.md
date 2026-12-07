**English** | [简体中文](./README.md)

# spanpin

A compaction retention audit for long Claude Code sessions.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/hero-dark.svg">
    <img src="./assets/hero-light.svg" alt="spanpin: pin constraints before compaction, then audit each one as survived, paraphrased or laundered" width="900">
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
  <img src="https://readme-typing-svg.demolab.com?font=Fira+Code&weight=500&size=20&duration=3200&pause=900&color=E0A23C&center=true&vCenter=true&width=820&height=42&lines=Did%20your%20pinned%20constraint%20survive%20compaction%3F;Snapshot%20before.%20Audit%20after.%20Name%20what%20dropped.;survived%20%2F%20paraphrased%20%2F%20laundered" alt="">
</p>

> After an automatic compaction, the constraint you pinned may no longer be in context — and nothing tells you. spanpin keeps a retention list before compaction, checks every item afterwards, and labels the ones the summary swallowed as **laundered spans**, with evidence.

This release does exactly two things: `doctor` tells you whether a transcript has a readable pre/post pair, and `audit` returns survived / paraphrased / laundered for every pin. Re-injection (`reinject`) and the HTML report belong to the v0.3 milestone (m3); this build says so explicitly instead of pretending they work.

## 1 · Why it exists

Six hours into a task, you tell Claude Code: "use `pnpm db:migrate`, never hand-write SQL", or "don't touch the public API signature". As the session grows, auto or idle compaction replaces the context with a summary. The summary reads coherently. It does not tell you which instruction failed to make it in. You usually find out hours later, when the agent starts hand-writing SQL again.

There are three workarounds: restate the rule, write it into `CLAUDE.md` in advance, or add a focus hint to a manual `/compact`. `CLAUDE.md` does survive by construction, but it cannot hold a mid-session correction, a decision you just made, or an open question. The focus hint only applies to manual compaction and nobody verifies the result. The agent runtime guarantees that the session continues, not that your constraints do.

spanpin does not compress, summarize, or call a model. It keeps a checkable ledger: the pre-compaction state, the post-compaction summary, and a verdict plus evidence for every pin.

It does not compete with Agent Memory tools. Those compress a whole session and inject it into future sessions; their unit is the session. spanpin audits one compaction boundary at a time; its unit is the boundary.

## 2 · The core primitive: compaction-retention-manifest

A retention contract that exists before compaction and is settled item by item afterwards, stored in `.spanpin/manifest.yaml`:

```yaml
version: 1
pins:
  - id: pin_e2d3
    text: "迁移只用 pnpm db:migrate，不要手写 SQL"
    norm_sha: "e2d33eb6…"
    mode: reinject          # pin = resident every turn (v0.3); reinject = inject on loss (v0.3)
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

The verdict is three-valued, not boolean:

| State | Meaning | What to do |
| --- | --- | --- |
| `survived` | The normalized pin is still present verbatim in the post state | Nothing |
| `paraphrased` | The wording changed; content-token recall is ≥ 0.75 | Check whether the executable detail survived; restate if needed |
| `laundered` | The summary absorbed it; no corresponding span exists in the post state | Paste the constraint back using the evidence excerpt |

`paraphrased` exists so a rewrite is never reported as survival. When `pnpm db:migrate` becomes "use the migration command", the wording is still there but the executable detail is gone.

## 3 · How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/process-dark.svg">
    <img src="./assets/process-light.svg" alt="spanpin lifecycle: pin, PreCompact snapshot, compaction, three-way audit, v0.3 re-injection" width="820">
  </picture>
</p>

1. `pin` writes a constraint into the manifest, normalized to a sha256 fingerprint. Pinning the same constraint twice is deduplicated.
2. The PreCompact hook writes the current context to `.spanpin/runs/<session>/pre-NNN.json` before compaction. The hook's stdout must stay empty, or Claude Code treats it as `newCustomInstructions`.
3. The harness compacts and replaces the context with a summary. spanpin does not take part in or modify this step.
4. `audit` reads the latest `compact_boundary` and the summary immediately after it, judges every pin deterministically, and records the verdicts in the manifest.
5. `reinject` will return lost constraints to the next prompt in v0.3. This build prints a notice and exits.

One Node process, no daemon, no server. `.spanpin/` is the only state:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/architecture-dark.svg">
    <img src="./assets/architecture-light.svg" alt="spanpin architecture: transcript reader, boundary detector, pin store, presence auditor, report panel" width="820">
  </picture>
</p>

| Module | Location | Responsibility |
| --- | --- | --- |
| Transcript reader | `src/transcript/reader.ts` | JSONL → `Span[]`; flattens `message.content` and separates human input from tool results |
| Boundary detector | `src/transcript/boundary.ts` | Accepts only `type:"system"` / `subtype:"compact_boundary"`; pairs the summary; returns nothing when absent |
| Pin store | `src/manifest/pins.ts` | Manifest read/write, text normalization, `norm_sha`, atomic writes |
| Presence auditor | `src/audit/presence.ts` | Normalized containment → token recall ≥ 0.75 → laundered |
| Hook installer | `src/hooks/install.ts` | Merges into `settings.json` by key; appends only |
| Hook channel | `src/hooks/channel.ts` | Parses PreCompact stdin and writes a silent snapshot |
| Panel | `src/report/panel.ts` | Terminal pre/post panel and doctor fact list |

Boundary detection never infers. Without a `compact_boundary` record the answer is NO-GO; an ordinary session is not passed off as a compacted sample.

## 4 · Ten-minute quick start

Requires Node 22+, git, and macOS or Linux (Windows via WSL). The repository ships a **synthetic** compacted transcript, so you can see the full result without running a real long session first.

```bash
git clone https://github.com/SuperMarioYL/spanpin.git
cd spanpin
npm ci
npm run build

# 1. Load the synthetic pre snapshot (normally written by the PreCompact hook)
mkdir -p .spanpin/runs/8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f
cp examples/synthetic-compacted-snapshot.json \
  .spanpin/runs/8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f/pre-001.json

# 2. Read the boundary and decide whether a readable pre/post pair exists
node dist/cli.js doctor \
  --transcript examples/synthetic-compacted-session.jsonl \
  --project . --no-color

# 3. Install the PreCompact snapshot hook (project settings only)
node dist/cli.js init --scope project

# 4. Pin three constraints
node dist/cli.js pin "迁移只用 pnpm db:migrate，不要手写 SQL"
node dist/cli.js pin "删除数据前必须先确认备份"
node dist/cli.js pin "所有时间戳统一用 UTC，不要用本地时区"

# 5. Settle every pin; exit code is 1 when something is laundered
node dist/cli.js audit \
  --transcript examples/synthetic-compacted-session.jsonl \
  --project . --no-color
```

The last lines of the expected output:

```text
  ✓ survived    pin_e2d3   迁移只用 pnpm db:migrate，不要手写 SQL
  ✓ survived    pin_9b06   删除数据前必须先确认备份
  ✗ laundered   pin_a83c   所有时间戳统一用 UTC，不要用本地时区

  2 survived · 0 paraphrased · 1 laundered
  exit 1 laundered spans found — these constraints are no longer in context
```

`examples/synthetic-compacted-session.jsonl` is synthetic: the conversation and timeline are constructed. `examples/synthetic-compacted-snapshot.json` is the matching synthetic pre snapshot (`captured_at` before the boundary); it stands in for the file the PreCompact hook writes in a real session. Both demonstrate the pipeline, not real compaction behaviour.

`audit` only accepts a PreCompact snapshot taken **before** the boundary as the pre state. Without a snapshot, when the snapshot postdates the boundary, or when the boundary time is unparseable, it fails closed (exit code 3) and never reconstructs the pre state from the transcript.

Against a real project:

```bash
npm link                 # makes the spanpin binary available
spanpin init             # writes both user and project settings by default
# work normally, pin mid-session with spanpin pin "..." or spanpin pin --last
# trigger /compact or wait for automatic compaction
spanpin audit
```

`init` records absolute paths for the current `node` and `dist/cli.js`. If you move the repository or rebuild elsewhere, run `spanpin init` again: it recognizes the PreCompact command it wrote, updates it to the current path, does not append a duplicate, and leaves your other hooks alone.

## 5 · Demo

<p align="center">
  <img src="./assets/demo.gif" alt="spanpin terminal demo: doctor returns GO, three pins are declared, audit reports 2 survived, 0 paraphrased and 1 laundered" width="860">
</p>

29 seconds, one window, using the bundled synthetic sample and synthetic pre snapshot: `doctor` returns GO with a snapshot hit, three pins are declared, then `audit` settles 2 survived / 0 paraphrased / 1 laundered from that snapshot with exit code 1. The recording script is [`assets/demo.tape`](./assets/demo.tape); re-render it with `vhs assets/demo.tape`.

Exact commands, full output, implementation version and limitations are recorded in [`docs/demo-results.json`](./docs/demo-results.json). The v0.3 recording will append `reinject` and `report --html`; this GIF does not include them.

## 6 · Commands and exit codes

| Command | Purpose | Status |
| --- | --- | --- |
| `spanpin doctor` | Read the latest transcript; print boundary, pre/post, summary, pin placement, GO / NO-GO | v0.1 |
| `spanpin init` | Install the PreCompact snapshot hook; key-wise merge; idempotent | v0.1 |
| `spanpin pin <text>` | Declare a constraint in the manifest | v0.1 |
| `spanpin pin --last` | Capture the last human turn from the transcript | v0.1 |
| `spanpin audit` | Three-way judgment at the latest boundary; print the pre/post panel | v0.1 |
| `spanpin reinject` | Print or inject lost constraints | v0.3 (m3) |
| `spanpin report --html` | Generate a self-contained HTML report | v0.3 (m3) |
| `spanpin hook precompact` | Internal hook entry; reads stdin, writes a silent snapshot | internal |

Common options: `--transcript <path>`, `--session <id>`, `--project <dir>`, `--claude-dir <dir>`, `--json`, `--no-color`. `init` also accepts `--scope user|project|both` and `--dry-run`; `pin` accepts `--mode reinject|pin`.

Exit codes are script-friendly:

| Exit code | Meaning |
| --- | --- |
| `0` | Every evaluated pin has a verdict (paraphrased allowed) |
| `1` | At least one laundered pin, or `doctor` returned NO-GO |
| `2` | Usage/configuration error (including unknown command, unknown option, and no arguments), or a v0.3 command was called |
| `3` | Fail closed: no boundary record, no readable summary after it, or no usable pre-boundary snapshot |

`audit --json` pipes straight into jq:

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

## 7 · Judgment rules

Everything is deterministic. No model, no network:

1. **Normalize**: NFKC, lowercase, strip punctuation and whitespace, keep letters and digits. `pnpm db:migrate` and `pnpm db migrate` are the same text.
2. **`survived`**: the normalized pin is a contiguous substring of the post text. ASCII-only pins also require token boundaries, so `utc` does not match inside `utcx`. Token boundaries only apply against ASCII characters, so `用utc记录` still matches.
3. **Token recall**: Latin words and CJK character bigrams; recall = matched tokens / pin tokens. Threshold: `0.75`.
4. **`paraphrased`**: not present verbatim, but recall ≥ 0.75.
5. **`laundered`**: recall < 0.75. Evidence prefers the closest post sentence; when overlap is too thin it says `no matching span in post state`.

If a pin was never in the pre state — for example, it was declared for another session — audit marks it `skipped` instead of calling it laundered. The pre state is only the latest PreCompact snapshot at or before the boundary; without one, when the snapshot postdates the boundary, or when the boundary time is unparseable, audit fails closed with exit code 3 and never reconstructs the pre state from the transcript.

The threshold is public and reproducible, which also means it can be wrong: a heavy rewrite can land in `paraphrased`, and short text can produce accidental overlap. v0.1 does not hide that behind an LLM.

## 8 · Configuration and local state

`spanpin init` merges by appending and leaves other keys alone:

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

- `--scope user` writes `~/.claude/settings.json`; `--scope project` writes `<project>/.claude/settings.json`; the default is both.
- If any command already contains `hook precompact`, nothing is appended; `init` is idempotent.
- Invalid JSON or a `hooks` value of the wrong shape is a hard error. spanpin never overwrites your settings.
- `CLAUDE_CONFIG_DIR` overrides `~/.claude`; `SPANPIN_PROJECT` overrides the default project directory.
- The manifest lives in `.spanpin/manifest.yaml`; snapshots in `.spanpin/runs/<session>/pre-NNN.json`, written with mode `0600`. Add `.spanpin/` to your project `.gitignore`.
- The PreCompact handler is always silent and always exits 0. A failed snapshot cannot block compaction; it shows up as `snapshot missing` in the next `spanpin doctor`.

## 9 · Integration scope

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/integrations-dark.svg">
    <img src="./assets/integrations-light.svg" alt="spanpin integrations: Claude Code JSONL, PreCompact hook, manifest, snapshots, terminal panel, JSON; HTML report and UserPromptSubmit are v0.2" width="820">
  </picture>
</p>

v0.2 reads Claude Code transcript JSONL and its PreCompact hook input, matching the real record shape: `uuid` / `timestamp` / `parentUuid` / `sessionId` at the top level, `role` / `text` inside `message.content`; user content is a string or a block array, assistant content is a block array.

Chinese models driven through Anthropic-compatible endpoints — Zhipu GLM Coding Plan, Moonshot Kimi, Alibaba Cloud Bailian Qwen3-Coder — still produce the same transcript, so the same audit applies. v0.2 has not been tested separately against those endpoints and makes no claims about their billing or compaction thresholds.

Explicitly out of scope:

- Codex and OpenAI Responses: different record shapes (`type:"compacted"`, `replacement_history`), and Responses returns an opaque encrypted compaction item. They need separate adapters.
- Modifying the harness compactor, prompt, or binary. spanpin does not claim to fix laundering; it detects it and (in v0.3) re-injects.
- Reconstructing compactions that happened before the hook was installed. There is no pre snapshot, so there is no honest post-hoc rebuild.
- Merged audits for multi-agent or teammate sessions. v0.2 reads a single-session transcript.
- Semantic embeddings, vector stores, cross-session memory, a web UI, accounts, or native Windows support.

## 10 · Validation status and limitations

This build implements **m1 (doctor) + m2 (init / pin / audit)**, but the m1 research gate is still open:

- Across 244 local Claude Code transcripts and 17,001 JSONL records, there were zero real `compact_boundary` records and zero real summary records. That is why the bundled demo is synthetic.
- The plan's two dated user loss reports and five interviews have not been collected. Until at least one real auto-compaction pre/post pair is captured, `audit` verdicts should not be treated as production conclusions.
- The full evidence, gaps and reproduction commands are in [`docs/validation.md`](./docs/validation.md).

Other limitations:

- `paraphrased` is a warning, not proof. The 0.75 threshold is fixed and not tuned per domain.
- Short pins or highly templated sentences can produce accidental token overlap.
- `reinject` and `report --html` are v0.3 (m3); calling them exits with code 2 and an explanation.
- Only macOS and Linux are supported. Use WSL on Windows.

## 11 · Roadmap

| Version | Content | Status |
| --- | --- | --- |
| v0.1.0 | `doctor`, `init`, `pin`, `audit`, manifest, PreCompact snapshots, three-way panel, JSON output | Released |
| v0.2.0 | Audit-correctness fixes: ASCII pins next to CJK, English evidence excerpts, uuid-less boundary identity, unusable snapshots fail closed | Current |
| v0.3.0 | `reinject` + UserPromptSubmit injection, self-contained HTML report, m3 demo re-record | Planned |
| v0.4.0 | Calibration on real samples, published error rate, evaluation of more harness adapters | Planned |

v0.2 is free, open source and MIT-licensed: no account, no hosted service, no paywall.

## License

MIT. See [`LICENSE`](./LICENSE).

<p align="center"><sub><a href="./LICENSE">MIT</a> © 2026 SuperMarioYL</sub></p>
