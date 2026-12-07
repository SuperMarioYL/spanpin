#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError } from 'commander';
import pkg from '../package.json';
import {
  defaultClaudeDir,
  readTranscript,
  resolveTranscript,
  type ResolvedTranscript,
} from './transcript/reader.js';
import {
  latestBoundaryPair,
  spansToText,
} from './transcript/boundary.js';
import {
  addPin,
  loadManifest,
  normSha,
  recordBoundaryAudit,
  type BoundaryVerdictRecord,
  type PinMode,
  type PinSource,
} from './manifest/pins.js';
import { judgePresence, locateInPre } from './audit/presence.js';
import { installHooks, type HookScope } from './hooks/install.js';
import {
  listSnapshots,
  parseHookInput,
  readSnapshot,
  selectSnapshotBefore,
  writePreCompactSnapshot,
} from './hooks/channel.js';
import {
  renderAuditPanel,
  renderDoctorPanel,
  type AuditCounts,
  type AuditReport,
  type AuditRow,
  type DoctorFacts,
} from './report/panel.js';
import { htmlReportUnavailableMessage, reinjectUnavailableMessage } from './report/html.js';

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_USAGE = 2;
const EXIT_FAIL_CLOSED = 3;

export interface CliRuntime {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stdin: () => Promise<string>;
  now: () => Date;
  cliPath: string;
  nodePath: string;
  isTTY: boolean;
  env: NodeJS.ProcessEnv;
}

function readAllStdin(): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    process.stdin.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

export function createRuntime(overrides: Partial<CliRuntime> = {}): CliRuntime {
  const entry = process.argv[1];
  return {
    cwd: overrides.cwd ?? process.cwd(),
    stdout: overrides.stdout ?? ((text) => process.stdout.write(text)),
    stderr: overrides.stderr ?? ((text) => process.stderr.write(text)),
    stdin: overrides.stdin ?? readAllStdin,
    now: overrides.now ?? (() => new Date()),
    cliPath: overrides.cliPath ?? (entry ? resolve(entry) : fileURLToPath(import.meta.url)),
    nodePath: overrides.nodePath ?? process.execPath,
    isTTY: overrides.isTTY ?? Boolean(process.stdout.isTTY),
    env: overrides.env ?? process.env,
  };
}

interface CliOptions {
  project?: string;
  claudeDir?: string;
  transcript?: string;
  session?: string;
  json?: boolean;
  color?: boolean;
}

function projectDirOf(options: CliOptions, runtime: CliRuntime): string {
  return resolve(options.project ?? runtime.env['SPANPIN_PROJECT'] ?? runtime.cwd);
}

function claudeDirOf(options: CliOptions, runtime: CliRuntime): string {
  return resolve(options.claudeDir ?? defaultClaudeDir(runtime.env));
}

function colorOf(options: CliOptions, runtime: CliRuntime): boolean {
  return options.color !== false && runtime.isTTY && !runtime.env['NO_COLOR'];
}

function resolveFor(
  options: CliOptions,
  runtime: CliRuntime,
  projectDir: string,
): ResolvedTranscript {
  return resolveTranscript({
    cwd: projectDir,
    claudeDir: claudeDirOf(options, runtime),
    transcript: options.transcript,
    session: options.session,
  });
}

function displayPath(projectDir: string, path: string | null): string | null {
  if (!path) return null;
  const rel = relative(projectDir, path);
  return rel && !rel.startsWith('..') ? rel : path;
}

function formatPinSource(source: PinSource | undefined): string {
  if (!source) return 'declared manually';
  const parts = [source.session, source.turn, source.ts].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'declared manually';
}

