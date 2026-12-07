import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  listSnapshots,
  parseHookInput,
  readSnapshot,
  safeSessionId,
  selectSnapshotBefore,
  snapshotDir,
  writePreCompactSnapshot,
} from '../src/hooks/channel.js';
import {
  SESSION,
  boundaryRecord,
  createTempDir,
  removeDir,
  summaryRecord,
  userRecord,
  writeJsonl,
} from './helpers.js';

describe('parseHookInput', () => {
  it('parses the documented PreCompact payload', () => {
    expect(
      parseHookInput(
        JSON.stringify({
          trigger: 'auto',
          custom_instructions: 'focus on migrations',
          session_id: SESSION,
          transcript_path: '/tmp/t.jsonl',
          cwd: '/repo',
        }),
      ),
    ).toEqual({
      trigger: 'auto',
      customInstructions: 'focus on migrations',
      sessionId: SESSION,
      transcriptPath: '/tmp/t.jsonl',
      cwd: '/repo',
    });
  });

  it('returns null for empty or malformed stdin', () => {
    expect(parseHookInput('')).toBeNull();
    expect(parseHookInput('   ')).toBeNull();
    expect(parseHookInput('not json')).toBeNull();
    expect(parseHookInput('[]')).toBeNull();
  });

  it('normalizes an unknown trigger', () => {
    expect(parseHookInput('{"trigger":"idle"}')?.trigger).toBe('unknown');
  });
});

describe('safeSessionId', () => {
  it('keeps safe transcript ids and replaces path separators', () => {
    expect(safeSessionId(SESSION)).toBe(SESSION);
    expect(safeSessionId('../../etc/passwd')).toBe('------etc-passwd');
    expect(safeSessionId('')).toBe('unknown');
  });
});

