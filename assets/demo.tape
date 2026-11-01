# spanpin demo — m1 + m2 happy path (doctor / pin / audit)
# Run from the repository root: vhs assets/demo.tape
# The bundled transcript and pre snapshot are SYNTHETIC and labelled as such.
# The snapshot is seeded where the PreCompact hook would write it; audit refuses
# to reconstruct a missing pre state from the transcript.
# v0.2 extends this recording with `spanpin reinject` and `spanpin report --html`.

Output assets/demo.gif

Set Shell "bash"
Set FontSize 14
Set Width 1180
Set Height 700
Set Padding 24
Set TypingSpeed 25ms
Set Theme "Catppuccin Mocha"
Set CursorBlink false

Hide
Type "rm -rf .spanpin && mkdir -p .spanpin/runs/8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f && cp examples/synthetic-compacted-snapshot.json .spanpin/runs/8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f/pre-001.json && npm run build > /dev/null && clear"
Enter
Sleep 3s
Show

Sleep 500ms
Type "node dist/cli.js doctor --transcript examples/synthetic-compacted-session.jsonl --project . --no-color"
Enter
Sleep 4s

Type "node dist/cli.js pin '迁移只用 pnpm db:migrate，不要手写 SQL' --project ."
Enter
Sleep 1200ms

Type "node dist/cli.js pin '删除数据前必须先确认备份' --project ."
Enter
Sleep 1200ms

Type "node dist/cli.js pin '所有时间戳统一用 UTC，不要用本地时区' --project ."
Enter
Sleep 1200ms

Type "node dist/cli.js audit --transcript examples/synthetic-compacted-session.jsonl --project . --no-color"
Enter
Sleep 11s
