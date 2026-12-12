import { ipcMain } from 'electron';
import {
  getFlag,
  setFlag,
  isEnabled,
  registerDefaultFlags,
  hasEnvFlagOverride,
  readEnvFeatureFlags,
} from '../../shared/featureFlags';
import { sessionStore } from '../../modules/session-store/service';
import { windowRegistryService } from '../../modules/window-registry';

type FlagValue = boolean | string | number;
const RUNTIME_MUTABLE_FLAGS: Record<string, string> = {
  enablecomputeruse: 'enableComputerUse',
  enablessh: 'enableSSH',
};

type FeatureFlagIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function assertMainWindowAuthorized(event: FeatureFlagIpcEvent | null | undefined): void {
  const sender = event?.sender;
  if (
    sender?.isDestroyed?.() === true ||
    typeof sender?.id !== 'number' ||
    windowRegistryService.getByWebContentsId(sender.id)?.type !== 'main'
  ) {
    throw new Error('Main window access required.');
  }
}

/** Disable SSH when persisted settings cannot be read. Never log store contents. */
function failSshClosed(): void {
  setFlag('enableSSH', false);
  console.warn('[feature-flags] enableSSH: persisted settings unusable; disabling SSH');
}

/**
 * Re-apply persisted capability-flag choices (settings store) at startup,
 * before any IPC consumer checks `isEnabled`.
 *
 * Precedence at startup: ORIA_FLAG_* / NEW_CC_FLAG_* override > persisted user choice >
 * built-in default (enableSSH on). Runtime `feature-flags:set` toggles take
 * effect immediately and also save SSH choices for the next startup.
 *
 * Fail closed: this runs at the very top of registerIpcHandlers, so a store
 * that parses but has no/invalid `settings` (e.g. `{"settings": null}` or a
 * top-level JSON array) must never throw and abort IPC registration — the
 * capability is disabled and a short fixed warning is logged without
 * any store.json contents (even JSON.parse errors can quote file content).
 */
export function applyPersistedFeatureFlags(): void {
  try {
    if (hasEnvFlagOverride('enableSSH')) return;
    const settings: unknown = sessionStore.getSettings({ strict: true });
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      failSshClosed();
      return;
    }
    const storedSsh = (settings as { enableSSH?: unknown }).enableSSH;
    if (typeof storedSsh === 'boolean') {
      setFlag('enableSSH', storedSsh);
    } else if (Object.hasOwn(settings, 'enableSSH')) {
      failSshClosed();
    }
  } catch {
    failSshClosed();
  }
}

export function registerFeatureFlagHandlers(): void {
  registerDefaultFlags({});

  ipcMain.handle('feature-flags:get-all', async () => {
    const allFlags = readEnvFeatureFlags();
    const knownFlags = [
      'enablecomputeruse',
      'enablebrowser',
      'enablessh',
      'experimentalskillinjection',
      'experimentalmcp',
      'autocompactenabled',
      'browserannotationenabled',
      'threaddetaillevelui',
      'sidebardefaultopen',
    ];
    for (const name of knownFlags) {
      const val = getFlag(name);
      if (val !== undefined) allFlags[name] = val;
    }
    return allFlags;
  });

  // Reads stay open to every window: flags are non-secret UI configuration and
  // the shared renderer (thread/quick windows get the full preload) reads them
  // to decide what to render. Only the mutation below is main-window-only.
  ipcMain.handle('feature-flags:get', async (_event, name: string) => {
    return getFlag(name);
  });

  ipcMain.handle('feature-flags:is-enabled', async (_event, name: string) => {
    return isEnabled(name);
  });

  ipcMain.handle('feature-flags:set', async (event, name: string, value: FlagValue) => {
    // Runtime toggles gate capability IPC (SSH, Computer Use), so a thread or
    // quick window must not be able to flip them on for itself.
    assertMainWindowAuthorized(event);
    const normalizedName = typeof name === 'string' ? name.toLowerCase() : '';
    if (!Object.hasOwn(RUNTIME_MUTABLE_FLAGS, normalizedName) || typeof value !== 'boolean') {
      throw new Error('This feature flag cannot be changed at runtime.');
    }
    const canonicalName = RUNTIME_MUTABLE_FLAGS[normalizedName];
    setFlag(canonicalName, value);
    if (canonicalName === 'enableSSH') {
      try {
        sessionStore.saveSettings({ enableSSH: value });
      } catch {
        console.warn('[feature-flags] Could not save the enableSSH setting');
      }
    }
    return true;
  });
}