async function commandAudit(options: CliOptions, runtime: CliRuntime): Promise<number> {
  const projectDir = projectDirOf(options, runtime);
  const manifest = loadManifest(projectDir);
  if (manifest.pins.length === 0) {
    runtime.stderr('spanpin: no pins declared. Run `spanpin pin "<constraint>"` first.\n');
    return EXIT_USAGE;
  }

  const resolved = resolveFor(options, runtime, projectDir);
  const transcript = await readTranscript(resolved.path);
  const pair = latestBoundaryPair(transcript);

  if (!pair) {
    const message = `no compact_boundary record found in ${resolved.path}; failing closed (no boundary inference)`;
    if (options.json) {
      runtime.stdout(`${JSON.stringify({ tool: 'spanpin', version: pkg.version, error: 'no_boundary', message }, null, 2)}\n`);
    } else {
      runtime.stdout(`spanpin audit\n  NO-GO  ${message}\n`);
    }
    return EXIT_FAIL_CLOSED;
  }

  if (!pair.summary || !pair.summary.text.trim()) {
    const message = `compact boundary at ${pair.boundary.timestamp ?? 'unknown time'} has no readable summary`;
    if (options.json) {
      runtime.stdout(`${JSON.stringify({ tool: 'spanpin', version: pkg.version, error: 'no_summary', message }, null, 2)}\n`);
    } else {
      runtime.stdout(`spanpin audit\n  NO-GO  ${message}\n`);
    }
    return EXIT_FAIL_CLOSED;
  }

  const snapshot = selectSnapshotBefore(projectDir, transcript.sessionId, pair.boundary.timestamp);
  const snapshotBody = snapshot ? readSnapshot(snapshot.path) : null;
  if (!snapshot || !snapshotBody || snapshotBody.spans.length === 0) {
    // Without a snapshot that provably precedes the boundary there is no honest
    // pre state. Reconstructing it from the transcript would silently audit the
    // post-compaction summary instead (out of scope for v0.2), so fail closed.
    const boundaryMs = pair.boundary.timestamp ? Date.parse(pair.boundary.timestamp) : Number.NaN;
    const reason = Number.isFinite(boundaryMs)
      ? `no pre-compaction snapshot for session ${transcript.sessionId} at or before ${pair.boundary.timestamp}`
      : `compact boundary at ${pair.boundary.timestamp ?? 'unknown time'} has no usable timestamp`;
    const message = `${reason}; run the PreCompact hook before compacting (no transcript reconstruction)`;
    if (options.json) {
      runtime.stdout(`${JSON.stringify({ tool: 'spanpin', version: pkg.version, error: 'no_pre_snapshot', message }, null, 2)}\n`);
    } else {
      runtime.stdout(`spanpin audit\n  NO-GO  ${message}\n`);
    }
    return EXIT_FAIL_CLOSED;
  }

  const preSpans = snapshotBody.spans;
  const prePath = displayPath(projectDir, snapshot.path);

  const preText = spansToText(preSpans);
  const postText = pair.summary.text;
  const counts: AuditCounts = { survived: 0, paraphrased: 0, laundered: 0, skipped: 0 };
  const rows: AuditRow[] = [];
  const verdicts: BoundaryVerdictRecord[] = [];

  for (const pin of manifest.pins) {
    const located = locateInPre(pin.text, preText);
    if (!located.found) {
      rows.push({
        pinId: pin.id,
        text: pin.text,
        mode: pin.mode,
        locatedInPre: false,
        status: null,
        recall: 0,
        evidence: located.evidence,
      });
      counts.skipped += 1;
      continue;
    }
    const verdict = judgePresence(pin.text, postText);
    rows.push({
      pinId: pin.id,
      text: pin.text,
      mode: pin.mode,
      locatedInPre: true,
      status: verdict.status,
      recall: verdict.recall,
      evidence: verdict.evidence,
    });
    counts[verdict.status] += 1;
    verdicts.push({ pin: pin.id, status: verdict.status, evidence: verdict.evidence });
  }

  const exitCode = counts.laundered > 0 ? EXIT_FINDINGS : EXIT_OK;
  const report: AuditReport = {
    session: transcript.sessionId,
    transcriptPath: resolved.path,
    boundaryAt: pair.boundary.timestamp,
    boundaryUuid: pair.boundary.uuid,
    trigger: pair.boundary.trigger,
    preSource: 'snapshot',
    prePath,
    preSpanCount: preSpans.length,
    postChars: postText.length,
    postSha: normSha(postText),
    rows,
    counts,
    exitCode,
  };

  recordBoundaryAudit(projectDir, {
    session: transcript.sessionId,
    uuid: pair.boundary.uuid,
    at: pair.boundary.timestamp,
    pre: prePath,
    trigger: pair.boundary.trigger,
    post_summary: report.postSha,
    verdicts,
  });

  if (options.json) {
    runtime.stdout(`${JSON.stringify(auditToJson(report), null, 2)}\n`);
  } else {
    runtime.stdout(renderAuditPanel(report, { color: colorOf(options, runtime) }));
  }
  return exitCode;
}

