import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Recorded PIDs of `oria_core_cli.main serve` sidecar children spawned by THIS process
 * (R13-D01 F3). The lifecycle quit path reaps them as a last resort when the
 * 5s cleanup budget runs out (or before the hard `app.exit` fallback), so a
 * quit that loses the stop() race can never reparent a live serve and leave
 * it running.
 *
 * Only PIDs this process spawned and recorded are ever signalled — never by
 * name, never a pkill. Entries are released the moment the child's exit
 * event fires, so the reap window only covers children that were alive at
 * the last observation.
 */

const recorded = new Set<number>();

export function recordOriaCoreSidecarPid(pid: number): void {
  if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) recorded.add(pid);
}

export function releaseOriaCoreSidecarPid(pid: number): void {
  recorded.delete(pid);
}

export function listOriaCoreSidecarPids(): number[] {
  return [...recorded];
}

function signalPid(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    // ESRCH (already gone) or EPERM: nothing else we may legally do.
    recorded.delete(pid);
    return false;
  }
}

/**
 * SIGTERM every recorded sidecar PID, then SIGKILL the ones that survived a
 * short grace. Resolves after the final signals, so callers can gate a hard
 * exit on it. No-op when nothing is recorded.
 */
export async function reapOriaCoreSidecarPids(options: { graceMs?: number } = {}): Promise<void> {
  const graceMs = Math.min(5_000, Math.max(0, options.graceMs ?? 500));
  const survivors = [...recorded].filter((pid) => signalPid(pid, 'SIGTERM'));
  if (!survivors.length) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      for (const pid of survivors) {
        // The child's exit handler releases the pid when SIGTERM already
        // reaped it. Never SIGKILL a pid we no longer record: it may have
        // been reused during the grace window.
        if (!recorded.has(pid)) continue;
        signalPid(pid, 'SIGKILL');
        recorded.delete(pid);
      }
      resolve();
    }, graceMs);
    timer.unref?.();
  });
}

export interface SidecarOwnership {
  pid: number;
  startMarker: string;
  parentPid?: number;
  parentStartMarker?: string | null;
}

function validPid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0;
}

function validOwnership(value: unknown): value is SidecarOwnership {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<SidecarOwnership>;
  return (
    validPid(entry.pid) &&
    entry.pid !== process.pid &&
    typeof entry.startMarker === 'string' &&
    /^\d+$/.test(entry.startMarker) &&
    (entry.parentPid === undefined || validPid(entry.parentPid)) &&
    (entry.parentStartMarker == null || /^\d+$/.test(entry.parentStartMarker))
  );
}

/** Use one immutable record per child so independent Desktop processes never overwrite a ledger. */
export async function persistSidecarOwnership(directory: string, entry: SidecarOwnership) {
  if (!validOwnership(entry)) throw new Error('Invalid sidecar ownership');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, `${randomUUID()}.json`);
  const temporary = `${file}.tmp`;
  await writeFile(temporary, JSON.stringify(entry), { flag: 'wx', mode: 0o600 });
  try {
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
  return () => unlink(file).catch(() => {});
}

export async function reapPersistedSidecars(
  directory: string,
  reap: (entry: SidecarOwnership, signal: AbortSignal) => Promise<boolean>,
  signal: AbortSignal,
  budgetMs = 5_000
): Promise<void> {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(budgetMs)]);
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const file of files) {
    if (budget.aborted) return;
    if (!file.endsWith('.json')) continue;
    const path = join(directory, file);
    let raw: string;
    try {
      raw = await readFile(path, { encoding: 'utf8', signal: budget });
    } catch {
      continue;
    }
    let entry: unknown;
    try {
      entry = JSON.parse(raw) as unknown;
    } catch {
      // Leave the original contents available for diagnosis.
    }
    if (!validOwnership(entry)) {
      await rename(path, `${path}.corrupt`).catch(() => {});
      continue;
    }
    if (await reap(entry, budget).catch(() => false)) await unlink(path).catch(() => {});
  }
}