describe('snapshots', () => {
  function fixture(root: string): { project: string; transcript: string } {
    const project = join(root, 'repo');
    const transcript = writeJsonl(join(root, 'transcripts'), 's.jsonl', [
      userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'old rule'),
      boundaryRecord({ uuid: 'b1', timestamp: '2026-11-01T09:10:00.000Z' }),
      summaryRecord({ uuid: 's1', timestamp: '2026-11-01T09:10:02.000Z' }, 'old summary'),
      userRecord({ uuid: 'u2', timestamp: '2026-11-01T09:20:00.000Z' }, 'new rule'),
    ]);
    return { project, transcript };
  }

  it('writes a silent pre-compaction snapshot of the current context only', async () => {
    const root = createTempDir();
    try {
      const { project, transcript } = fixture(root);
      const result = await writePreCompactSnapshot(
        {
          trigger: 'auto',
          customInstructions: null,
          sessionId: SESSION,
          transcriptPath: transcript,
          cwd: project,
        },
        { projectDir: project, now: new Date('2026-11-01T09:30:00.000Z') },
      );

      expect(result.path).toBe(join(snapshotDir(project, SESSION), 'pre-001.json'));
      expect(result.spanCount).toBe(2);
      const body = readSnapshot(result.path);
      expect(body).not.toBeNull();
      expect(body!.captured_at).toBe('2026-11-01T09:30:00.000Z');
      expect(body!.spans.map((span) => `${span.role}:${span.text}`)).toEqual([
        'summary:old summary',
        'user:new rule',
      ]);
    } finally {
      removeDir(root);
    }
  });

  it('numbers snapshots sequentially', async () => {
    const root = createTempDir();
    try {
      const { project, transcript } = fixture(root);
      const input = {
        trigger: 'manual' as const,
        customInstructions: null,
        sessionId: SESSION,
        transcriptPath: transcript,
        cwd: project,
      };
      await writePreCompactSnapshot(input, {
        projectDir: project,
        now: new Date('2026-11-01T09:30:00.000Z'),
      });
      const second = await writePreCompactSnapshot(input, {
        projectDir: project,
        now: new Date('2026-11-01T10:30:00.000Z'),
      });
      expect(second.path.endsWith('pre-002.json')).toBe(true);
      expect(listSnapshots(project, SESSION).map((meta) => meta.capturedAt)).toEqual([
        '2026-11-01T09:30:00.000Z',
        '2026-11-01T10:30:00.000Z',
      ]);
    } finally {
      removeDir(root);
    }
  });

  it('selects the newest snapshot taken at or before the boundary', async () => {
    const root = createTempDir();
    try {
      const { project, transcript } = fixture(root);
      const input = {
        trigger: 'auto' as const,
        customInstructions: null,
        sessionId: SESSION,
        transcriptPath: transcript,
        cwd: project,
      };
      await writePreCompactSnapshot(input, {
        projectDir: project,
        now: new Date('2026-11-01T09:00:00.000Z'),
      });
      await writePreCompactSnapshot(input, {
        projectDir: project,
        now: new Date('2026-11-01T10:00:00.000Z'),
      });

      expect(selectSnapshotBefore(project, SESSION, '2026-11-01T09:30:00.000Z')?.capturedAt).toBe(
        '2026-11-01T09:00:00.000Z',
      );
      expect(selectSnapshotBefore(project, SESSION, '2026-11-01T11:00:00.000Z')?.capturedAt).toBe(
        '2026-11-01T10:00:00.000Z',
      );
      expect(selectSnapshotBefore(project, SESSION, '2026-11-01T08:00:00.000Z')).toBeNull();
      expect(selectSnapshotBefore(project, 'missing-session', null)).toBeNull();
    } finally {
      removeDir(root);
    }
  });

  it('returns null when the boundary time cannot prove a snapshot precedes it', async () => {
    const root = createTempDir();
    try {
      const { project, transcript } = fixture(root);
      await writePreCompactSnapshot(
        {
          trigger: 'auto',
          customInstructions: null,
          sessionId: SESSION,
          transcriptPath: transcript,
          cwd: project,
        },
        { projectDir: project, now: new Date('2026-11-01T09:00:00.000Z') },
      );

      expect(selectSnapshotBefore(project, SESSION, null)).toBeNull();
      expect(selectSnapshotBefore(project, SESSION, '')).toBeNull();
      expect(selectSnapshotBefore(project, SESSION, 'not-a-timestamp')).toBeNull();
    } finally {
      removeDir(root);
    }
  });

  it('never selects a snapshot whose captured_at is unparseable', () => {
    const root = createTempDir();
    try {
      const project = join(root, 'repo');
      const dir = snapshotDir(project, SESSION);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'pre-001.json'),
        JSON.stringify({
          version: 1,
          session: SESSION,
          trigger: 'auto',
          captured_at: 'sometime',
          transcript_path: null,
          cwd: null,
          span_count: 1,
          custom_instructions: null,
          spans: [{ uuid: 'u1', role: 'user', text: 'post-boundary pin' }],
        }),
      );

      expect(selectSnapshotBefore(project, SESSION, '2026-11-01T09:30:00.000Z')).toBeNull();
    } finally {
      removeDir(root);
    }
  });

  it('returns null for a corrupt snapshot file', () => {
    const root = createTempDir();
    try {
      const path = join(root, 'pre-001.json');
      writeFileSync(path, '{"version":1,"session":"s","spans":"nope"}');
      expect(readSnapshot(path)).toBeNull();
    } finally {
      removeDir(root);
    }
  });

  it('rejects a snapshot whose spans carry no usable text', () => {
    const root = createTempDir();
    try {
      const dir = snapshotDir(join(root, 'repo'), SESSION);
      mkdirSync(dir, { recursive: true });
      const base = {
        version: 1,
        session: SESSION,
        trigger: 'auto',
        captured_at: '2026-11-01T09:30:00.000Z',
        transcript_path: null,
        cwd: null,
        span_count: 1,
        custom_instructions: null,
      };
      const textless = join(dir, 'pre-001.json');
      writeFileSync(textless, JSON.stringify({ ...base, spans: [{ role: 'user' }] }));
      expect(readSnapshot(textless)).toBeNull();

      const blank = join(dir, 'pre-002.json');
      writeFileSync(blank, JSON.stringify({ ...base, spans: [{ role: 'user', text: '   ' }] }));
      expect(readSnapshot(blank)).toBeNull();

      const valid = join(dir, 'pre-003.json');
      writeFileSync(valid, JSON.stringify({ ...base, spans: [{ role: 'user', text: 'keep me' }] }));
      expect(readSnapshot(valid)).not.toBeNull();
    } finally {
      removeDir(root);
    }
  });

  it('refuses to snapshot a missing transcript or a payload without one', async () => {
    const root = createTempDir();
    try {
      await expect(
        writePreCompactSnapshot(
          {
            trigger: 'auto',
            customInstructions: null,
            sessionId: SESSION,
            transcriptPath: null,
            cwd: root,
          },
          { projectDir: root },
        ),
      ).rejects.toThrow(/transcript_path/);

      await expect(
        writePreCompactSnapshot(
          {
            trigger: 'auto',
            customInstructions: null,
            sessionId: SESSION,
            transcriptPath: join(root, 'missing.jsonl'),
            cwd: root,
          },
          { projectDir: root },
        ),
      ).rejects.toThrow(/transcript not found/);
    } finally {
      removeDir(root);
    }
  });
});
