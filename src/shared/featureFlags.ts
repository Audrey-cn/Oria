/**
 * Renderer-side feature flags. Mirrors the Electron feature flags
 * via a simple in-memory store synchronized from electronAPI.
 */

type FlagValue = boolean | string | number;

const FLAGS = new Map<string, FlagValue>();

export function setFlag(name: string, value: FlagValue) {
  FLAGS.set(name.toLowerCase(), value);
}

export function getFlag(name: string): FlagValue | undefined {
  return FLAGS.get(name.toLowerCase());
}

export function isEnabled(name: string): boolean {
  return FLAGS.get(name.toLowerCase()) === true;
}

/** Sync flags from Electron main process */
export async function syncFeatureFlags() {
  try {
    const api = window.electronAPI?.featureFlags;
    if (api?.getAll) {
      const flags = await api.getAll();
      for (const [name, value] of Object.entries(flags as Record<string, FlagValue>)) {
        FLAGS.set(name.toLowerCase(), value);
      }
    }
  } catch {
    /* non-Electron environment */
  }
}

// Default flags (overridden by IPC sync)
FLAGS.set('thread-detail-level-ui', true);
FLAGS.set('browser-annotation-enabled', true);
FLAGS.set('auto-compact-enabled', true);
FLAGS.set('sidebar-default-open', false);
