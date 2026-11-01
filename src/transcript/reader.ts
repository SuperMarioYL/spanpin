import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

/**
 * A Claude Code transcript is a JSONL file at
 *   ~/.claude/projects/<cwd-with-non-alphanumerics-replaced-by-dashes>/<session>.jsonl
 * Field layout used here was verified against real transcripts:
 *   - uuid / parentUuid / timestamp / sessionId / type live at the top level
 *   - role + content live inside `message`
 *   - user content is either a string or an array of blocks (text, tool_result)
 *   - assistant content is an array of blocks (text, thinking, tool_use)
 * Records we do not understand are skipped; a malformed line only increments a counter.
 */

export type SpanRole = 'user' | 'assistant' | 'system' | 'summary' | 'other';

export interface TranscriptRecord {
  [key: string]: unknown;
}

export interface Span {
  uuid: string;
  parentUuid: string | null;
  sessionId: string;
  timestamp: string | null;
  role: SpanRole;
  text: string;
  recordIndex: number;
  recordType: string;
  isCompactSummary: boolean;
  /** True for user turns that carry actual human text rather than tool output. */
  isHumanPrompt: boolean;
  isMeta: boolean;
}

export interface Transcript {
  path: string;
  sessionId: string;
  spans: Span[];
  records: TranscriptRecord[];
  parseErrors: number;
}

export type TranscriptSource = 'explicit' | 'session' | 'project' | 'global';

export interface ResolvedTranscript {
  path: string;
  sessionId: string;
  source: TranscriptSource;
}

export class TranscriptError extends Error {
  override name = 'TranscriptError';
}

export function defaultClaudeDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  return configured ? resolve(configured) : join(homedir(), '.claude');
}

export function claudeProjectsDir(claudeDir: string): string {
  return join(claudeDir, 'projects');
}

/** Claude Code flattens the working directory into a single directory name. */
export function projectDirectoryName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

export function projectTranscriptDir(claudeDir: string, cwd: string): string {
  return join(claudeProjectsDir(claudeDir), projectDirectoryName(cwd));
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function collectText(value: unknown, out: string[]): void {
  if (isString(value)) {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const block of value) collectText(block, out);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  const blockType = record['type'];
  // Tool input is not conversation text and would drown out the constraint itself.
  if (blockType === 'tool_use' || blockType === 'thinking' || blockType === 'redacted_thinking') {
    return;
  }
  if (blockType === 'tool_result') {
    collectText(record['content'], out);
    return;
  }
  if (isString(record['text'])) {
    const trimmed = record['text'].trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (isString(record['content'])) {
    const trimmed = record['content'].trim();
    if (trimmed) out.push(trimmed);
  }
}

/** Flattens a `message.content` value into readable text, ignoring tool_use payloads. */
export function flattenContent(content: unknown): string {
  const out: string[] = [];
  collectText(content, out);
  return out.join('\n').trim();
}

function spanRole(recordType: string, isCompactSummary: boolean): SpanRole {
  if (isCompactSummary) return 'summary';
  if (recordType === 'user' || recordType === 'assistant' || recordType === 'system') {
    return recordType;
  }
  if (recordType === 'summary') return 'summary';
  return 'other';
}

function recordText(record: TranscriptRecord): string {
  const message = asRecord(record['message']);
  if (message && 'content' in message) return flattenContent(message['content']);
  if (isString(record['summary'])) return record['summary'].trim();
  if (isString(record['content'])) return record['content'].trim();
  return '';
}

function userIsHumanPrompt(content: unknown): boolean {
  if (isString(content)) return content.trim().length > 0;
  if (!Array.isArray(content)) return false;
  return content.some((block) => {
    const record = asRecord(block);
    return record?.['type'] === 'text' && isString(record['text']) && record['text'].trim() !== '';
  });
}

function toSpan(
  record: TranscriptRecord,
  recordIndex: number,
  fallbackSessionId: string,
): Span | null {
  const recordType = isString(record['type']) ? record['type'] : 'other';
  const isCompactSummary = record['isCompactSummary'] === true;
  const role = spanRole(recordType, isCompactSummary);
  if (role === 'other') return null;

  // A compact boundary is a marker, not conversation content.
  if (role === 'system' && record['subtype'] === 'compact_boundary') return null;

  const text = recordText(record);
  if (!text) return null;

  const message = asRecord(record['message']);
  const content = message?.['content'];
  const timestamp = isString(record['timestamp']) ? record['timestamp'] : null;

  return {
    uuid: isString(record['uuid']) ? record['uuid'] : `record-${recordIndex}`,
    parentUuid: isString(record['parentUuid']) ? record['parentUuid'] : null,
    sessionId: isString(record['sessionId']) ? record['sessionId'] : fallbackSessionId,
    timestamp,
    role,
    text,
    recordIndex,
    recordType,
    isCompactSummary,
    isHumanPrompt: role === 'user' && !isCompactSummary && userIsHumanPrompt(content),
    isMeta: record['isMeta'] === true,
  };
}

export function parseTranscriptLines(raw: string, path: string): Transcript {
  const records: TranscriptRecord[] = [];
  let parseErrors = 0;

  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const record = asRecord(parsed);
      if (record) records.push(record);
      else parseErrors += 1;
    } catch {
      parseErrors += 1;
    }
  }

  const sessionFromFile = path.split(/[\\/]/).pop()?.replace(/\.jsonl$/i, '') ?? 'unknown';
  let sessionId = sessionFromFile;
  for (const record of records) {
    if (isString(record['sessionId']) && record['sessionId'].trim()) {
      sessionId = record['sessionId'];
      break;
    }
  }

  const spans: Span[] = [];
  records.forEach((record, index) => {
    const span = toSpan(record, index, sessionId);
    if (span) spans.push(span);
  });

  return { path, sessionId, spans, records, parseErrors };
}

