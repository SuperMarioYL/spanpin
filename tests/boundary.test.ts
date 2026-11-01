import { describe, expect, it } from 'vitest';
import {
  collectPreContext,
  detectBoundaries,
  detectSummaries,
  latestBoundaryPair,
  spansToText,
} from '../src/transcript/boundary.js';
import { parseTranscriptLines } from '../src/transcript/reader.js';
import {
  assistantRecord,
  boundaryRecord,
  summaryRecord,
  userRecord,
} from './helpers.js';

function transcriptOf(records: unknown[]) {
  return parseTranscriptLines(`${records.map((record) => JSON.stringify(record)).join('\n')}\n`, '/tmp/x.jsonl');
}

describe('detectBoundaries', () => {
  it('reads compactMetadata without inference', () => {
    const transcript = transcriptOf([
      boundaryRecord({ uuid: 'b1', timestamp: '2026-11-01T09:40:00.000Z' }, 'manual'),
    ]);
    const boundaries = detectBoundaries(transcript);
    expect(boundaries).toHaveLength(1);
    expect(boundaries[0]).toMatchObject({
      uuid: 'b1',
      trigger: 'manual',
      preTokens: 152340,
      postTokens: 18422,
      preservedCount: 2,
    });
  });

  it('returns an empty list when the boundary record is absent', () => {
    const transcript = transcriptOf([
      userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'x'),
    ]);
    expect(detectBoundaries(transcript)).toHaveLength(0);
  });
});

describe('detectSummaries', () => {
  it('reads isCompactSummary text from a block array', () => {
    const transcript = transcriptOf([
      {
        type: 'user',
        isCompactSummary: true,
        message: { role: 'user', content: [{ type: 'text', text: '摘要 A' }] },
        uuid: 's1',
        timestamp: '2026-11-01T09:10:00.000Z',
        sessionId: 's',
      },
    ]);
    const summaries = detectSummaries(transcript);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({ text: '摘要 A', kind: 'compact_summary' });
  });

  it('reads the legacy type:"summary" record', () => {
    const transcript = transcriptOf([
      {
        type: 'summary',
        summary: '旧版摘要',
        uuid: 's1',
        timestamp: '2026-11-01T09:10:00.000Z',
        sessionId: 's',
      },
    ]);
    const summaries = detectSummaries(transcript);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({ text: '旧版摘要', kind: 'summary' });
  });
});

describe('latestBoundaryPair', () => {
  it('pairs the boundary with the first following summary and splits pre/post spans', () => {
    const transcript = transcriptOf([
      userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, '删库前先备份'),
      assistantRecord({ uuid: 'u2', timestamp: '2026-11-01T09:00:10.000Z' }, '好的'),
      boundaryRecord({ uuid: 'b1', timestamp: '2026-11-01T09:40:00.000Z' }),
      summaryRecord({ uuid: 's1', timestamp: '2026-11-01T09:40:02.000Z' }, '摘要：删库前先备份'),
      userRecord({ uuid: 'u3', timestamp: '2026-11-01T09:41:00.000Z' }, '继续'),
    ]);
    const pair = latestBoundaryPair(transcript);
    expect(pair).not.toBeNull();
    expect(pair!.boundary.uuid).toBe('b1');
    expect(pair!.summary?.text).toBe('摘要：删库前先备份');
    expect(pair!.preSpans.map((span) => span.uuid)).toEqual(['u1', 'u2']);
    expect(pair!.postSpans.map((span) => span.uuid)).toEqual(['u3']);
  });

  it('returns null with no boundary instead of inventing one', () => {
    const transcript = transcriptOf([
      userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'x'),
    ]);
    expect(latestBoundaryPair(transcript)).toBeNull();
  });

  it('keeps a boundary even when the summary is missing', () => {
    const transcript = transcriptOf([
      userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'x'),
      boundaryRecord({ uuid: 'b1', timestamp: '2026-11-01T09:40:00.000Z' }),
      userRecord({ uuid: 'u2', timestamp: '2026-11-01T09:41:00.000Z' }, 'after'),
    ]);
    const pair = latestBoundaryPair(transcript);
    expect(pair!.summary).toBeNull();
    expect(pair!.postSpans.map((span) => span.uuid)).toEqual(['u2']);
  });
});

describe('collectPreContext', () => {
  it('uses only the context after the previous summary and includes that summary', () => {
    const transcript = transcriptOf([
      userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'old rule'),
      boundaryRecord({ uuid: 'b1', timestamp: '2026-11-01T09:10:00.000Z' }),
      summaryRecord({ uuid: 's1', timestamp: '2026-11-01T09:10:02.000Z' }, 'old summary'),
      userRecord({ uuid: 'u2', timestamp: '2026-11-01T09:20:00.000Z' }, 'new rule'),
      boundaryRecord({ uuid: 'b2', timestamp: '2026-11-01T09:30:00.000Z' }),
      summaryRecord({ uuid: 's2', timestamp: '2026-11-01T09:30:02.000Z' }, 'new summary'),
      userRecord({ uuid: 'u3', timestamp: '2026-11-01T09:31:00.000Z' }, 'post'),
    ]);
    const pre = collectPreContext(transcript, 4);
    expect(pre.summaryBefore?.text).toBe('old summary');
    expect(pre.spans.map((span) => `${span.role}:${span.text}`)).toEqual([
      'summary:old summary',
      'user:new rule',
    ]);
  });

  it('uses the whole transcript when no summary precedes the boundary', () => {
    const transcript = transcriptOf([
      userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, 'a'),
      assistantRecord({ uuid: 'u2', timestamp: '2026-11-01T09:00:10.000Z' }, 'b'),
      boundaryRecord({ uuid: 'b1', timestamp: '2026-11-01T09:40:00.000Z' }),
    ]);
    const pre = collectPreContext(transcript, 2);
    expect(pre.spans.map((span) => span.text)).toEqual(['a', 'b']);
  });
});

describe('spansToText', () => {
  it('joins non-empty span text in order', () => {
    const transcript = transcriptOf([
      userRecord({ uuid: 'u1', timestamp: '2026-11-01T09:00:00.000Z' }, ' a '),
      assistantRecord({ uuid: 'u2', timestamp: '2026-11-01T09:00:10.000Z' }, 'b'),
    ]);
    expect(spansToText(transcript.spans)).toBe('a\nb');
  });
});
