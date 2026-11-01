# spanpin demo — m1 + m2 happy path (doctor / pin / audit)
# Run from the repository root: vhs assets/demo.tape
# The bundled transcript is SYNTHETIC and is labelled as such in the README.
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
Type "rm -rf .spanpin && npm run build > /dev/null"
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
