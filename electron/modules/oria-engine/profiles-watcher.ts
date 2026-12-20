import { lstatSync, readdirSync, statSync, watch, type BigIntStats, type FSWatcher } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { OriaCoreProfilesChangedEvent } from './service-types';

export interface OriaCoreProfilesWatcher {
  onChange(listener: (event: OriaCoreProfilesChangedEvent) => void): () => void;
  notifyMutation(): void;
  dispose(): void;
}

interface DirectoryWatch {
  directory: string;
  identity: string;
  handle: FSWatcher;
}

function directoryIdentity(directory: string): string | undefined {
  try {
    const entry = statSync(directory);
    return entry.isDirectory() ? `${entry.dev}:${entry.ino}` : undefined;
  } catch {
    return undefined;
  }
}

const IGNORED_PROFILE_NOISE_RE =
  /^(?:logs|cache|state|sessions|tools|browser-profile|runtime|image_cache|audio_cache|plugin-update-checks)(?:\/|$)|\.(?:lock|log|wal|shm|journal|tmp)$|\.(?:db|sqlite3?)(?:-(?:wal|shm|journal))?$|^(?:provider_models_cache|models_dev_cache|gateway_state|channel_directory)\.json$|^cron\/(?:output(?:\/|$)|ticker_(?:heartbeat|last_success)$)/i;

function isNoisyProfilePath(filename: string | Buffer | null): boolean {
  if (filename === null) return false;
  const normalized = filename.toString().replace(/\\/g, '/');
  // The first component is the profile ID, even for profiles named "logs"
  // or "cache". Never lose a create/delete notification for a whole profile.
  const separator = normalized.indexOf('/');
  if (separator < 0) return false;
  const relative = normalized.slice(separator + 1);
  // Startup touches these directories without editing the settings in them.
  // Keep forwarding actual changes such as cron/jobs.json and custom hooks.
  return (
    /^(?:cron|hooks|pairing|memories|skills)$/i.test(relative) ||
    IGNORED_PROFILE_NOISE_RE.test(relative)
  );
}

const settings = ['config.yaml', 'profile.yaml', 'SOUL.md', '.env'];

