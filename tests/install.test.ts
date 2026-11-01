import { describe, expect, it } from 'vitest';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  HOOK_MARKER,
  hookCommandFor,
  installHooks,
  settingsPathFor,
} from '../src/hooks/install.js';
import { createTempDir, removeDir } from './helpers.js';

interface SettingsFile {
  hooks?: Record<string, unknown>;
  permissions?: unknown;
  [key: string]: unknown;
}

function readSettings(path: string): SettingsFile {
  return JSON.parse(readFileSync(path, 'utf8')) as SettingsFile;
}

function options(root: string) {
  return {
    projectDir: join(root, 'repo'),
    claudeDir: join(root, '.claude'),
    cliPath: '/opt/spanpin/bin/cli.js',
    nodePath: '/usr/local/bin/node',
    scopes: ['project'] as ('user' | 'project')[],
  };
}

function precompactEntries(settings: SettingsFile): unknown[] {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object') return [];
  const entries = (hooks as Record<string, unknown>)['PreCompact'];
  return Array.isArray(entries) ? entries : [];
}

describe('hookCommandFor', () => {
  it('quotes both interpreter and script paths', () => {
    expect(hookCommandFor('/opt/span pin/cli.js', '/usr/bin/node')).toBe(
      '"/usr/bin/node" "/opt/span pin/cli.js" hook precompact',
    );
  });
});

