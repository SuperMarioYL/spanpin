import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main, type CliRuntime } from '../src/cli.js';

export function createTempDir(prefix = 'spanpin-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function removeDir(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

export function writeJsonl(dir: string, filename: string, records: unknown[]): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, filename);
  writeFileSync(path, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
  return path;
}

export const SESSION = '8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f';

interface RecordBase {
  uuid: string;
  timestamp: string;
  sessionId?: string;
}

export function userRecord(
  base: RecordBase,
  text: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    parentUuid: null,
    type: 'user',
    message: { role: 'user', content: text },
    uuid: base.uuid,
    timestamp: base.timestamp,
    sessionId: base.sessionId ?? SESSION,
    ...extra,
  };
}

export function toolResultRecord(
  base: RecordBase,
  text: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    parentUuid: null,
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', content: text }] },
    uuid: base.uuid,
    timestamp: base.timestamp,
    sessionId: base.sessionId ?? SESSION,
    ...extra,
  };
}

export function assistantRecord(
  base: RecordBase,
  text: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    parentUuid: null,
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
    uuid: base.uuid,
    timestamp: base.timestamp,
    sessionId: base.sessionId ?? SESSION,
    ...extra,
  };
}

export function boundaryRecord(
  base: RecordBase,
  trigger: 'auto' | 'manual' = 'auto',
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    parentUuid: null,
    type: 'system',
    subtype: 'compact_boundary',
    compactMetadata: {
      trigger,
      preTokens: 152340,
      postTokens: 18422,
      preservedSegment: ['uuid-a', 'uuid-b'],
    },
    uuid: base.uuid,
    timestamp: base.timestamp,
    sessionId: base.sessionId ?? SESSION,
    ...extra,
  };
}

export function summaryRecord(
  base: RecordBase,
  text: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    parentUuid: null,
    type: 'user',
    isCompactSummary: true,
    message: { role: 'user', content: text },
    uuid: base.uuid,
    timestamp: base.timestamp,
    sessionId: base.sessionId ?? SESSION,
    ...extra,
  };
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function runCli(
  args: string[],
  runtime: Partial<CliRuntime> = {},
): Promise<CliResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(['node', 'spanpin', ...args], {
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
    stdin: async () => '',
    isTTY: false,
    env: {},
    now: () => new Date('2026-11-02T10:00:00.000Z'),
    cliPath: '/opt/spanpin/dist/cli.js',
    nodePath: '/usr/bin/node',
    ...runtime,
  });
  return { code, stdout: stdout.join(''), stderr: stderr.join('') };
}
