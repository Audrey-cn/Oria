/**
 * Pure helpers for the settings default-project-dir trio bridge (F16).
 *
 * The official Hermes Desktop exposes a `settings` preload trio that lets
 * the sessions-settings screen choose a "Default project directory":
 *
 * 1. get — `{ dir, defaultLabel, resolvedCwd }`: the persisted directory
 *    (null = "no preference"), the home dir label the UI shows for the
 *    default entry, and the effective cwd the next session spawn would
 *    resolve given the current preference.
 * 2. set — normalize the renderer input (trim; non-string/blank clears),
 *    create the directory when one is given, persist it, and echo the
 *    resulting value back.
 * 3. pick — the native directory chooser seeded at the persisted dir (or
 *    home), reporting cancel vs the chosen path.
 *
 * Ported from the official Hermes Desktop implementation
 * (`runtime/oria-engine/apps/desktop/electron/main.ts` ~L3809-3905 and
 * ~L11476-11512): same persistence file and payload shapes, same read
 * validation chain (non-empty string → resolve → must exist → else null),
 * same set normalization and mkdir-before-persist order with the official
 * `Could not create directory: …` wording, same dialog options. Everything
 * decision-critical lives here as pure logic over injected ports so the
 * validation, the normalization, and the cwd resolution chain are
 * unit-testable without booting Electron; the real userData store, fs,
 * dialog, and IPC registration live in `./ipc.ts`.
 */

import path from 'node:path';

// ─── Persistence ──────────────────────────────────────────────────────────

/** Official file name under `app.getPath('userData')` (main.ts ~L3869). */
export const PROJECT_DIR_CONFIG_FILE = 'project-dir.json';

/** Persisted shape of `project-dir.json` (`{}` when cleared). */
export interface PersistedProjectDir {
  dir: string;
}

/**
 * Official read semantics (main.ts `readDefaultProjectDir`): the persisted
 * `dir` must be a non-empty string, is resolved against the process cwd,
 * and MUST exist as a directory — anything else (missing file, malformed
 * JSON, empty/whitespace dir, vanished directory) means "no preference,
 * fall back to the usual chain" and yields null.
 */
export function parsePersistedProjectDir(
  json: string | null,
  directoryExists: (dir: string) => boolean
): string | null {
  if (json === null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed !== null && typeof parsed === 'object') {
      const dir = (parsed as PersistedProjectDir).dir;
      if (typeof dir === 'string' && dir.trim()) {
        const resolved = path.resolve(dir);
        if (directoryExists(resolved)) {
          return resolved;
        }
      }
    }
  } catch {
    // Missing / unreadable / malformed → no preference.
  }
  return null;
}

/**
 * Official write shape (main.ts `writeDefaultProjectDir`): a set dir
 * persists as `{ dir: path.resolve(dir) }`; clearing persists `{}`.
 */
export function serializeProjectDir(dir: string | null): string {
  const payload = dir ? ({ dir: path.resolve(dir) } satisfies PersistedProjectDir) : {};
  return JSON.stringify(payload, null, 2);
}

// ─── Set-input normalization ──────────────────────────────────────────────

/**
 * Official set normalization (main.ts ~L11485): a non-empty string trims
 * to the value to persist; ANY other input (non-string, empty, whitespace)
 * clears the preference.
 */
export function normalizeProjectDirInput(dir: unknown): string | null {
  return typeof dir === 'string' && dir.trim() ? dir.trim() : null;
}

// ─── Effective-cwd resolution chain ───────────────────────────────────────

/** Env hint the official chain honors in packaged and dev builds alike. */
export const DEFAULT_PROJECT_DIR_ENV = 'ORIA_CORE_DESKTOP_CWD';

/** npm dev-launch hint the official chain honors only when NOT packaged. */
export const DEV_INIT_CWD_ENV = 'INIT_CWD';

/** Official dialog title for the directory chooser. */
export const PICK_DIALOG_TITLE = 'Choose default project directory';

/** Official dialog properties for the directory chooser. */
export const PICK_DIALOG_PROPERTIES = ['openDirectory', 'createDirectory'] as const;

/**
 * The environment surface the cwd chain needs (injected for testing):
 * home dir, env lookup, the process cwd, and the packaged flag.
 */
export interface EffectiveCwdEnvPort {
  homeDir(): string;
  env(name: string): string | undefined;
  processCwd(): string;
  isPackaged(): boolean;
}

/**
 * New CC adaptation of the official `resolveOriaCoreCwd()` (main.ts
 * ~L3809-3842): the effective cwd a new session spawn would resolve given
 * the current preference. The official candidate order is preserved —
 * persisted default dir, `ORIA_CORE_DESKTOP_CWD` env hint, then (dev builds
 * only) `INIT_CWD` and `process.cwd()`, then home — each candidate must
 * resolve to an existing directory, and home is the final fallback.
 *
 * Documented deviations from the official chain: New CC has no install-root
 * registry, so the `isPackagedInstallPath` skip is omitted (the candidates
 * it guards — `process.cwd()` / `INIT_CWD` — are already excluded in
 * packaged builds, and the remaining candidates are an explicit user
 * choice or home), and the official dev-only `SOURCE_REPO_ROOT` candidate
 * is omitted (in New CC dev launches `process.cwd()` already is the repo
 * root). See the module README for the full adaptation note.
 */
export function resolveEffectiveCwd(
  defaultDir: string | null,
  env: EffectiveCwdEnvPort,
  directoryExists: (dir: string) => boolean
): string {
  const candidates: Array<string | null | undefined> = [
    defaultDir,
    env.env(DEFAULT_PROJECT_DIR_ENV),
    env.isPackaged() ? null : env.env(DEV_INIT_CWD_ENV),
    env.isPackaged() ? null : env.processCwd(),
    env.homeDir(),
  ];

  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = path.resolve(String(candidate));
    if (directoryExists(resolved)) {
      return resolved;
    }
  }

  return env.homeDir();
}