describe('installHooks', () => {
  it('creates settings and adds a PreCompact command hook', () => {
    const root = createTempDir();
    try {
      const opts = options(root);
      const results = installHooks(opts);
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ scope: 'project', status: 'added', createdFile: true });

      const settings = readSettings(settingsPathFor('project', opts.projectDir, opts.claudeDir));
      const entries = precompactEntries(settings);
      expect(entries).toHaveLength(1);
      expect(JSON.stringify(entries[0])).toContain(HOOK_MARKER);
    } finally {
      removeDir(root);
    }
  });

  it('appends without clobbering existing hooks or unrelated keys', () => {
    const root = createTempDir();
    try {
      const opts = options(root);
      const path = settingsPathFor('project', opts.projectDir, opts.claudeDir);
      mkdirSync(join(opts.projectDir, '.claude'), { recursive: true });
      const original = JSON.stringify(
        {
          permissions: { allow: ['Bash(ls:*)'] },
          hooks: {
            PreCompact: [
              { matcher: 'auto', hooks: [{ type: 'command', command: 'echo user-hook' }] },
            ],
            Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }],
          },
        },
        null,
        2,
      );
      writeFileSync(path, original);

      installHooks(opts);
      const settings = readSettings(path);
      expect(settings.permissions).toEqual({ allow: ['Bash(ls:*)'] });
      expect(precompactEntries(settings)).toHaveLength(2);
      expect(JSON.stringify(settings)).toContain('echo user-hook');
      expect(JSON.stringify(settings)).toContain('echo stop');
      expect(readFileSync(`${path}.bak`, 'utf8')).toBe(original);
    } finally {
      removeDir(root);
    }
  });

  it('writes through a symlinked settings file instead of replacing the link', () => {
    const root = createTempDir();
    try {
      const opts = options(root);
      const realPath = join(root, 'dotfiles', 'settings.json');
      mkdirSync(dirname(realPath), { recursive: true });
      const original = JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] } }, null, 2);
      writeFileSync(realPath, original);

      const linkPath = settingsPathFor('project', opts.projectDir, opts.claudeDir);
      mkdirSync(dirname(linkPath), { recursive: true });
      symlinkSync(realPath, linkPath);

      const results = installHooks(opts);
      expect(results[0]).toMatchObject({ status: 'added', createdFile: false });
      expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
      expect(readFileSync(realPath, 'utf8')).toContain(HOOK_MARKER);
      expect(readSettings(realPath).permissions).toEqual({ allow: ['Bash(ls:*)'] });
      expect(readFileSync(`${realPath}.bak`, 'utf8')).toBe(original);
    } finally {
      removeDir(root);
    }
  });

  it('refuses to edit a dangling settings symlink', () => {
    const root = createTempDir();
    try {
      const opts = options(root);
      const linkPath = settingsPathFor('project', opts.projectDir, opts.claudeDir);
      mkdirSync(dirname(linkPath), { recursive: true });
      symlinkSync(join(root, 'missing', 'settings.json'), linkPath);

      expect(() => installHooks(opts)).toThrow(/dangling symlink/);
      expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
    } finally {
      removeDir(root);
    }
  });

  it('is idempotent', () => {
    const root = createTempDir();
    try {
      const opts = options(root);
      installHooks(opts);
      const path = settingsPathFor('project', opts.projectDir, opts.claudeDir);
      const before = readFileSync(path, 'utf8');
      const results = installHooks(opts);
      expect(results[0]!.status).toBe('already-present');
      expect(readFileSync(path, 'utf8')).toBe(before);
    } finally {
      removeDir(root);
    }
  });

  it('updates a stale spanpin command in place without touching sibling hooks', () => {
    const root = createTempDir();
    try {
      const opts = options(root);
      const path = settingsPathFor('project', opts.projectDir, opts.claudeDir);
      mkdirSync(join(opts.projectDir, '.claude'), { recursive: true });
      writeFileSync(
        path,
        JSON.stringify(
          {
            hooks: {
              PreCompact: [
                {
                  matcher: 'auto',
                  hooks: [
                    { type: 'command', command: '"/old/node" "/old/cli.js" hook precompact' },
                    { type: 'command', command: 'echo user-hook' },
                  ],
                },
              ],
            },
          },
          null,
          2,
        ),
      );

      const results = installHooks(opts);
      expect(results[0]!.status).toBe('updated');
      const settings = readSettings(path);
      const entries = precompactEntries(settings);
      expect(entries).toHaveLength(1);
      const serialized = JSON.stringify(entries);
      expect(serialized).toContain('/opt/spanpin/bin/cli.js');
      expect(serialized).not.toContain('/old/cli.js');
      expect(serialized).toContain('echo user-hook');
      expect(serialized).toContain('"matcher":"auto"');
    } finally {
      removeDir(root);
    }
  });

  it('does not rewrite a stale command during a dry run', () => {
    const root = createTempDir();
    try {
      const opts = options(root);
      const path = settingsPathFor('project', opts.projectDir, opts.claudeDir);
      mkdirSync(join(opts.projectDir, '.claude'), { recursive: true });
      const original = JSON.stringify({
        hooks: {
          PreCompact: [{ hooks: [{ type: 'command', command: '"/old/node" "/old/cli.js" hook precompact' }] }],
        },
      });
      writeFileSync(path, original);

      const results = installHooks({ ...opts, dryRun: true });
      expect(results[0]!.status).toBe('would-update');
      expect(readFileSync(path, 'utf8')).toBe(original);
    } finally {
      removeDir(root);
    }
  });

  it('writes nothing in dry-run mode', () => {
    const root = createTempDir();
    try {
      const opts = { ...options(root), dryRun: true };
      const results = installHooks(opts);
      expect(results[0]!.status).toBe('would-add');
      expect(existsSync(settingsPathFor('project', opts.projectDir, opts.claudeDir))).toBe(false);
    } finally {
      removeDir(root);
    }
  });

  it('refuses to edit invalid JSON', () => {
    const root = createTempDir();
    try {
      const opts = options(root);
      const path = settingsPathFor('project', opts.projectDir, opts.claudeDir);
      mkdirSync(join(opts.projectDir, '.claude'), { recursive: true });
      writeFileSync(path, '{ invalid');
      expect(() => installHooks(opts)).toThrow(/invalid JSON/);
      expect(readFileSync(path, 'utf8')).toBe('{ invalid');
    } finally {
      removeDir(root);
    }
  });

  it('refuses to replace a hooks value of the wrong shape', () => {
    const root = createTempDir();
    try {
      const opts = options(root);
      const path = settingsPathFor('project', opts.projectDir, opts.claudeDir);
      mkdirSync(join(opts.projectDir, '.claude'), { recursive: true });
      writeFileSync(path, JSON.stringify({ hooks: [] }));
      expect(() => installHooks(opts)).toThrow(/"hooks" is not an object/);
    } finally {
      removeDir(root);
    }
  });

  it('can install into user and project scopes together', () => {
    const root = createTempDir();
    try {
      const opts = { ...options(root), scopes: ['user', 'project'] as ('user' | 'project')[] };
      const results = installHooks(opts);
      expect(results.map((result) => result.scope)).toEqual(['user', 'project']);
      expect(existsSync(settingsPathFor('user', opts.projectDir, opts.claudeDir))).toBe(true);
      expect(existsSync(settingsPathFor('project', opts.projectDir, opts.claudeDir))).toBe(true);
    } finally {
      removeDir(root);
    }
  });
});
