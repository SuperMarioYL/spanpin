import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import {
  flattenContent,
  parseTranscriptLines,
  projectDirectoryName,
  projectTranscriptDir,
  readTranscript,
  resolveTranscript,
} from '../src/transcript/reader.js';
import {
  SESSION,
  assistantRecord,
  boundaryRecord,
  createTempDir,
  removeDir,
  summaryRecord,
  toolResultRecord,
  userRecord,
  writeJsonl,
} from './helpers.js';

describe('flattenContent', () => {
  it('returns a plain string message', () => {
    expect(flattenContent('  迁移只用 pnpm  ')).toBe('迁移只用 pnpm');
  });

  it('keeps text and tool results but ignores thinking and tool_use input', () => {
    const content = [
      { type: 'thinking', thinking: 'internal reasoning' },
      { type: 'text', text: '第一段' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'rm -rf /' } },
      { type: 'tool_result', content: 'command output' },
      { type: 'text', text: '第二段' },
    ];
    expect(flattenContent(content)).toBe('第一段\ncommand output\n第二段');
  });

  it('returns empty for unknown shapes', () => {
    expect(flattenContent(undefined)).toBe('');
    expect(flattenContent({ type: 'image' })).toBe('');
  });
});

describe('parseTranscriptLines', () => {
  it('flattens records, skips malformed lines, and derives the session id', () => {
    const records = [
      userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, '用户约束'),
      assistantRecord({ uuid: 'u2', timestamp: '2026-11-01T09:00:10.000Z' }, '收到'),
      toolResultRecord({ uuid: 'u3', timestamp: '2026-11-01T09:00:11.000Z' }, 'tool output'),
      boundaryRecord({ uuid: 'u4', timestamp: '2026-11-01T09:10:00.000Z' }),
      summaryRecord({ uuid: 'u5', timestamp: '2026-11-01T09:10:02.000Z' }, '摘要内容'),
    ];
    const raw = `${records.map((record) => JSON.stringify(record)).join('\n')}\n{not json\n`;
    const transcript = parseTranscriptLines(raw, '/tmp/x.jsonl');

    expect(transcript.sessionId).toBe(SESSION);
    expect(transcript.parseErrors).toBe(1);
    expect(transcript.spans).toHaveLength(4);
    expect(transcript.spans.map((span) => span.role)).toEqual([
      'user',
      'assistant',
      'user',
      'summary',
    ]);
    expect(transcript.spans[2]!.isHumanPrompt).toBe(false);
  });

  it('marks meta user turns and excludes compact summaries from human prompts', () => {
    const raw = JSON.stringify(
      userRecord(
        { uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' },
        '<system reminder>',
        { isMeta: true },
      ),
    );
    const transcript = parseTranscriptLines(`${raw}\n`, '/tmp/x.jsonl');
    expect(transcript.spans[0]!.isMeta).toBe(true);
    expect(transcript.spans[0]!.isHumanPrompt).toBe(true);
  });

  it('reads a transcript from disk', async () => {
    const dir = createTempDir();
    try {
      const path = writeJsonl(dir, 'session.jsonl', [
        userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'hello'),
      ]);
      const transcript = await readTranscript(path);
      expect(transcript.spans).toHaveLength(1);
      expect(transcript.spans[0]!.text).toBe('hello');
    } finally {
      removeDir(dir);
    }
  });
});

describe('project directory mapping', () => {
  it('matches the Claude Code flattened project naming', () => {
    expect(projectDirectoryName('/Users/dev/workspace/orders-api')).toBe(
      '-Users-dev-workspace-orders-api',
    );
    expect(projectDirectoryName('/Users/dev/.claude/worktrees/x')).toBe(
      '-Users-dev--claude-worktrees-x',
    );
    expect(projectTranscriptDir('/home/u/.claude', '/repo/app')).toBe(
      join('/home/u/.claude', 'projects', '-repo-app'),
    );
  });
});

describe('resolveTranscript', () => {
  it('resolves an explicit path', () => {
    const dir = createTempDir();
    try {
      const path = writeJsonl(dir, 'a.jsonl', [
        userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'x'),
      ]);
      const resolved = resolveTranscript({ cwd: dir, transcript: path });
      expect(resolved.source).toBe('explicit');
      expect(resolved.path).toBe(path);
    } finally {
      removeDir(dir);
    }
  });

  it('finds a transcript for the current project first', () => {
    const root = createTempDir();
    try {
      const claudeDir = join(root, '.claude');
      const project = join(root, 'repo');
      const transcriptDir = join(claudeDir, 'projects', projectDirectoryName(project));
      mkdirSync(transcriptDir, { recursive: true });
      writeFileSync(
        join(transcriptDir, `${SESSION}.jsonl`),
        `${JSON.stringify(userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'x'))}\n`,
      );
      const resolved = resolveTranscript({ cwd: project, claudeDir });
      expect(resolved.source).toBe('project');
      expect(resolved.sessionId).toBe(SESSION);
    } finally {
      removeDir(root);
    }
  });

  it('uses a newer transcript by mtime', () => {
    const root = createTempDir();
    try {
      const claudeDir = join(root, '.claude');
      const project = join(root, 'repo');
      const transcriptDir = join(claudeDir, 'projects', projectDirectoryName(project));
      mkdirSync(transcriptDir, { recursive: true });
      const older = join(transcriptDir, 'older.jsonl');
      const newer = join(transcriptDir, 'newer.jsonl');
      const body = `${JSON.stringify(userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'x'))}\n`;
      writeFileSync(older, body);
      writeFileSync(newer, body);
      utimesSync(older, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
      utimesSync(newer, new Date('2026-02-01T00:00:00Z'), new Date('2026-02-01T00:00:00Z'));
      expect(resolveTranscript({ cwd: project, claudeDir }).path).toBe(newer);
    } finally {
      removeDir(root);
    }
  });

  it('finds an explicit session id across project directories', () => {
    const root = createTempDir();
    try {
      const claudeDir = join(root, '.claude');
      const otherProject = join(claudeDir, 'projects', '-somewhere-else');
      mkdirSync(otherProject, { recursive: true });
      const path = join(otherProject, `${SESSION}.jsonl`);
      writeFileSync(
        path,
        `${JSON.stringify(userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'x'))}\n`,
      );
      const resolved = resolveTranscript({ cwd: join(root, 'repo'), claudeDir, session: SESSION });
      expect(resolved.source).toBe('session');
      expect(resolved.path).toBe(path);
    } finally {
      removeDir(root);
    }
  });

  it('falls back to the newest transcript anywhere', () => {
    const root = createTempDir();
    try {
      const claudeDir = join(root, '.claude');
      const transcriptDir = join(claudeDir, 'projects', '-elsewhere');
      mkdirSync(transcriptDir, { recursive: true });
      const path = join(transcriptDir, 'only.jsonl');
      writeFileSync(
        path,
        `${JSON.stringify(userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'x'))}\n`,
      );
      const resolved = resolveTranscript({ cwd: join(root, 'unrelated'), claudeDir });
      expect(resolved.source).toBe('global');
      expect(resolved.path).toBe(path);
    } finally {
      removeDir(root);
    }
  });

  it('throws when neither a project nor a global transcript exists', () => {
    const root = createTempDir();
    try {
      expect(() => resolveTranscript({ cwd: join(root, 'repo'), claudeDir: join(root, '.claude') })).toThrow(
        /no transcripts found/,
      );
    } finally {
      removeDir(root);
    }
  });
});