function stamp(stat: BigIntStats | undefined) {
  return stat && `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

type Snapshot = Map<string, string | undefined>;

// Take the initial baseline before returning to the caller. Subsequent checks
// only read metadata, in bounded batches off the main thread.
function initialSnapshot(profiles: string): Snapshot {
  const result: Snapshot = new Map();
  try {
    for (const entry of readdirSync(profiles, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      result.set(entry.name, entry.name);
      for (const file of settings) {
        const key = path.join(entry.name, file);
        result.set(
          key,
          stamp(lstatSync(path.join(profiles, key), { bigint: true, throwIfNoEntry: false }))
        );
      }
    }
  } catch {
    // A missing or inaccessible directory can become available later.
  }
  return result;
}

async function readSnapshot(profiles: string, signal: AbortSignal): Promise<Snapshot> {
  const result: Snapshot = new Map();
  const entries = await readdir(profiles, { withFileTypes: true });
  for (const entry of entries) {
    if (signal.aborted) break;
    if (!entry.isDirectory()) continue;
    result.set(entry.name, entry.name);
    await Promise.all(
      settings.map(async (file) => {
        const key = path.join(entry.name, file);
        try {
          result.set(key, stamp(await lstat(path.join(profiles, key), { bigint: true })));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          result.set(key, undefined);
        }
      })
    );
  }
  return result;
}

/** One recursive profiles watch and one creation/replacement guard. */
export function createOriaCoreProfilesWatcher(oriaCoreHome: string): OriaCoreProfilesWatcher {
  const home = path.resolve(oriaCoreHome);
  const profiles = path.join(home, 'profiles');
  const listeners = new Set<(event: OriaCoreProfilesChangedEvent) => void>();
  const failedDirectories = new Set<string>();
  let profilesWatch: DirectoryWatch | undefined;
  let ancestorWatch: DirectoryWatch | undefined;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const close = (entry: DirectoryWatch | undefined) => {
    try {
      entry?.handle.close();
    } catch {
      // A concurrently removed directory may already have closed its native handle.
    }
  };

  const emit = (reason: OriaCoreProfilesChangedEvent['reason']) => {
    if (disposed) return;
    const event: OriaCoreProfilesChangedEvent = { reason, timestamp: Date.now() };
    for (const listener of listeners) listener(event);
  };

  const scheduleChange = () => {
    if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      emit('fs-watch');
    }, 400);
    debounceTimer.unref?.();
  };

  const open = (directory: string, identity: string, recursive: boolean) => {
    if (failedDirectories.has(directory)) return undefined;
    let entry: DirectoryWatch;
    try {
      const handle = watch(directory, { persistent: false, recursive }, (event, filename) => {
        if (disposed || (recursive ? profilesWatch : ancestorWatch) !== entry) return;
        if (recursive && isNoisyProfilePath(filename)) return;
        if (!recursive && filename !== null) {
          const nextComponent = path.relative(directory, profiles).split(path.sep)[0];
          const changedComponent = filename.toString().split(path.sep)[0];
          if (changedComponent !== nextComponent && changedComponent !== path.basename(directory)) {
            return;
          }
        }
        const key = filename?.toString();
        // Remember the version covered by this notification, even when the
        // asynchronous scan completes after the debounce window.
        if (recursive && key?.includes(path.sep) && baseline.has(key)) {
          try {
            const latest = lstatSync(path.join(profiles, key), {
              bigint: true,
              throwIfNoEntry: false,
            });
            const version = stamp(latest);
            if (recovered.has(key) && version === baseline.get(key)) return;
            baseline.set(key, version);
          } catch {
            // Forward ambiguous native events.
          }
          recovered.delete(key);
        }
        failedDirectories.clear();
        if (!recursive || event === 'rename') refresh();
        scheduleChange();
        // Fold the new baseline into this native event's debounce window.
        if (timer !== undefined) queueCheck(100);
        else if (monitor) checkAgain = true;
      });
      entry = { directory, identity, handle };
      handle.on('error', () => {
        if (disposed || (recursive ? profilesWatch : ancestorWatch) !== entry) return;
        failedDirectories.add(directory);
        if (recursive) profilesWatch = undefined;
        else ancestorWatch = undefined;
        close(entry);
        // Reuse an ancestor for future recovery; never spin on a failing path.
        refresh();
      });
      return entry;
    } catch {
      failedDirectories.add(directory);
      return undefined;
    }
  };

  const refreshAncestor = () => {
    // Watch the closest existing ancestor even while profiles is present: native
    // recursive watchers can keep following an old inode after directory replacement.
    let candidate = home;
    while (true) {
      const identity = directoryIdentity(candidate);
      if (identity && !failedDirectories.has(candidate)) {
        if (ancestorWatch?.directory === candidate && ancestorWatch.identity === identity) {
          return;
        }
        close(ancestorWatch);
        ancestorWatch = undefined;
        ancestorWatch = open(candidate, identity, false);
        if (ancestorWatch) return;
      }
      const parent = path.dirname(candidate);
      if (parent === candidate) break;
      candidate = parent;
    }
    close(ancestorWatch);
    ancestorWatch = undefined;
  };

  const refresh = () => {
    if (disposed) return;
    // Install a guard before taking the target snapshot, then check whether a
    // closer home ancestor appeared during attachment. Each pass can advance
    // one path component; the bound also stops churn from concurrent replacement.
    const maxAncestorPasses = home.split(path.sep).length + 1;
    for (let pass = 0; pass < maxAncestorPasses; pass += 1) {
      const previous = ancestorWatch;
      refreshAncestor();
      if (ancestorWatch === previous) break;
    }

    const profilesIdentity = directoryIdentity(profiles);
    if (profilesWatch && profilesWatch.identity !== profilesIdentity) {
      close(profilesWatch);
      profilesWatch = undefined;
    }
    if (!profilesWatch && profilesIdentity) profilesWatch = open(profiles, profilesIdentity, true);
  };

  // FSEvents may batch writes for seconds even after successful attachment.
  // A single loop per subscribed watcher reconciles missing events and inode changes.
  let monitor: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let baseline: Snapshot = new Map();
  let identity: string | undefined;
  let checkAgain = false;
  const recovered = new Set<string>();

  const reconcile = async (signal: AbortSignal) => {
    timer = undefined;
    checkAgain = false;
    try {
      const directory = await stat(profiles).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        return undefined;
      });
      if (signal.aborted) return;
      const nextIdentity = directory?.isDirectory()
        ? `${directory.dev}:${directory.ino}`
        : undefined;
      const next = nextIdentity ? await readSnapshot(profiles, signal) : new Map<string, string>();
      // A native notification during this scan may have advanced the baseline.
      // The queued follow-up must compare against that version, not a stale read.
      if (signal.aborted || checkAgain) return;
      const replaced = nextIdentity !== identity;
      if (replaced) {
        failedDirectories.clear();
        refresh();
        recovered.clear();
      }
      for (const key of recovered) {
        if (!next.has(key)) recovered.delete(key);
      }
      let changed = replaced || baseline.size !== next.size;
      for (const key of new Set([...baseline.keys(), ...next.keys()])) {
        if (baseline.get(key) === next.get(key)) continue;
        changed = true;
        if (key.includes(path.sep) && next.has(key)) recovered.add(key);
      }
      baseline = next;
      identity = nextIdentity;
      if (changed && debounceTimer === undefined) scheduleChange();
    } catch {
      // Keep the last complete snapshot across transient read failures.
    } finally {
      if (!signal.aborted) queueCheck(checkAgain ? 100 : 1000);
    }
  };

  const queueCheck = (delay: number) => {
    if (!monitor) return;
    const { signal } = monitor;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => void reconcile(signal), delay);
    timer.unref?.();
  };

  const stopMonitor = () => {
    monitor?.abort();
    monitor = undefined;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    baseline.clear();
    recovered.clear();
  };

  refresh();
  return {
    onChange(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      if (process.platform === 'darwin' && !monitor) {
        monitor = new AbortController();
        identity = directoryIdentity(profiles);
        baseline = identity ? initialSnapshot(profiles) : new Map();
        queueCheck(400);
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) stopMonitor();
      };
    },
    notifyMutation() {
      if (disposed) return;
      failedDirectories.clear();
      refresh();
      emit('mutation');
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopMonitor();
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      debounceTimer = undefined;
      close(profilesWatch);
      close(ancestorWatch);
      profilesWatch = undefined;
      ancestorWatch = undefined;
      listeners.clear();
      failedDirectories.clear();
    },
  };
}
