import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTranscript, type Span } from '../transcript/reader.js';
import { collectPreContext, detectBoundaries, type CompactTrigger } from '../transcript/boundary.js';

/**
 * PreCompact hook channel.
 *
 * Claude Code passes `{trigger, custom_instructions, session_id,
 * transcript_path, cwd}` on stdin and treats anything written to stdout as
 * `newCustomInstructions`. The snapshot handler therefore writes files only and
 * stays completely silent on stdout; the CLI wrapper guarantees exit code 0 so a
 * snapshot failure can never block compaction.
 */

export const SNAPSHOT_VERSION = 1 as const;

export interface ParsedHookInput {
  trigger: CompactTrigger;
  customInstructions: string | null;
  sessionId: string | null;
  transcriptPath: string | null;
  cwd: string | null;
}

export interface PreSnapshot {
  version: 1;
  session: string;
  trigger: CompactTrigger;
  captured_at: string;
  transcript_path: string | null;
  cwd: string | null;
  span_count: number;
  custom_instructions: string | null;
  spans: Span[];
}

export interface SnapshotMeta {
  path: string;
  capturedAt: string;
  spanCount: number;
  session: string;
}

export class HookChannelError extends Error {
  override name = 'HookChannelError';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function coerceTrigger(value: unknown): CompactTrigger {
  return value === 'auto' || value === 'manual' ? value : 'unknown';
}

export function parseHookInput(raw: string): ParsedHookInput | null {
  if (!raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  return {
    trigger: coerceTrigger(parsed['trigger']),
    customInstructions: asString(parsed['custom_instructions']),
    sessionId: asString(parsed['session_id']),
    transcriptPath: asString(parsed['transcript_path']),
    cwd: asString(parsed['cwd']),
  };
}

export function runsDir(projectDir: string): string {
  return join(projectDir, '.spanpin', 'runs');
}

export function safeSessionId(session: string): string {
  const safe = session.replace(/[^A-Za-z0-9_-]/g, '-');
  return safe || 'unknown';
}

export function snapshotDir(projectDir: string, session: string): string {
  return join(runsDir(projectDir), safeSessionId(session));
}

/**
 * A snapshot is only usable if every span still carries readable text. The
 * writer never emits an empty span (toSpan drops blank text), so a snapshot
 * that does is corrupt or from an unknown producer: accepting it would either
 * crash the audit on `span.text.trim()` or degrade it to an empty pre state.
 * Returning null makes the caller take its fail-closed path.
 */
export function readSnapshot(path: string): PreSnapshot | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!isRecord(parsed) || parsed['version'] !== SNAPSHOT_VERSION) return null;
    if (!Array.isArray(parsed['spans'])) return null;
    if (typeof parsed['session'] !== 'string') return null;
    if (typeof parsed['captured_at'] !== 'string') return null;
    const readable = parsed['spans'].every(
      (span) => isRecord(span) && typeof span['text'] === 'string' && span['text'].trim() !== '',
    );
    if (!readable) return null;
    return parsed as unknown as PreSnapshot;
  } catch {
    return null;
  }
}

export function listSnapshots(projectDir: string, session: string): SnapshotMeta[] {
  const dir = snapshotDir(projectDir, session);
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const metas: SnapshotMeta[] = [];
  for (const entry of entries) {
    if (!/^pre-\d+\.json$/.test(entry)) continue;
    const path = join(dir, entry);
    const snapshot = readSnapshot(path);
    if (!snapshot) continue;
    metas.push({
      path,
      capturedAt: snapshot.captured_at,
      spanCount: snapshot.spans.length,
      session: snapshot.session,
    });
  }
  metas.sort((a, b) => {
    const byTime = a.capturedAt.localeCompare(b.capturedAt);
    return byTime !== 0 ? byTime : a.path.localeCompare(b.path);
  });
  return metas;
}

/**
 * The newest snapshot taken at or before the boundary. A snapshot from after the
 * boundary describes the post state and must not be used as the "before" side.
 *
 * When the boundary time is unknown or unparseable there is no way to prove that
 * any snapshot precedes it, so the result is null. Falling back to the newest
 * snapshot would turn a post-boundary snapshot into a fake pre-state and report
 * pins as survived that were never present before compaction.
 */
export function selectSnapshotBefore(
  projectDir: string,
  session: string,
  boundaryTimestamp: string | null,
): SnapshotMeta | null {
  const snapshots = listSnapshots(projectDir, session);
  if (snapshots.length === 0 || !boundaryTimestamp) return null;
  const boundaryMs = Date.parse(boundaryTimestamp);
  if (!Number.isFinite(boundaryMs)) return null;
  let selected: SnapshotMeta | null = null;
  for (const snapshot of snapshots) {
    const capturedMs = Date.parse(snapshot.capturedAt);
    if (!Number.isFinite(capturedMs)) continue;
    if (capturedMs <= boundaryMs) selected = snapshot;
  }
  return selected;
}

function nextSnapshotNumber(dir: string): number {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return 1;
  }
  let max = 0;
  for (const entry of entries) {
    const match = /^pre-(\d+)\.json$/.exec(entry);
    if (!match) continue;
    const value = Number.parseInt(match[1]!, 10);
    if (Number.isFinite(value) && value > max) max = value;
  }
  return max + 1;
}

export interface WriteSnapshotResult {
  path: string;
  session: string;
  spanCount: number;
  capturedAt: string;
}

export interface WriteSnapshotOptions {
  projectDir: string;
  now?: Date;
}

export async function writePreCompactSnapshot(
  input: ParsedHookInput,
  options: WriteSnapshotOptions,
): Promise<WriteSnapshotResult> {
  if (!input.transcriptPath) {
    throw new HookChannelError('PreCompact input did not include transcript_path');
  }
  if (!existsSync(input.transcriptPath)) {
    throw new HookChannelError(`transcript not found: ${input.transcriptPath}`);
  }
  const transcript = await readTranscript(input.transcriptPath);
  const session = input.sessionId ?? transcript.sessionId;
  const capturedAt = (options.now ?? new Date()).toISOString();
  const capturedMs = Date.parse(capturedAt);

  // PreCompact normally runs before Claude Code appends the boundary record, so
  // the whole transcript is the pre state. If a boundary is already present at or
  // after "now" (a replayed or late hook), snapshot the context before it instead
  // of the post-compaction state.
  const futureBoundary = detectBoundaries(transcript).find((boundary) => {
    const boundaryMs = boundary.timestamp ? Date.parse(boundary.timestamp) : Number.NaN;
    return Number.isFinite(boundaryMs) && boundaryMs >= capturedMs;
  });
  const pre = collectPreContext(
    transcript,
    futureBoundary?.recordIndex ?? Number.MAX_SAFE_INTEGER,
  );
  const dir = snapshotDir(options.projectDir, session);
  mkdirSync(dir, { recursive: true });
  const number = nextSnapshotNumber(dir);
  const path = join(dir, `pre-${String(number).padStart(3, '0')}.json`);

  const snapshot: PreSnapshot = {
    version: SNAPSHOT_VERSION,
    session,
    trigger: input.trigger,
    captured_at: capturedAt,
    transcript_path: input.transcriptPath,
    cwd: input.cwd,
    span_count: pre.spans.length,
    custom_instructions: input.customInstructions,
    spans: pre.spans,
  };

  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);

  return { path, session, spanCount: pre.spans.length, capturedAt };
}
