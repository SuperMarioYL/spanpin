import { describe, expect, it } from 'vitest';
import {
  renderAuditPanel,
  renderDoctorPanel,
  type AuditReport,
  type DoctorFacts,
} from '../src/report/panel.js';

function auditReport(): AuditReport {
  return {
    session: '8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f',
    transcriptPath: '/tmp/session.jsonl',
    boundaryAt: '2026-11-01T09:40:00.000Z',
    boundaryUuid: 'b1',
    trigger: 'auto',
    preSource: 'snapshot',
    prePath: '.spanpin/runs/s/pre-001.json',
    preSpanCount: 12,
    postChars: 142,
    postSha: '4d0e38e0b0a2e4f3f9db8a30f8b346fb',
    rows: [
      {
        pinId: 'pin_aaaa',
        text: '迁移只用 pnpm db:migrate，不要手写 SQL',
        mode: 'reinject',
        locatedInPre: true,
        status: 'survived',
        recall: 1,
        evidence: '迁移只用 pnpm db:migrate，不要手写 SQL。',
      },
      {
        pinId: 'pin_bbbb',
        text: '时间戳统一用 UTC',
        mode: 'reinject',
        locatedInPre: true,
        status: 'paraphrased',
        recall: 0.83,
        evidence: '时间戳统一使用 UTC 记录。',
      },
      {
        pinId: 'pin_cccc',
        text: '所有时间戳统一用 UTC，不要用本地时区',
        mode: 'reinject',
        locatedInPre: true,
        status: 'laundered',
        recall: 0,
        evidence: 'no matching span in post state',
      },
      {
        pinId: 'pin_dddd',
        text: '另一个会话的约束',
        mode: 'reinject',
        locatedInPre: false,
        status: null,
        recall: 0,
        evidence: 'not found in pre-compaction state',
      },
    ],
    counts: { survived: 1, paraphrased: 1, laundered: 1, skipped: 1 },
    exitCode: 1,
  };
}

describe('renderAuditPanel', () => {
  it('prints every verdict, evidence, counts and exit status', () => {
    const output = renderAuditPanel(auditReport());
    expect(output).toContain('spanpin audit');
    expect(output).toContain('survived');
    expect(output).toContain('paraphrased');
    expect(output).toContain('laundered');
    expect(output).toContain('skipped');
    expect(output).toContain('pin_aaaa');
    expect(output).toContain('token recall 83%');
    expect(output).toContain('not found in pre-compaction state');
    expect(output).toContain('1 survived · 1 paraphrased · 1 laundered · 1 skipped');
    expect(output).toContain('exit 1');
  });

  it('emits no ANSI escapes when color is disabled', () => {
    expect(renderAuditPanel(auditReport(), { color: false })).not.toContain('\u001b[');
  });

  it('emits ANSI escapes when color is enabled', () => {
    expect(renderAuditPanel(auditReport(), { color: true })).toContain('\u001b[');
  });
});

function doctorFacts(overrides: Partial<DoctorFacts> = {}): DoctorFacts {
  return {
    transcriptPath: '/tmp/session.jsonl',
    transcriptSource: 'explicit',
    sessionId: '8f3c1d2e-7a4b-4c5d-9e6f-0a1b2c3d4e5f',
    spanCount: 15,
    parseErrors: 0,
    boundaryAt: '2026-11-01T09:40:00.000Z',
    boundaryUuid: 'b1',
    trigger: 'auto',
    preSource: 'transcript',
    prePath: null,
    preSpanCount: 12,
    snapshotFound: false,
    summaryReadable: true,
    summaryChars: 142,
    pinsTotal: 3,
    pinsLocated: 3,
    pinsMissing: 0,
    verdict: 'GO',
    reasons: [],
    ...overrides,
  };
}

describe('renderDoctorPanel', () => {
  it('prints GO with the boundary facts', () => {
    const output = renderDoctorPanel(doctorFacts());
    expect(output).toContain('GO');
    expect(output).toContain('2026-11-01T09:40:00.000Z');
    expect(output).toContain('readable · 142 chars');
    expect(output).toContain('3 declared · 3 located in pre');
  });

  it('prints NO-GO with fail-closed reasons', () => {
    const output = renderDoctorPanel(
      doctorFacts({
        boundaryAt: null,
        boundaryUuid: null,
        preSource: null,
        preSpanCount: 0,
        summaryReadable: false,
        summaryChars: 0,
        verdict: 'NO-GO',
        reasons: ['no compact_boundary record in transcript (fail closed; no inference)'],
      }),
    );
    expect(output).toContain('NO-GO');
    expect(output).toContain('no compact_boundary record');
    expect(output).toContain('none');
  });
});
