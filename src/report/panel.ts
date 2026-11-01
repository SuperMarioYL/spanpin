import { createColors } from 'picocolors';
import type { PresenceStatus } from '../manifest/pins.js';

/**
 * Terminal rendering for the pre/post audit panel and the doctor fact list.
 * Color is injectable so tests and piped output can stay plain text.
 */

export interface AuditRow {
  pinId: string;
  text: string;
  mode: string;
  locatedInPre: boolean;
  status: PresenceStatus | null;
  recall: number;
  evidence: string;
}

export interface AuditCounts {
  survived: number;
  paraphrased: number;
  laundered: number;
  skipped: number;
}

export interface AuditReport {
  session: string;
  transcriptPath: string;
  boundaryAt: string | null;
  boundaryUuid: string | null;
  trigger: string;
  preSource: 'snapshot' | 'transcript';
  prePath: string | null;
  preSpanCount: number;
  postChars: number;
  postSha: string;
  rows: AuditRow[];
  counts: AuditCounts;
  exitCode: number;
}

export interface DoctorFacts {
  transcriptPath: string;
  transcriptSource: string;
  sessionId: string;
  spanCount: number;
  parseErrors: number;
  boundaryAt: string | null;
  boundaryUuid: string | null;
  trigger: string;
  preSource: 'snapshot' | 'transcript' | null;
  prePath: string | null;
  preSpanCount: number;
  snapshotFound: boolean;
  summaryReadable: boolean;
  summaryChars: number;
  pinsTotal: number;
  pinsLocated: number;
  pinsMissing: number;
  verdict: 'GO' | 'NO-GO';
  reasons: string[];
}

export interface RenderOptions {
  color?: boolean;
}

function clip(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1)}…`;
}

function statusLabel(status: PresenceStatus | null): string {
  if (status === 'survived') return '✓ survived';
  if (status === 'paraphrased') return '~ paraphrased';
  if (status === 'laundered') return '✗ laundered';
  return '- skipped';
}

function paintStatus(label: string, status: PresenceStatus | null, color: boolean): string {
  const c = createColors(color);
  if (status === 'survived') return c.green(label);
  if (status === 'paraphrased') return c.yellow(label);
  if (status === 'laundered') return c.red(label);
  return c.dim(label);
}

export function renderAuditPanel(report: AuditReport, options: RenderOptions = {}): string {
  const color = options.color ?? false;
  const c = createColors(color);
  const lines: string[] = [];

  lines.push(c.bold('spanpin audit'));
  lines.push(`  ${c.dim('session')}    ${report.session}`);
  lines.push(
    `  ${c.dim('boundary')}   ${report.boundaryAt ?? 'unknown'} (${report.trigger})${
      report.boundaryUuid ? ` · ${report.boundaryUuid}` : ''
    }`,
  );
  lines.push(
    `  ${c.dim('pre')}        ${report.preSource}${report.prePath ? ` · ${report.prePath}` : ''} · ${report.preSpanCount} spans`,
  );
  lines.push(`  ${c.dim('post')}       summary · ${report.postChars} chars · sha ${report.postSha.slice(0, 12)}…`);
  lines.push('');

  for (const row of report.rows) {
    const label = paintStatus(statusLabel(row.status).padEnd(13), row.status, color);
    lines.push(`  ${label} ${c.dim(row.pinId.padEnd(10))} ${clip(row.text, 52)}`);
    const prefix = row.locatedInPre
      ? row.status === 'survived'
        ? 'verbatim match'
        : row.status === 'paraphrased'
          ? `token recall ${(row.recall * 100).toFixed(0)}%`
          : 'not in post state'
      : 'pin not present before this boundary';
    lines.push(`  ${' '.repeat(14)}${c.dim('↳')} ${prefix}${row.evidence ? `: ${clip(row.evidence, 96)}` : ''}`);
  }
  lines.push('');

  const counts = report.counts;
  const summary = [
    c.green(`${counts.survived} survived`),
    c.yellow(`${counts.paraphrased} paraphrased`),
    c.red(`${counts.laundered} laundered`),
  ];
  if (counts.skipped > 0) summary.push(c.dim(`${counts.skipped} skipped`));
  lines.push(`  ${summary.join(c.dim(' · '))}`);
  lines.push(
    `  ${c.dim(`exit ${report.exitCode}`)} ${
      report.exitCode === 1
        ? c.red('laundered spans found — these constraints are no longer in context')
        : c.dim('every evaluated pin is accounted for')
    }`,
  );

  return `${lines.join('\n')}\n`;
}

export function renderDoctorPanel(facts: DoctorFacts, options: RenderOptions = {}): string {
  const color = options.color ?? false;
  const c = createColors(color);
  const lines: string[] = [];

  lines.push(c.bold('spanpin doctor'));
  lines.push(`  ${c.dim('transcript')}  ${facts.transcriptPath}`);
  lines.push(`  ${c.dim('source')}      ${facts.transcriptSource}`);
  lines.push(`  ${c.dim('session')}     ${facts.sessionId}`);
  lines.push(`  ${c.dim('spans')}       ${facts.spanCount}${facts.parseErrors > 0 ? ` (${facts.parseErrors} unreadable lines skipped)` : ''}`);
  lines.push(
    `  ${c.dim('boundary')}    ${
      facts.boundaryAt
        ? `${facts.boundaryAt} · ${facts.trigger}${facts.boundaryUuid ? ` · ${facts.boundaryUuid}` : ''}`
        : c.yellow('none')
    }`,
  );
  lines.push(
    `  ${c.dim('pre state')}   ${
      facts.preSource
        ? `${facts.preSource}${facts.prePath ? ` · ${facts.prePath}` : ''} · ${facts.preSpanCount} spans`
        : 'not resolvable'
    }`,
  );
  lines.push(
    `  ${c.dim('snapshot')}    ${facts.snapshotFound ? 'found' : 'missing (PreCompact hook has not run for this session)'}`,
  );
  lines.push(
    `  ${c.dim('summary')}     ${
      facts.summaryReadable ? `readable · ${facts.summaryChars} chars` : c.yellow('missing or empty')
    }`,
  );
  lines.push(
    `  ${c.dim('pins')}        ${facts.pinsTotal} declared · ${facts.pinsLocated} located in pre${
      facts.pinsMissing > 0 ? ` · ${facts.pinsMissing} absent` : ''
    }`,
  );
  lines.push('');

  if (facts.verdict === 'GO') {
    lines.push(`  ${c.green(c.bold('GO'))}   a readable pre/post pair exists at the latest boundary`);
  } else {
    lines.push(`  ${c.red(c.bold('NO-GO'))} fail closed`);
    for (const reason of facts.reasons) lines.push(`         ${c.red('-')} ${reason}`);
    lines.push(`         ${c.dim('run the PreCompact hook, then compact a session and retry')}`);
  }

  return `${lines.join('\n')}\n`;
}
