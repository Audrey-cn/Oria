/**
 * Parent-death watchdog identity for spawned Oria Core children (R13-D01 F1).
 *
 * Mirrors the official Desktop contract in
 * `runtime/oria-engine/apps/desktop/electron/parent-process-identity.ts`
 * (the vendored file cannot be imported under `tsconfig.electron.json`'s
 * `rootDir: ./electron`), and is consumed by oria_core_cli's
 * `_start_parent_death_watchdog` (`web_server_lifecycle.py`). Keep the
 * semantics identical to the official helper:
 *
 * - `ORIA_CORE_PARENT_PID` is always the spawning process's own pid.
 * - Marker and nonce are atomic: a marker without a nonce (or vice versa)
 *   disarms the watchdog on the Python side (fail-safe keep-alive), so the
 *   helper throws on a half-specified pair instead of emitting one, and the
 *   PID-only fallback emits no marker/nonce keys at all (never empty strings).
 * - `winms:<ms>` is the only sanctioned marker format (Electron creation time
 *   in Unix ms, matched against the Python-side `win:` FILETIME probe). Do
 *   not invent a macOS/Linux marker format: their probes (`ps:`, `linux:`)
 *   can never match `winms:` and a mismatch is treated as conclusive
 *   PID-reuse evidence on Linux — a healthy backend would self-exit.
 */

export type ParentWatchdogEnv = {
  ORIA_CORE_PARENT_PID: string;
  ORIA_CORE_PARENT_START_MARKER?: string;
  ORIA_CORE_PARENT_NONCE?: string;
  /** Spawn tag consumed by oria_core_cli.process_identity (`v1:<install>:<purpose>:<spawner_pid>:<spawner_create_s>`). */
  ORIA_CORE_SPAWN?: string;
};

/**
 * Build the cross-runtime marker for Electron's own process without spawning
 * an OS helper. Electron reports milliseconds since the Unix epoch; the Python
 * watchdog converts its exact Windows FILETIME to the same representation.
 */
export function electronProcessStartMarker(
  pid: number,
  ownPid: number,
  creationTime: unknown
): string | null {
  if (pid !== ownPid || typeof creationTime !== 'number' || !Number.isFinite(creationTime)) {
    return null;
  }

  const milliseconds = Math.trunc(creationTime);

  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    return null;
  }

  return `winms:${milliseconds}`;
}

/**
 * Keep the watchdog's marker and nonce atomic. A failed marker probe degrades
 * to the legacy PID-only watchdog instead of preventing the backend spawn.
 */
export function parentWatchdogEnv(
  pid: number,
  startMarker: string | null,
  nonce: string
): ParentWatchdogEnv {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error('Parent watchdog requires a positive process ID.');
  }

  const env: ParentWatchdogEnv = { ORIA_CORE_PARENT_PID: String(pid) };
  env.ORIA_CORE_SPAWN = spawnTag(pid, startMarker);

  if (startMarker === null) {
    return env;
  }

  if (!startMarker || !nonce) {
    throw new Error('Parent watchdog marker and nonce must be non-empty.');
  }

  env.ORIA_CORE_PARENT_START_MARKER = startMarker;
  env.ORIA_CORE_PARENT_NONCE = nonce;

  return env;
}

/** Build the `ORIA_CORE_SPAWN` tag mirrored by oria_core_cli/process_identity.py. */
export function spawnTag(pid: number, startMarker: string | null): string {
  let createPart = '-';

  if (startMarker?.startsWith('winms:')) {
    const ms = Number(startMarker.slice('winms:'.length));

    if (Number.isFinite(ms) && ms > 0) {
      createPart = (ms / 1000).toFixed(3);
    }
  }

  return `v1:-:serve:${pid}:${createPart}`;
}

/**
 * Marker for the current (Electron/Node) parent process, or null where only
 * the PID-only identity is safe. `winms:` markers only exist on Windows
 * (Electron's `process.getCreationTime` + the Python-side `win:` FILETIME
 * normalization); macOS/Linux must pass null so the watchdog runs its
 * PID-only fallback instead of comparing against a marker format their
 * probes cannot reproduce.
 */
export function currentProcessStartMarker(
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform !== 'win32') return null;
  const creationTime = (process as { getCreationTime?: () => number | null }).getCreationTime?.();
  return electronProcessStartMarker(process.pid, process.pid, creationTime ?? null);
}