export async function readTranscript(path: string): Promise<Transcript> {
  if (!existsSync(path)) throw new TranscriptError(`transcript not found: ${path}`);
  const raw = await readFile(path, 'utf8');
  return parseTranscriptLines(raw, path);
}

function latestJsonlIn(dir: string): string | null {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  let best: { path: string; mtimeMs: number } | null = null;
  for (const entry of entries) {
    if (!entry.toLowerCase().endsWith('.jsonl')) continue;
    const full = join(dir, entry);
    try {
      const stat = statSync(full);
      if (!stat.isFile()) continue;
      if (!best || stat.mtimeMs > best.mtimeMs) best = { path: full, mtimeMs: stat.mtimeMs };
    } catch {
      // unreadable entry, keep looking
    }
  }
  return best?.path ?? null;
}

export interface ResolveTranscriptOptions {
  cwd: string;
  claudeDir?: string;
  transcript?: string;
  session?: string;
}

/**
 * Resolution order: explicit path, explicit session id, newest transcript for the
 * current working directory, newest transcript anywhere (reported as `global`).
 */
export function resolveTranscript(opts: ResolveTranscriptOptions): ResolvedTranscript {
  if (opts.transcript) {
    const path = resolve(opts.transcript);
    if (!existsSync(path)) throw new TranscriptError(`transcript not found: ${path}`);
    return { path, sessionId: path.split(/[\\/]/).pop()?.replace(/\.jsonl$/i, '') ?? 'unknown', source: 'explicit' };
  }

  const claudeDir = opts.claudeDir ?? defaultClaudeDir();
  const projects = claudeProjectsDir(claudeDir);

  if (opts.session) {
    const direct = join(projectTranscriptDir(claudeDir, opts.cwd), `${opts.session}.jsonl`);
    if (existsSync(direct)) return { path: direct, sessionId: opts.session, source: 'session' };
    let dirs: string[] = [];
    try {
      dirs = readdirSync(projects);
    } catch {
      dirs = [];
    }
    for (const dir of dirs) {
      const candidate = join(projects, dir, `${opts.session}.jsonl`);
      if (existsSync(candidate)) {
        return { path: candidate, sessionId: opts.session, source: 'session' };
      }
    }
    throw new TranscriptError(`session ${opts.session} not found under ${projects}`);
  }

  const projectDir = projectTranscriptDir(claudeDir, opts.cwd);
  const direct = latestJsonlIn(projectDir);
  if (direct) {
    return {
      path: direct,
      sessionId: direct.split(/[\\/]/).pop()?.replace(/\.jsonl$/i, '') ?? 'unknown',
      source: 'project',
    };
  }

  let dirs: string[] = [];
  try {
    dirs = readdirSync(projects);
  } catch {
    dirs = [];
  }
  let best: { path: string; mtimeMs: number } | null = null;
  for (const dir of dirs) {
    const candidate = latestJsonlIn(join(projects, dir));
    if (!candidate) continue;
    const mtimeMs = statSync(candidate).mtimeMs;
    if (!best || mtimeMs > best.mtimeMs) best = { path: candidate, mtimeMs };
  }
  if (!best) throw new TranscriptError(`no transcripts found under ${projects}`);
  return {
    path: best.path,
    sessionId: best.path.split(/[\\/]/).pop()?.replace(/\.jsonl$/i, '') ?? 'unknown',
    source: 'global',
  };
}
