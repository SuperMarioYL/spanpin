import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';

/**
 * A pin is a constraint the user declared must survive compaction. Text is the
 * authoritative value; `norm_sha` is derived from it so a stale hash can never
 * outvote the text the user actually pinned.
 *
 * Normalization strips case, punctuation, markup and whitespace. That is
 * deliberately aggressive: a summary that keeps the words but changes their
 * formatting is still the same constraint.
 */

export type PinMode = 'reinject' | 'pin';
export type PresenceStatus = 'survived' | 'paraphrased' | 'laundered';

export interface PinSource {
  session?: string;
  turn?: string;
  ts?: string;
}

export interface Pin {
  id: string;
  text: string;
  norm_sha: string;
  mode: PinMode;
  source?: PinSource;
}

export interface BoundaryVerdictRecord {
  pin: string;
  status: PresenceStatus;
  evidence: string;
}

export interface BoundaryRecord {
  session: string;
  uuid?: string | null;
  at?: string | null;
  pre?: string | null;
  trigger?: string;
  post_summary?: string;
  verdicts: BoundaryVerdictRecord[];
}

export interface Manifest {
  version: 1;
  pins: Pin[];
  boundaries: BoundaryRecord[];
}

export const MANIFEST_VERSION = 1 as const;

export class ManifestError extends Error {
  override name = 'ManifestError';
}

export function manifestPath(projectDir: string): string {
  return join(projectDir, '.spanpin', 'manifest.yaml');
}

