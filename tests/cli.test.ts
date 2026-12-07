import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadManifest } from '../src/manifest/pins.js';
import { snapshotDir, writePreCompactSnapshot } from '../src/hooks/channel.js';
import {
  SESSION,
  assistantRecord,
  boundaryRecord,
  createTempDir,
  removeDir,
  runCli,
  summaryRecord,
  userRecord,
  writeJsonl,
} from './helpers.js';

const FIXTURE = fileURLToPath(new URL('../examples/synthetic-compacted-session.jsonl', import.meta.url));

function tempProject(): string {
  return createTempDir();
}

describe('doctor', () => {
  it('returns GO for a transcript with a readable boundary pair', async () => {
    const project = tempProject();
    try {
      const result = await runCli(
        ['doctor', '--transcript', FIXTURE, '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('spanpin doctor');
      expect(result.stdout).toContain('GO');
      expect(result.stdout).toContain('2026-11-01T09:40:00.000Z');
      expect(result.stdout).toContain('transcript · 12 spans');
      expect(result.stdout).toContain('readable');
    } finally {
      removeDir(project);
    }
  });

  it('returns machine-readable facts with --json', async () => {
    const project = tempProject();
    try {
      const result = await runCli(
        ['doctor', '--transcript', FIXTURE, '--project', project, '--json'],
        { cwd: project },
      );
      const facts = JSON.parse(result.stdout) as Record<string, unknown>;
      expect(result.code).toBe(0);
      expect(facts['verdict']).toBe('GO');
      expect(facts['trigger']).toBe('auto');
      expect(facts['preSpanCount']).toBe(12);
      expect(facts['summaryReadable']).toBe(true);
    } finally {
      removeDir(project);
    }
  });

  it('fails closed with NO-GO when the boundary record is missing', async () => {
    const project = tempProject();
    try {
      const transcript = writeJsonl(project, 'plain.jsonl', [
        userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'just a session'),
        assistantRecord({ uuid: 'u2', timestamp: '2026-11-01T09:00:10.000Z' }, 'ok'),
      ]);
      const result = await runCli(
        ['doctor', '--transcript', transcript, '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(result.code).toBe(1);
      expect(result.stdout).toContain('NO-GO');
      expect(result.stdout).toContain('no compact_boundary record');
    } finally {
      removeDir(project);
    }
  });

  it('reports a missing transcript as a usage error', async () => {
    const project = tempProject();
    try {
      const result = await runCli(
        ['doctor', '--transcript', join(project, 'nope.jsonl'), '--project', project],
        { cwd: project },
      );
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('transcript not found');
    } finally {
      removeDir(project);
    }
  });
});

describe('init', () => {
  it('installs the PreCompact hook, preserves settings, and is idempotent', async () => {
    const project = tempProject();
    try {
      const claudeDir = join(project, '.claude-home');
      mkdirSync(join(project, '.claude'), { recursive: true });
      writeFileSync(
        join(project, '.claude', 'settings.json'),
        JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] } }, null, 2),
      );

      const args = [
        'init',
        '--scope',
        'project',
        '--project',
        project,
        '--claude-dir',
        claudeDir,
        '--no-color',
      ];
      const first = await runCli(args, { cwd: project });
      expect(first.code).toBe(0);
      expect(first.stdout).toContain('added');

      const settings = JSON.parse(
        readFileSync(join(project, '.claude', 'settings.json'), 'utf8'),
      ) as Record<string, unknown>;
      expect(settings['permissions']).toEqual({ allow: ['Bash(ls:*)'] });
      const serialized = JSON.stringify(settings);
      expect(serialized).toContain('hook precompact');
      expect(serialized).toContain('/opt/spanpin/dist/cli.js');
      expect(serialized).toContain('/usr/bin/node');

      const second = await runCli(args, { cwd: project });
      expect(second.code).toBe(0);
      expect(second.stdout).toContain('already-present');
    } finally {
      removeDir(project);
    }
  });

  it('writes nothing with --dry-run', async () => {
    const project = tempProject();
    try {
      const result = await runCli(
        [
          'init',
          '--scope',
          'project',
          '--project',
          project,
          '--claude-dir',
          join(project, '.claude-home'),
          '--dry-run',
          '--no-color',
        ],
        { cwd: project },
      );
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('would-add');
      expect(existsSync(join(project, '.claude', 'settings.json'))).toBe(false);
    } finally {
      removeDir(project);
    }
  });

  it('rejects an unknown scope', async () => {
    const project = tempProject();
    try {
      const result = await runCli(
        ['init', '--scope', 'galaxy', '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('--scope must be');
    } finally {
      removeDir(project);
    }
  });
});

describe('pin', () => {
  it('writes a pin to the manifest and deduplicates a repeat', async () => {
    const project = tempProject();
    try {
      const first = await runCli(
        ['pin', '迁移只用 pnpm db:migrate，不要手写 SQL', '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(first.code).toBe(0);
      expect(first.stdout).toContain('pinned pin_');

      const second = await runCli(
        ['pin', '迁移只用   pnpm db:migrate 不要手写 SQL', '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(second.code).toBe(0);
      expect(second.stdout).toContain('already pinned');
      expect(loadManifest(project).pins).toHaveLength(1);
    } finally {
      removeDir(project);
    }
  });

  it('pins the last human turn with --last and skips tool results', async () => {
    const project = tempProject();
    try {
      const result = await runCli(
        [
          'pin',
          '--last',
          '--transcript',
          FIXTURE,
          '--project',
          project,
          '--no-color',
        ],
        { cwd: project },
      );
      expect(result.code).toBe(0);
      const pins = loadManifest(project).pins;
      expect(pins).toHaveLength(1);
      expect(pins[0]!.text).toBe('继续把 orders 表迁移写完，然后跑测试。');
      expect(pins[0]!.source?.session).toBe(SESSION);
      expect(pins[0]!.source?.turn).toBe('1a00000f-0000-4000-8000-00000000000f');
    } finally {
      removeDir(project);
    }
  });

  it('rejects missing text and invalid modes', async () => {
    const project = tempProject();
    try {
      const missing = await runCli(['pin', '--project', project], { cwd: project });
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain('provide pin text');

      const invalid = await runCli(
        ['pin', 'keep me', '--mode', 'sometimes', '--project', project],
        { cwd: project },
      );
      expect(invalid.code).toBe(2);
      expect(invalid.stderr).toContain('--mode must be');
    } finally {
      removeDir(project);
    }
  });
});

describe('audit', () => {
  async function pinThree(project: string): Promise<void> {
    for (const text of [
      '迁移只用 pnpm db:migrate，不要手写 SQL',
      '删除数据前必须先确认备份',
      '所有时间戳统一用 UTC，不要用本地时区',
    ]) {
      const result = await runCli(['pin', text, '--project', project], { cwd: project });
      expect(result.code).toBe(0);
    }
  }

  async function seedSnapshot(project: string): Promise<void> {
    await writePreCompactSnapshot(
      {
        trigger: 'auto',
        customInstructions: null,
        sessionId: SESSION,
        transcriptPath: FIXTURE,
        cwd: project,
      },
      // Captured just before the boundary; the hook sees that boundary as a
      // future/replayed one and snapshots the context that precedes it.
      { projectDir: project, now: new Date('2026-11-01T09:30:00.000Z') },
    );
  }

  function writeSnapshotSpan(
    project: string,
    capturedAt: string,
    text: string,
    transcriptPath: string,
  ): void {
    const dir = snapshotDir(project, SESSION);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'pre-001.json'),
      JSON.stringify({
        version: 1,
        session: SESSION,
        trigger: 'auto',
        captured_at: capturedAt,
        transcript_path: transcriptPath,
        cwd: project,
        span_count: 1,
        custom_instructions: null,
        spans: [
          {
            uuid: 'snap-1',
            parentUuid: null,
            sessionId: SESSION,
            timestamp: null,
            role: 'user',
            text,
            recordIndex: 0,
            recordType: 'user',
            isCompactSummary: false,
            isHumanPrompt: true,
            isMeta: false,
          },
        ],
      }),
    );
  }

  it('reports 2 survived and 1 laundered with exit code 1', async () => {
    const project = tempProject();
    try {
      await pinThree(project);
      await seedSnapshot(project);
      const result = await runCli(
        ['audit', '--transcript', FIXTURE, '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(result.code).toBe(1);
      expect(result.stdout).toContain('2 survived');
      expect(result.stdout).toContain('0 paraphrased');
      expect(result.stdout).toContain('1 laundered');
      expect(result.stdout).toContain('所有时间戳统一用 UTC');
      expect(result.stdout).toContain('exit 1');

      const manifest = loadManifest(project);
      expect(manifest.boundaries).toHaveLength(1);
      expect(manifest.boundaries[0]!.verdicts).toEqual([
        expect.objectContaining({ status: 'survived' }),
        expect.objectContaining({ status: 'survived' }),
        expect.objectContaining({ status: 'laundered' }),
      ]);
    } finally {
      removeDir(project);
    }
  });

  it('emits a JSON report with counts and per-pin verdicts', async () => {
    const project = tempProject();
    try {
      await pinThree(project);
      await seedSnapshot(project);
      const result = await runCli(
        ['audit', '--transcript', FIXTURE, '--project', project, '--json'],
        { cwd: project },
      );
      const report = JSON.parse(result.stdout) as {
        counts: Record<string, number>;
        exit_code: number;
        boundary: { trigger: string };
        pre: { source: string; path: string | null; span_count: number };
        pins: Array<{ status: string; located_in_pre: boolean }>;
      };
      expect(result.code).toBe(1);
      expect(report.exit_code).toBe(1);
      expect(report.counts).toEqual({ survived: 2, paraphrased: 0, laundered: 1, skipped: 0 });
      expect(report.boundary.trigger).toBe('auto');
      expect(report.pre.source).toBe('snapshot');
      expect(report.pre.path).toBe(`.spanpin/runs/${SESSION}/pre-001.json`);
      expect(report.pre.span_count).toBe(12);
      expect(report.pins.filter((pin) => pin.status === 'laundered')).toHaveLength(1);
      expect(report.pins.every((pin) => pin.located_in_pre)).toBe(true);
    } finally {
      removeDir(project);
    }
  });

  it('skips pins that were never present before the boundary', async () => {
    const project = tempProject();
    try {
      await runCli(['pin', '完全不在本会话里的约束', '--project', project], { cwd: project });
      await seedSnapshot(project);
      const result = await runCli(
        ['audit', '--transcript', FIXTURE, '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('skipped');
      expect(result.stdout).toContain('pin not present before this boundary');
    } finally {
      removeDir(project);
    }
  });

  it('refuses to audit with no pins', async () => {
    const project = tempProject();
    try {
      const result = await runCli(
        ['audit', '--transcript', FIXTURE, '--project', project],
        { cwd: project },
      );
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('no pins declared');
    } finally {
      removeDir(project);
    }
  });

  it('fails closed at exit code 3 when no pre-boundary snapshot exists', async () => {
    const project = tempProject();
    try {
      await pinThree(project);
      const result = await runCli(
        ['audit', '--transcript', FIXTURE, '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(result.code).toBe(3);
      expect(result.stdout).toContain('NO-GO');
      expect(result.stdout).toContain('no pre-compaction snapshot');
      expect(result.stdout).toContain('no transcript reconstruction');
      expect(loadManifest(project).boundaries).toHaveLength(0);
    } finally {
      removeDir(project);
    }
  });

  it('fails closed when the boundary has no timestamp even with a snapshot present', async () => {
    const project = tempProject();
    try {
      await runCli(['pin', 'post-only rule', '--project', project], { cwd: project });
      const transcript = writeJsonl(project, 'untimestamped.jsonl', [
        userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'hello'),
        boundaryRecord({ uuid: 'b1', timestamp: '' }),
        summaryRecord({ uuid: 's1', timestamp: '2026-11-01T09:41:00.000Z' }, 'post-only rule'),
      ]);
      // A post-boundary snapshot that contains the pin must not become the pre state.
      writeSnapshotSpan(project, '2026-11-01T10:00:00.000Z', 'post-only rule', transcript);

      const result = await runCli(
        ['audit', '--transcript', transcript, '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(result.code).toBe(3);
      expect(result.stdout).toContain('NO-GO');
      expect(result.stdout).toContain('no usable timestamp');
      expect(result.stdout).not.toContain('1 survived');
    } finally {
      removeDir(project);
    }
  });

  it('fails closed on a snapshot with unusable spans instead of a usage error', async () => {
    const project = tempProject();
    try {
      await runCli(['pin', '时间戳统一用utc记录', '--project', project], { cwd: project });
      const dir = snapshotDir(project, SESSION);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'pre-001.json'),
        JSON.stringify({
          version: 1,
          session: SESSION,
          trigger: 'auto',
          captured_at: '2026-11-01T09:30:00.000Z',
          transcript_path: FIXTURE,
          cwd: project,
          span_count: 1,
          custom_instructions: null,
          spans: [{ role: 'user' }],
        }),
      );

      const result = await runCli(
        ['audit', '--transcript', FIXTURE, '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(result.code).toBe(3);
      expect(result.stdout).toContain('NO-GO');
      expect(result.stdout).toContain('no pre-compaction snapshot');
      expect(result.stderr).not.toContain('trim');
    } finally {
      removeDir(project);
    }
  });

  it('fails closed at exit code 3 when no boundary exists', async () => {
    const project = tempProject();
    try {
      await runCli(['pin', 'keep this', '--project', project], { cwd: project });
      const transcript = writeJsonl(project, 'plain.jsonl', [
        userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'keep this'),
      ]);
      const result = await runCli(
        ['audit', '--transcript', transcript, '--project', project, '--no-color'],
        { cwd: project },
      );
      expect(result.code).toBe(3);
      expect(result.stdout).toContain('NO-GO');
      expect(result.stdout).toContain('no compact_boundary record');
    } finally {
      removeDir(project);
    }
  });

  it('fails closed at exit code 3 when the summary is missing', async () => {
    const project = tempProject();
    try {
      await runCli(['pin', 'keep this', '--project', project], { cwd: project });
      const transcript = writeJsonl(project, 'boundary-only.jsonl', [
        userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'keep this'),
        boundaryRecord({ uuid: 'b1', timestamp: '2026-11-01T09:40:00.000Z' }),
      ]);
      const result = await runCli(
        ['audit', '--transcript', transcript, '--project', project],
        { cwd: project },
      );
      expect(result.code).toBe(3);
      expect(result.stdout).toContain('no readable summary');
    } finally {
      removeDir(project);
    }
  });
});

describe('hook precompact', () => {
  it('writes a snapshot and keeps stdout/stderr empty', async () => {
    const project = tempProject();
    try {
      const input = JSON.stringify({
        trigger: 'auto',
        custom_instructions: null,
        session_id: SESSION,
        transcript_path: FIXTURE,
        cwd: project,
      });
      const result = await runCli(['hook', 'precompact'], {
        cwd: project,
        stdin: async () => input,
      });
      expect(result.code).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
      expect(existsSync(join(snapshotDir(project, SESSION), 'pre-001.json'))).toBe(true);
    } finally {
      removeDir(project);
    }
  });

  it('stays silent and exits 0 for malformed input', async () => {
    const project = tempProject();
    try {
      const result = await runCli(['hook', 'precompact'], {
        cwd: project,
        stdin: async () => 'not json',
      });
      expect(result.code).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
    } finally {
      removeDir(project);
    }
  });
});

describe('usage errors', () => {
  it('maps unknown command, unknown option and no arguments to exit code 2', async () => {
    for (const args of [['bogus'], ['--bogus'], []]) {
      const result = await runCli(args);
      expect(result.code, `args: ${JSON.stringify(args)}`).toBe(2);
    }
  });

  it('keeps help and version at exit code 0', async () => {
    expect((await runCli(['--help'])).code).toBe(0);
    expect((await runCli(['--version'])).code).toBe(0);
  });
});

describe('milestone stubs and metadata', () => {
  it('explains that reinject is a v0.3 deliverable', async () => {
    const result = await runCli(['reinject']);
    expect(result.code).toBe(2);
    expect(result.stdout).toContain('v0.3');
    expect(result.stdout).toContain('does not inject');
  });

  it('explains that the HTML report is a v0.3 deliverable', async () => {
    const result = await runCli(['report', '--html']);
    expect(result.code).toBe(2);
    expect(result.stdout).toContain('v0.3');
    expect(result.stdout).toContain('m3');
  });

  it('prints the version and full help', async () => {
    const version = await runCli(['--version']);
    expect(version.code).toBe(0);
    expect(version.stdout.trim()).toBe('0.2.0');

    const help = await runCli(['--help']);
    expect(help.code).toBe(0);
    for (const command of ['doctor', 'init', 'pin', 'audit', 'reinject', 'report']) {
      expect(help.stdout).toContain(command);
    }
    expect(help.stdout).not.toMatch(/^\s+hook\s/m);
  });
});