function auditToJson(report: AuditReport): Record<string, unknown> {
  return {
    tool: 'spanpin',
    version: pkg.version,
    session: report.session,
    transcript: report.transcriptPath,
    boundary: {
      at: report.boundaryAt,
      uuid: report.boundaryUuid,
      trigger: report.trigger,
    },
    pre: {
      source: report.preSource,
      path: report.prePath,
      span_count: report.preSpanCount,
      snapshot_available: true,
    },
    post: { chars: report.postChars, summary_sha: report.postSha },
    pins: report.rows.map((row) => ({
      pin: row.pinId,
      text: row.text,
      mode: row.mode,
      located_in_pre: row.locatedInPre,
      status: row.status,
      recall: Number(row.recall.toFixed(4)),
      evidence: row.evidence,
    })),
    counts: report.counts,
    exit_code: report.exitCode,
  };
}

async function commandDoctor(options: CliOptions, runtime: CliRuntime): Promise<number> {
  const projectDir = projectDirOf(options, runtime);
  const resolved = resolveFor(options, runtime, projectDir);
  const transcript = await readTranscript(resolved.path);
  const pair = latestBoundaryPair(transcript);
  const snapshots = listSnapshots(projectDir, transcript.sessionId);

  let preSource: 'snapshot' | 'transcript' | null = null;
  let prePath: string | null = null;
  let preSpans = pair?.preSpans ?? [];
  if (pair) {
    const snapshot = selectSnapshotBefore(projectDir, transcript.sessionId, pair.boundary.timestamp);
    if (snapshot) {
      const body = readSnapshot(snapshot.path);
      if (body && body.spans.length > 0) {
        preSpans = body.spans;
        preSource = 'snapshot';
        prePath = displayPath(projectDir, snapshot.path);
      }
    }
    if (!preSource) preSource = 'transcript';
  }

  const preText = spansToText(preSpans);
  const pins = loadManifest(projectDir).pins;
  const locatedPins = pins.filter((pin) => locateInPre(pin.text, preText).found).length;
  const summaryReadable = Boolean(pair?.summary?.text.trim());

  const reasons: string[] = [];
  if (!pair) {
    reasons.push('no compact_boundary record in transcript (fail closed; no inference)');
  } else {
    if (!summaryReadable) {
      reasons.push('compact boundary found but no readable summary record followed it');
    }
    if (preSpans.length === 0) {
      reasons.push('no pre-compaction spans available (snapshot empty and transcript prefix empty)');
    }
  }

  const verdict = pair && summaryReadable && preSpans.length > 0 ? 'GO' : 'NO-GO';
  const facts: DoctorFacts = {
    transcriptPath: displayPath(projectDir, resolved.path) ?? resolved.path,
    transcriptSource: resolved.source,
    sessionId: transcript.sessionId,
    spanCount: transcript.spans.length,
    parseErrors: transcript.parseErrors,
    boundaryAt: pair?.boundary.timestamp ?? null,
    boundaryUuid: pair?.boundary.uuid ?? null,
    trigger: pair?.boundary.trigger ?? 'unknown',
    preSource,
    prePath,
    preSpanCount: preSpans.length,
    snapshotFound: snapshots.length > 0,
    summaryReadable,
    summaryChars: pair?.summary?.text.length ?? 0,
    pinsTotal: pins.length,
    pinsLocated: locatedPins,
    pinsMissing: pins.length - locatedPins,
    verdict,
    reasons,
  };

  if (options.json) {
    runtime.stdout(`${JSON.stringify({ tool: 'spanpin', version: pkg.version, ...facts }, null, 2)}\n`);
  } else {
    runtime.stdout(renderDoctorPanel(facts, { color: colorOf(options, runtime) }));
  }
  return verdict === 'GO' ? EXIT_OK : EXIT_FINDINGS;
}

