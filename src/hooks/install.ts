import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Installs the PreCompact snapshot hook into Claude Code settings.
 *
 * Settings shape (Claude Code):
 *   { "hooks": { "PreCompact": [ { "matcher"?: "...", "hooks": [ { "type": "command", "command": "..." } ] } ] } }
 *
 * The installer only appends to the event's existing array. It never overwrites
 * another key or another hook, and running it twice is a no-op. Invalid JSON is a
 * hard error: silently replacing a user's settings would be worse than stopping.
 */

export type HookScope = 'user' | 'project';

export const HOOK_MARKER = 'hook precompact';

export interface InstallOptions {
  projectDir: string;
  claudeDir: string;
  cliPath: string;
  nodePath: string;
  scopes: HookScope[];
  dryRun?: boolean;
}

export type InstallStatus =
  | 'added'
  | 'updated'
  | 'already-present'
  | 'would-add'
  | 'would-update';

export interface InstallResult {
  scope: HookScope;
  path: string;
  status: InstallStatus;
  createdFile: boolean;
  command: string;
}

export class HookInstallError extends Error {
  override name = 'HookInstallError';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function quoteArg(path: string): string {
  return JSON.stringify(path);
}

export function hookCommandFor(cliPath: string, nodePath: string): string {
  return `${quoteArg(nodePath)} ${quoteArg(cliPath)} ${HOOK_MARKER}`;
}

export function settingsPathFor(scope: HookScope, projectDir: string, claudeDir: string): string {
  return scope === 'user'
    ? join(claudeDir, 'settings.json')
    : join(projectDir, '.claude', 'settings.json');
}

interface HookUpdate {
  found: boolean;
  changed: boolean;
}

/**
 * Finds our own PreCompact hook and updates its command when the CLI moved.
 * Other hooks in the same entry (and their matcher) are left untouched.
 */
function updateOwnHook(entries: unknown[], command: string): HookUpdate {
  let found = false;
  let changed = false;
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const inner = entry['hooks'];
    if (!Array.isArray(inner)) continue;
    for (const hook of inner) {
      if (!isRecord(hook)) continue;
      const existing = hook['command'];
      if (typeof existing !== 'string' || !existing.includes(HOOK_MARKER)) continue;
      found = true;
      if (existing !== command) {
        hook['command'] = command;
        changed = true;
      }
    }
  }
  return { found, changed };
}

export function installHookScope(
  scope: HookScope,
  options: InstallOptions,
): InstallResult {
  const path = settingsPathFor(scope, options.projectDir, options.claudeDir);
  const command = hookCommandFor(options.cliPath, options.nodePath);
  const createdFile = !existsSync(path);

  let settings: Record<string, unknown> = {};
  if (!createdFile) {
    let raw: string;
    try {
      raw = readFileSync(path, 'utf8');
    } catch (error) {
      throw new HookInstallError(`cannot read ${path}: ${(error as Error).message}`);
    }
    if (raw.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        throw new HookInstallError(
          `refusing to edit ${path}: invalid JSON (${(error as Error).message})`,
        );
      }
      if (!isRecord(parsed)) {
        throw new HookInstallError(`refusing to edit ${path}: expected a JSON object`);
      }
      settings = parsed;
    }
  }

  const hooksValue = settings['hooks'];
  if (hooksValue !== undefined && !isRecord(hooksValue)) {
    throw new HookInstallError(`refusing to edit ${path}: "hooks" is not an object`);
  }
  const hooks: Record<string, unknown> = isRecord(hooksValue) ? hooksValue : {};

  const precompact = hooks['PreCompact'];
  if (precompact !== undefined && !Array.isArray(precompact)) {
    throw new HookInstallError(`refusing to edit ${path}: hooks.PreCompact is not an array`);
  }
  const entries: unknown[] = Array.isArray(precompact) ? precompact : [];
  const update = updateOwnHook(entries, command);

  if (update.found && !update.changed) {
    return { scope, path, status: 'already-present', createdFile, command };
  }

  let status: InstallStatus;
  let nextSettings: Record<string, unknown>;
  if (update.found) {
    status = options.dryRun ? 'would-update' : 'updated';
    nextSettings = settings;
  } else {
    status = options.dryRun ? 'would-add' : 'added';
    const nextHooks = { ...hooks, PreCompact: [...entries, { hooks: [{ type: 'command', command }] }] };
    nextSettings = { ...settings, hooks: nextHooks };
  }

  if (options.dryRun) {
    return { scope, path, status, createdFile, command };
  }

  mkdirSync(dirname(path), { recursive: true });
  const mode = createdFile ? 0o644 : statSync(path).mode & 0o777;
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(nextSettings, null, 2)}\n`, { mode });
  renameSync(tmp, path);

  return { scope, path, status, createdFile, command };
}

export function installHooks(options: InstallOptions): InstallResult[] {
  const scopes = options.scopes.length > 0 ? options.scopes : (['user', 'project'] as HookScope[]);
  return scopes.map((scope) => installHookScope(scope, options));
}
