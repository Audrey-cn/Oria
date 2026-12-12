import { lstatSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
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

// On macOS fs.watch can return before its FSEvents stream is listening. Capture
// only profile names and settings metadata, never contents or runtime subtrees.
function profileSettingsStamp(profiles: string): string | undefined {
  try {
    const entries = readdirSync(profiles, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => {
        const files = ['config.yaml', 'profile.yaml', 'SOUL.md', '.env'].map((file) => {
          const stat = lstatSync(path.join(profiles, name, file), {
            bigint: true,
            throwIfNoEntry: false,
          });
          return stat && `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
        });
        return JSON.stringify([name, ...files]);
      });
    return entries.sort().join('\n');
  } catch {
    return undefined;
  }
}

/** One recursive profiles watch and one creation/replacement guard, without polling. */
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
        failedDirectories.clear();
        if (!recursive || event === 'rename') refresh();
        scheduleChange();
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
    if (!profilesWatch) {
      const verifyAttachment = process.platform === 'darwin' && debounceTimer === undefined;
      const before =
        verifyAttachment && profilesIdentity ? profileSettingsStamp(profiles) : undefined;
      if (profilesIdentity) profilesWatch = open(profiles, profilesIdentity, true);
      if (verifyAttachment && (profilesWatch || ancestorWatch)) {
        // Check once after attachment. A real notification replaces this timer
        // with the normal trailing debounce, so it can never emit a duplicate.
        debounceTimer = setTimeout(() => {
          debounceTimer = undefined;
          if (disposed) return;
          if (
            directoryIdentity(profiles) !== profilesIdentity ||
            (before !== undefined && profileSettingsStamp(profiles) !== before)
          ) {
            refresh();
            scheduleChange();
          }
        }, 400);
        debounceTimer.unref?.();
      }
    }
  };

  refresh();
  return {
    onChange(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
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