async function commandPin(
  text: string | undefined,
  options: CliOptions & { last?: boolean; mode?: string },
  runtime: CliRuntime,
): Promise<number> {
  const projectDir = projectDirOf(options, runtime);
  if (text && options.last) {
    runtime.stderr('spanpin: pass either a pin text or --last, not both.\n');
    return EXIT_USAGE;
  }
  const mode: PinMode = options.mode === 'pin' ? 'pin' : 'reinject';
  if (options.mode !== undefined && options.mode !== 'pin' && options.mode !== 'reinject') {
    runtime.stderr('spanpin: --mode must be reinject or pin.\n');
    return EXIT_USAGE;
  }

  let pinText = text?.trim() ?? '';
  let source: PinSource | undefined;
  if (options.last) {
    const resolved = resolveFor(options, runtime, projectDir);
    const transcript = await readTranscript(resolved.path);
    const last = [...transcript.spans]
      .reverse()
      .find((span) => span.role === 'user' && span.isHumanPrompt && !span.isMeta);
    if (!last) {
      runtime.stderr(`spanpin: no human user turn found in ${resolved.path}\n`);
      return EXIT_USAGE;
    }
    pinText = last.text;
    source = {
      session: transcript.sessionId,
      turn: last.uuid,
      ts: last.timestamp ?? runtime.now().toISOString(),
    };
  }

  if (!pinText) {
    runtime.stderr('spanpin: provide pin text, for example `spanpin pin "never rewrite the public API"`, or use --last.\n');
    return EXIT_USAGE;
  }

  const result = addPin(projectDir, pinText, { mode, source });
  const headline = result.created ? 'pinned' : 'already pinned';
  runtime.stdout(`spanpin ${headline} ${result.pin.id}\n`);
  runtime.stdout(`  text      ${result.pin.text}\n`);
  runtime.stdout(`  mode      ${result.pin.mode}\n`);
  runtime.stdout(`  norm_sha  ${result.pin.norm_sha}\n`);
  if (source) runtime.stdout(`  source    ${formatPinSource(source)}\n`);
  runtime.stdout(`  manifest  ${displayPath(projectDir, result.path) ?? result.path} (${result.total} pins)\n`);
  return EXIT_OK;
}

function commandInit(
  options: CliOptions & { scope?: string; dryRun?: boolean },
  runtime: CliRuntime,
): number {
  const projectDir = projectDirOf(options, runtime);
  const claudeDir = claudeDirOf(options, runtime);
  const scope = options.scope ?? 'both';
  if (scope !== 'user' && scope !== 'project' && scope !== 'both') {
    runtime.stderr('spanpin: --scope must be user, project or both.\n');
    return EXIT_USAGE;
  }
  const scopes: HookScope[] =
    scope === 'user' ? ['user'] : scope === 'project' ? ['project'] : ['user', 'project'];

  const results = installHooks({
    projectDir,
    claudeDir,
    cliPath: runtime.cliPath,
    nodePath: runtime.nodePath,
    scopes,
    dryRun: options.dryRun === true,
  });

  runtime.stdout('spanpin init\n');
  for (const result of results) {
    runtime.stdout(`  ${result.status.padEnd(16)} ${result.path}${result.createdFile ? ' (created)' : ''}\n`);
  }
  runtime.stdout(`  command          ${results[0]?.command ?? ''}\n`);
  if (options.dryRun) {
    runtime.stdout('  dry run          nothing written\n');
  } else {
    runtime.stdout('  next             restart Claude Code (or run /hooks), then pin a constraint\n');
  }
  return EXIT_OK;
}

async function commandHookPrecompact(runtime: CliRuntime): Promise<number> {
  // PreCompact stdout becomes newCustomInstructions and a non-zero exit can break
  // compaction. Stay silent and always succeed; failures surface in spanpin doctor.
  try {
    const raw = await runtime.stdin();
    const input = parseHookInput(raw);
    if (!input) return EXIT_OK;
    const projectDir = resolve(input.cwd ?? runtime.cwd);
    await writePreCompactSnapshot(input, { projectDir, now: runtime.now() });
  } catch {
    // deliberately swallowed
  }
  return EXIT_OK;
}

function isDirectInvocation(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === fileURLToPath(import.meta.url);
  }
}

