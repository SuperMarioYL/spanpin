import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  addPin,
  loadManifest,
  manifestPath,
  normSha,
  normalizeText,
  parseManifest,
  recordBoundaryAudit,
  serializeManifest,
  type Manifest,
} from '../src/manifest/pins.js';
import { createTempDir, removeDir, SESSION } from './helpers.js';

describe('normalizeText', () => {
  it('normalizes width, case, punctuation and whitespace', () => {
    expect(normalizeText('  迁移只用　pnpm db:migrate，不要手写 SQL！ ')).toBe(
      '迁移只用 pnpm db migrate 不要手写 sql',
    );
    expect(normalizeText('UTC+8 / LOCAL_TIME')).toBe('utc 8 local time');
  });

  it('strips markup and emoji', () => {
    expect(normalizeText('**Never** `rm -rf` 🚨 the API')).toBe('never rm rf the api');
  });
});

describe('normSha', () => {
  it('is stable across formatting differences and differs for different text', () => {
    expect(normSha('不要修改 API')).toBe(normSha('  不要修改   api!! '));
    expect(normSha('不要修改 API')).not.toBe(normSha('可以修改 API'));
  });
});

describe('manifest persistence', () => {
  it('starts empty when no manifest exists', () => {
    const dir = createTempDir();
    try {
      const manifest = loadManifest(dir);
      expect(manifest).toEqual({ version: 1, pins: [], boundaries: [] });
    } finally {
      removeDir(dir);
    }
  });

  it('adds a pin, writes YAML, and deduplicates by normalized text', () => {
    const dir = createTempDir();
    try {
      const first = addPin(dir, '迁移只用 pnpm db:migrate，不要手写 SQL');
      expect(first.created).toBe(true);
      expect(first.pin).toMatchObject({
        mode: 'reinject',
        norm_sha: normSha('迁移只用 pnpm db:migrate，不要手写 SQL'),
      });
      expect(first.pin.id).toMatch(/^pin_[0-9a-f]{4}$/);

      const second = addPin(dir, ' 迁移只用   pnpm db:migrate 不要手写 SQL ');
      expect(second.created).toBe(false);
      expect(second.pin.id).toBe(first.pin.id);
      expect(loadManifest(dir).pins).toHaveLength(1);

      const raw = readFileSync(manifestPath(dir), 'utf8');
      expect(raw).toContain('version: 1');
      expect(raw).toContain('norm_sha:');
    } finally {
      removeDir(dir);
    }
  });

  it('records mode and source metadata', () => {
    const dir = createTempDir();
    try {
      const result = addPin(dir, '保持 public API 签名', {
        mode: 'pin',
        source: { session: SESSION, turn: 'u1', ts: '2026-11-01T09:00:00.000Z' },
      });
      expect(result.pin.mode).toBe('pin');
      expect(result.pin.source).toEqual({
        session: SESSION,
        turn: 'u1',
        ts: '2026-11-01T09:00:00.000Z',
      });
    } finally {
      removeDir(dir);
    }
  });

  it('rejects empty, punctuation-only, and invalid-mode pins', () => {
    const dir = createTempDir();
    try {
      expect(() => addPin(dir, '   ')).toThrow(/must not be empty/);
      expect(() => addPin(dir, '！！！')).toThrow(/letter or digit/);
      expect(() => addPin(dir, 'ok', { mode: 'sometimes' as 'pin' })).toThrow(/invalid pin mode/);
    } finally {
      removeDir(dir);
    }
  });

  it('recomputes a stale norm_sha from text on load', () => {
    const dir = createTempDir();
    try {
      addPin(dir, 'never rewrite the API');
      const manifest = loadManifest(dir);
      const pin = manifest.pins[0]!;
      pin.norm_sha = 'stale';
      const reparsed = parseManifest(serializeManifest(manifest));
      expect(reparsed.pins[0]!.norm_sha).toBe(normSha('never rewrite the API'));
    } finally {
      removeDir(dir);
    }
  });

  it('rejects an unknown manifest version and malformed verdicts', () => {
    expect(() => parseManifest('version: 2\npins: []\n')).toThrow(/version 2/);
    expect(() =>
      parseManifest(
        'version: 1\npins: []\nboundaries:\n  - session: s\n    verdicts:\n      - pin: p\n        status: maybe\n',
      ),
    ).toThrow(/status must be/);
  });
});

describe('recordBoundaryAudit', () => {
  it('replaces the entry for the same session and boundary instead of appending', () => {
    const dir = createTempDir();
    try {
      addPin(dir, 'keep this');
      recordBoundaryAudit(dir, {
        session: SESSION,
        uuid: 'b1',
        at: '2026-11-01T09:40:00.000Z',
        trigger: 'auto',
        post_summary: 'sha1',
        verdicts: [{ pin: 'pin_1', status: 'survived', evidence: 'x' }],
      });
      recordBoundaryAudit(dir, {
        session: SESSION,
        uuid: 'b1',
        at: '2026-11-01T09:40:00.000Z',
        trigger: 'auto',
        post_summary: 'sha2',
        verdicts: [{ pin: 'pin_1', status: 'laundered', evidence: 'y' }],
      });
      const manifest: Manifest = loadManifest(dir);
      expect(manifest.boundaries).toHaveLength(1);
      expect(manifest.boundaries[0]!.post_summary).toBe('sha2');
      expect(manifest.boundaries[0]!.verdicts[0]!.status).toBe('laundered');
    } finally {
      removeDir(dir);
    }
  });

  it('appends a second boundary for a different uuid', () => {
    const dir = createTempDir();
    try {
      recordBoundaryAudit(dir, { session: SESSION, uuid: 'b1', verdicts: [] });
      recordBoundaryAudit(dir, { session: SESSION, uuid: 'b2', verdicts: [] });
      expect(loadManifest(dir).boundaries).toHaveLength(2);
    } finally {
      removeDir(dir);
    }
  });

  it('keeps uuid-less boundaries apart by timestamp', () => {
    const dir = createTempDir();
    try {
      recordBoundaryAudit(dir, {
        session: SESSION,
        uuid: null,
        at: '2026-11-01T09:40:00.000Z',
        verdicts: [{ pin: 'pin_1', status: 'laundered', evidence: 'first' }],
      });
      recordBoundaryAudit(dir, {
        session: SESSION,
        uuid: null,
        at: '2026-11-01T10:40:00.000Z',
        verdicts: [{ pin: 'pin_1', status: 'survived', evidence: 'second' }],
      });
      const boundaries = loadManifest(dir).boundaries;
      expect(boundaries).toHaveLength(2);
      expect(boundaries.map((boundary) => boundary.at)).toEqual([
        '2026-11-01T09:40:00.000Z',
        '2026-11-01T10:40:00.000Z',
      ]);

      recordBoundaryAudit(dir, {
        session: SESSION,
        uuid: null,
        at: '2026-11-01T09:40:00.000Z',
        verdicts: [{ pin: 'pin_1', status: 'paraphrased', evidence: 'rerun' }],
      });
      const rerun = loadManifest(dir).boundaries;
      expect(rerun).toHaveLength(2);
      expect(rerun[0]!.verdicts[0]!.status).toBe('paraphrased');
    } finally {
      removeDir(dir);
    }
  });
});