export function normalizeText(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function normSha(input: string): string {
  return createHash('sha256').update(normalizeText(input), 'utf8').digest('hex');
}

function pinIdFor(sha: string, taken: Set<string>): string {
  for (const length of [4, 6, 8, 12, 16, 64]) {
    const candidate = `pin_${sha.slice(0, Math.min(length, sha.length))}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `pin_${sha}`;
}

function emptyManifest(): Manifest {
  return { version: MANIFEST_VERSION, pins: [], boundaries: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function coerceMode(value: unknown): PinMode {
  if (value === 'pin' || value === 'reinject') return value;
  if (value === undefined) return 'reinject';
  throw new ManifestError(`invalid pin mode: ${String(value)} (expected reinject or pin)`);
}

function coerceSource(value: unknown): PinSource | undefined {
  if (!isRecord(value)) return undefined;
  const source: PinSource = {};
  if (typeof value['session'] === 'string') source.session = value['session'];
  if (typeof value['turn'] === 'string') source.turn = value['turn'];
  if (typeof value['ts'] === 'string') source.ts = value['ts'];
  return Object.keys(source).length > 0 ? source : undefined;
}

function coerceVerdict(value: unknown, index: number): BoundaryVerdictRecord {
  if (!isRecord(value)) throw new ManifestError(`boundaries[].verdicts[${index}] must be an object`);
  const pin = value['pin'];
  const status = value['status'];
  if (typeof pin !== 'string') {
    throw new ManifestError(`boundaries[].verdicts[${index}].pin must be a string`);
  }
  if (status !== 'survived' && status !== 'paraphrased' && status !== 'laundered') {
    throw new ManifestError(
      `boundaries[].verdicts[${index}].status must be survived, paraphrased or laundered`,
    );
  }
  return {
    pin,
    status,
    evidence: typeof value['evidence'] === 'string' ? value['evidence'] : '',
  };
}

function coerceBoundary(value: unknown, index: number): BoundaryRecord {
  if (!isRecord(value)) throw new ManifestError(`boundaries[${index}] must be an object`);
  if (typeof value['session'] !== 'string' || !value['session'].trim()) {
    throw new ManifestError(`boundaries[${index}].session must be a non-empty string`);
  }
  const verdicts = value['verdicts'];
  if (verdicts !== undefined && !Array.isArray(verdicts)) {
    throw new ManifestError(`boundaries[${index}].verdicts must be an array`);
  }
  return {
    session: value['session'],
    uuid: typeof value['uuid'] === 'string' ? value['uuid'] : null,
    at: typeof value['at'] === 'string' ? value['at'] : null,
    pre: typeof value['pre'] === 'string' ? value['pre'] : null,
    trigger: typeof value['trigger'] === 'string' ? value['trigger'] : undefined,
    post_summary: typeof value['post_summary'] === 'string' ? value['post_summary'] : undefined,
    verdicts: Array.isArray(verdicts) ? verdicts.map(coerceVerdict) : [],
  };
}

function coercePin(value: unknown, index: number): Pin {
  if (!isRecord(value)) throw new ManifestError(`pins[${index}] must be an object`);
  const text = value['text'];
  if (typeof text !== 'string' || !text.trim()) {
    throw new ManifestError(`pins[${index}].text must be a non-empty string`);
  }
  const mode = coerceMode(value['mode']);
  const source = coerceSource(value['source']);
  const id = typeof value['id'] === 'string' && value['id'].trim() ? value['id'] : undefined;
  const pin: Pin = {
    id: id ?? `pin_${normSha(text).slice(0, 4)}`,
    text,
    norm_sha: normSha(text),
    mode,
  };
  if (source) pin.source = source;
  return pin;
}

export function parseManifest(raw: string, path = 'manifest.yaml'): Manifest {
  let parsed: unknown;
  try {
    parsed = parse(raw);
  } catch (error) {
    throw new ManifestError(`cannot parse ${path}: ${(error as Error).message}`);
  }
  if (parsed === null || parsed === undefined) return emptyManifest();
  if (!isRecord(parsed)) throw new ManifestError(`${path} must contain a YAML mapping`);
  if (parsed['version'] !== MANIFEST_VERSION) {
    throw new ManifestError(
      `${path} has version ${String(parsed['version'])}; this build understands version ${MANIFEST_VERSION}`,
    );
  }
  const pinsRaw = parsed['pins'];
  if (pinsRaw !== undefined && !Array.isArray(pinsRaw)) {
    throw new ManifestError(`${path}: pins must be an array`);
  }
  const boundariesRaw = parsed['boundaries'];
  if (boundariesRaw !== undefined && !Array.isArray(boundariesRaw)) {
    throw new ManifestError(`${path}: boundaries must be an array`);
  }
  return {
    version: MANIFEST_VERSION,
    pins: Array.isArray(pinsRaw) ? pinsRaw.map(coercePin) : [],
    boundaries: Array.isArray(boundariesRaw) ? boundariesRaw.map(coerceBoundary) : [],
  };
}

export function loadManifest(projectDir: string): Manifest {
  const path = manifestPath(projectDir);
  if (!existsSync(path)) return emptyManifest();
  return parseManifest(readFileSync(path, 'utf8'), path);
}

export function serializeManifest(manifest: Manifest): string {
  return stringify(
    {
      version: manifest.version,
      pins: manifest.pins,
      boundaries: manifest.boundaries,
    },
    { lineWidth: 0 },
  );
}

export function saveManifest(projectDir: string, manifest: Manifest): string {
  const path = manifestPath(projectDir);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, serializeManifest(manifest), { mode: 0o600 });
  renameSync(tmp, path);
  return path;
}

export interface AddPinOptions {
  mode?: PinMode;
  source?: PinSource;
}

export interface AddPinResult {
  pin: Pin;
  created: boolean;
  total: number;
  path: string;
}

export function addPin(projectDir: string, text: string, options: AddPinOptions = {}): AddPinResult {
  const trimmed = text.trim();
  if (!trimmed) throw new ManifestError('pin text must not be empty');
  if (!normalizeText(trimmed)) {
    throw new ManifestError('pin text must contain at least one letter or digit');
  }
  const mode = options.mode ?? 'reinject';
  if (mode !== 'reinject' && mode !== 'pin') {
    throw new ManifestError(`invalid pin mode: ${String(mode)} (expected reinject or pin)`);
  }
  const sha = normSha(trimmed);
  const manifest = loadManifest(projectDir);
  const existing = manifest.pins.find((pin) => pin.norm_sha === sha);
  if (existing) {
    return {
      pin: existing,
      created: false,
      total: manifest.pins.length,
      path: manifestPath(projectDir),
    };
  }

  const taken = new Set(manifest.pins.map((pin) => pin.id));
  const pin: Pin = {
    id: pinIdFor(sha, taken),
    text: trimmed,
    norm_sha: sha,
    mode,
  };
  if (options.source) {
    const source: PinSource = {};
    if (options.source.session) source.session = options.source.session;
    if (options.source.turn) source.turn = options.source.turn;
    if (options.source.ts) source.ts = options.source.ts;
    if (Object.keys(source).length > 0) pin.source = source;
  }
  manifest.pins.push(pin);
  saveManifest(projectDir, manifest);
  return { pin, created: true, total: manifest.pins.length, path: manifestPath(projectDir) };
}

/**
 * Audit results replace the entry for the same boundary, so re-running audit is
 * idempotent instead of appending duplicate history. A boundary record without
 * a uuid is still a supported shape, so identity then falls back to its
 * timestamp: `null === null` would otherwise fold every uuid-less compaction of
 * a session into one record and overwrite the earlier verdicts.
 */
function sameBoundary(candidate: BoundaryRecord, entry: BoundaryRecord): boolean {
  if (candidate.session !== entry.session) return false;
  const candidateUuid = candidate.uuid ?? null;
  const entryUuid = entry.uuid ?? null;
  if (candidateUuid !== null || entryUuid !== null) return candidateUuid === entryUuid;
  return (candidate.at ?? null) === (entry.at ?? null);
}

export function recordBoundaryAudit(projectDir: string, entry: BoundaryRecord): string {
  const manifest = loadManifest(projectDir);
  const index = manifest.boundaries.findIndex((candidate) => sameBoundary(candidate, entry));
  if (index >= 0) manifest.boundaries[index] = entry;
  else manifest.boundaries.push(entry);
  return saveManifest(projectDir, manifest);
}