export async function main(argv: string[], overrides: Partial<CliRuntime> = {}): Promise<number> {
  const runtime = createRuntime(overrides);
  let exitCode: number = EXIT_OK;

  const guarded =
    <Args extends unknown[]>(fn: (...args: Args) => Promise<number> | number) =>
    async (...args: Args): Promise<void> => {
      try {
        exitCode = await fn(...args);
      } catch (error) {
        exitCode = EXIT_USAGE;
        runtime.stderr(`spanpin: ${(error as Error).message}\n`);
      }
    };

  const program = new Command();
  program
    .name('spanpin')
    .description('Audit which pinned constraints survived Claude Code context compaction')
    .version(pkg.version)
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({
      writeOut: (text) => runtime.stdout(text),
      writeErr: (text) => runtime.stderr(text),
    });

  const projectOptions = (command: Command): Command =>
    command
      .option('--project <dir>', 'project directory (default: current directory)')
      .option('--claude-dir <dir>', 'Claude Code config directory (default: ~/.claude)')
      .option('--no-color', 'disable ANSI color');

  const transcriptOptions = (command: Command): Command =>
    projectOptions(command)
      .option('--transcript <path>', 'explicit transcript JSONL path')
      .option('--session <id>', 'session id to look up under the Claude projects directory')
      .option('--json', 'machine-readable JSON output');

  const doctorCommand = transcriptOptions(program.command('doctor'))
    .description('read the latest transcript, locate the compaction boundary, and print GO / NO-GO')
    .option('--latest', 'use the newest transcript (default behaviour)');
  doctorCommand.action(guarded(async () => commandDoctor(doctorCommand.opts<CliOptions>(), runtime)));

  const initCommand = projectOptions(program.command('init'))
    .description('install the PreCompact snapshot hook into Claude Code settings')
    .option('--scope <scope>', 'user | project | both', 'both')
    .option('--dry-run', 'show what would be written without changing settings');
  initCommand.action(
    guarded(() =>
      commandInit(initCommand.opts<CliOptions & { scope?: string; dryRun?: boolean }>(), runtime),
    ),
  );

  const pinCommand = transcriptOptions(program.command('pin'))
    .description('declare a constraint that must survive compaction')
    .argument('[text]', 'constraint text')
    .option('--last', 'pin the last human user turn in the transcript')
    .option('--mode <mode>', 'reinject | pin', 'reinject');
  pinCommand.action(
    guarded(async (text: string | undefined) =>
      commandPin(text, pinCommand.opts<CliOptions & { last?: boolean; mode?: string }>(), runtime),
    ),
  );

  const auditCommand = transcriptOptions(program.command('audit'))
    .description('compare declared pins before and after the latest compaction boundary');
  auditCommand.action(guarded(async () => commandAudit(auditCommand.opts<CliOptions>(), runtime)));

  program
    .command('reinject')
    .description('print or inject missing constraints (v0.3 / m3)')
    .action(
      guarded(() => {
        runtime.stdout(`${reinjectUnavailableMessage()}\n`);
        return EXIT_USAGE;
      }),
    );

  program
    .command('report')
    .description('render the audit report (v0.3 / m3)')
    .option('--html', 'write a self-contained HTML report')
    .action(
      guarded(() => {
        runtime.stdout(`${htmlReportUnavailableMessage()}\n`);
        return EXIT_USAGE;
      }),
    );

  program
    .command('hook', { hidden: true })
    .description('internal hook entrypoints')
    .command('precompact')
    .description('snapshot pre-compaction state (reads hook JSON on stdin)')
    .action(
      guarded(async () => commandHookPrecompact(runtime)),
    );

  try {
    await program.parseAsync(argv, { from: 'node' });
  } catch (error) {
    if (error instanceof CommanderError) {
      // Commander reports help/version through a zero exit code; every other
      // commander error (unknown command, unknown option, no arguments) is a
      // usage error. Map those to EXIT_USAGE so the documented table holds.
      return error.exitCode === 0 ? EXIT_OK : EXIT_USAGE;
    }
    runtime.stderr(`spanpin: ${(error as Error).message}\n`);
    return EXIT_USAGE;
  }
  return exitCode;
}

if (isDirectInvocation()) {
  const code = await main(process.argv);
  process.exitCode = code;
}
