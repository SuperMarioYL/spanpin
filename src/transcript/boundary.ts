import type { Span, Transcript, TranscriptRecord } from './reader.js';

/**
 * Claude Code marks a compaction with a `type: "system"` record whose
 * `subtype` is `compact_boundary`, optionally carrying `compactMetadata`
 * (trigger, token counts, preservedSegment / preservedMessages). The summary
 * that replaces the compacted context appears as a user record with
 * `isCompactSummary: true`, or — in older transcripts — as `type: "summary"`.
 *
 * There is no inference layer here: if the boundary record is absent the caller
 * must fail closed. Reading a "probable" boundary would turn an audit into a guess.
 */

export type CompactTrigger = 'auto' | 'manual' | 'unknown';

export interface CompactBoundary {
  recordIndex: number;
  uuid: string | null;
  sessionId: string;
  timestamp: string | null;
  trigger: CompactTrigger;
  preTokens: number | null;
  postTokens: number | null;
  preservedCount: number;
  metadata: Record<string, unknown>;
}

export type SummaryKind = 'compact_summary' | 'summary';

export interface CompactSummary {
  recordIndex: number;
  uuid: string | null;
  text: string;
  kind: SummaryKind;
}

export interface BoundaryPair {
  boundary: CompactBoundary;
  summary: CompactSummary | null;
  /** Conversation state that was in context immediately before the boundary. */
  preSpans: Span[];
  /** Conversation turns appended after the summary (not the summary itself). */
  postSpans: Span[];
}

export interface PreContext {
  summaryBefore: CompactSummary | null;
  spans: Span[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeTrigger(value: unknown): CompactTrigger {
  return value === 'auto' || value === 'manual' ? value : 'unknown';
}

function boundaryMetadata(record: TranscriptRecord): Record<string, unknown> {
  const camel = asRecord(record['compactMetadata']);
  if (camel) return camel;
  const snake = asRecord(record['compact_metadata']);
  return snake ?? {};
}

function isBoundaryRecord(record: TranscriptRecord): boolean {
  return record['type'] === 'system' && record['subtype'] === 'compact_boundary';
}

export function detectBoundaries(transcript: Transcript): CompactBoundary[] {
  const boundaries: CompactBoundary[] = [];
  transcript.records.forEach((record, index) => {
    if (!isBoundaryRecord(record)) return;
    const metadata = boundaryMetadata(record);
    const preserved = metadata['preservedSegment'] ?? metadata['preservedMessages'];
    const preservedCount = Array.isArray(preserved) ? preserved.length : 0;
    boundaries.push({
      recordIndex: index,
      uuid: asString(record['uuid']),
      sessionId: asString(record['sessionId']) ?? transcript.sessionId,
      timestamp: asString(record['timestamp']),
      trigger: normalizeTrigger(metadata['trigger'] ?? record['trigger']),
      preTokens: asNumber(metadata['preTokens']),
      postTokens: asNumber(metadata['postTokens']),
      preservedCount,
      metadata,
    });
  });
  return boundaries;
}

function summaryTextFromRecord(record: TranscriptRecord): string {
  const message = asRecord(record['message']);
  const fromMessage = message ? extractSummaryMessageText(message['content']) : '';
  if (fromMessage) return fromMessage;
  const direct = asString(record['summary']);
  return direct ? direct.trim() : '';
}

function extractSummaryMessageText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    const record = asRecord(block);
    if (!record) continue;
    if (record['type'] === 'text' && typeof record['text'] === 'string') {
      const text = record['text'].trim();
      if (text) parts.push(text);
    }
  }
  return parts.join('\n').trim();
}

export function detectSummaries(transcript: Transcript): CompactSummary[] {
  const summaries: CompactSummary[] = [];
  transcript.records.forEach((record, index) => {
    const isCompactSummary = record['isCompactSummary'] === true;
    const isLegacySummary = record['type'] === 'summary';
    if (!isCompactSummary && !isLegacySummary) return;
    const text = summaryTextFromRecord(record);
    summaries.push({
      recordIndex: index,
      uuid: asString(record['uuid']),
      text,
      kind: isCompactSummary ? 'compact_summary' : 'summary',
    });
  });
  return summaries;
}

function summaryAsSpan(summary: CompactSummary, sessionId: string): Span {
  return {
    uuid: summary.uuid ?? `summary-${summary.recordIndex}`,
    parentUuid: null,
    sessionId,
    timestamp: null,
    role: 'summary',
    text: summary.text,
    recordIndex: summary.recordIndex,
    recordType: summary.kind,
    isCompactSummary: true,
    isHumanPrompt: false,
    isMeta: false,
  };
}

/**
 * The state that was actually in the model's context before a boundary: the
 * previous compaction summary (if any) plus every turn after it. Using the whole
 * transcript would falsely count constraints that an earlier compaction already
 * removed.
 */
export function collectPreContext(
  transcript: Transcript,
  beforeRecordIndex = Number.MAX_SAFE_INTEGER,
): PreContext {
  const summaries = detectSummaries(transcript).filter(
    (summary) => summary.recordIndex < beforeRecordIndex,
  );
  const summaryBefore = summaries.length > 0 ? summaries[summaries.length - 1]! : null;
  const fromIndex = summaryBefore ? summaryBefore.recordIndex + 1 : 0;
  const spans = transcript.spans.filter(
    (span) =>
      span.recordIndex >= fromIndex &&
      span.recordIndex < beforeRecordIndex &&
      span.role !== 'summary',
  );
  if (!summaryBefore) return { summaryBefore, spans };
  return { summaryBefore, spans: [summaryAsSpan(summaryBefore, transcript.sessionId), ...spans] };
}

export function spansToText(spans: Span[]): string {
  return spans
    .map((span) => span.text.trim())
    .filter(Boolean)
    .join('\n');
}

export function latestBoundaryPair(transcript: Transcript): BoundaryPair | null {
  const boundaries = detectBoundaries(transcript);
  if (boundaries.length === 0) return null;
  const boundary = boundaries[boundaries.length - 1]!;
  const summaries = detectSummaries(transcript).filter(
    (summary) => summary.recordIndex > boundary.recordIndex,
  );
  const summary = summaries.length > 0 ? summaries[0]! : null;
  const start = summary ? summary.recordIndex : boundary.recordIndex;
  return {
    boundary,
    summary,
    preSpans: collectPreContext(transcript, boundary.recordIndex).spans,
    postSpans: transcript.spans.filter(
      (span) => span.recordIndex > start && span.role !== 'summary',
    ),
  };
}
