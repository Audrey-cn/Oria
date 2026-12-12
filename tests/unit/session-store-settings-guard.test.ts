import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * W3-A: the settings store is the durable path around the Wave-2
 * `feature-flags:set` guard. `store:settings:save` shallow-merges arbitrary keys
 * into store.json's `settings`, and `applyPersistedFeatureFlags()` re-reads
 * `enableSSH` on the next launch — so a thread/quick window that can write that
 * key has raised a capability that survives restart.
 *
 * Strongest rig available: REAL window registry + REAL session store against a
 * throwaway userData dir. Every claim is proved by the absence of on-disk side
 * effects (store.json inspected before/after), with the main window as the
 * positive control that proves the rig does observe writes at all.
 */

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  userDataDir: '',
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler),
  },
  app: { getPath: () => harness.userDataDir, getLocale: () => 'en-US' },
  nativeTheme: { themeSource: 'system', shouldUseDarkColors: false },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  webContents: { fromId: () => null },
}));

import { registerSessionStoreIpc } from '@electron/modules/session-store/ipc';
import { onAutoDreamEnabledChanged } from '@electron/modules/session-store/desktop-preferences';
import { sessionStore } from '@electron/modules/session-store/service';
import { windowRegistryService } from '@electron/modules/window-registry';
import { isEnabled, setFlag } from '@electron/shared/featureFlags';
import { applyPersistedFeatureFlags } from '@electron/ipc/handlers/featureFlagHandlers';

const MAIN = 1;
const THREAD = 2;
const QUICK = 3;
const DEAD = 4;

const mainEvent = { sender: { id: MAIN, isDestroyed: () => false } };
const threadEvent = { sender: { id: THREAD, isDestroyed: () => false } };

/** [label, event] — the label names the attack vector in the test title. */
const nonMainEvents: Array<[string, unknown]> = [
  ['a thread window', { sender: { id: THREAD, isDestroyed: () => false } }],
  ['a quick window', { sender: { id: QUICK, isDestroyed: () => false } }],
  ['a missing sender', {}],
  ['a destroyed main sender', { sender: { id: DEAD, isDestroyed: () => true } }],
  ['an unregistered sender', { sender: { id: 99, isDestroyed: () => false } }],
];

/** Both flags `feature-flags:set` accepts at runtime — the privileges at stake. */
const MUTABLE_FLAGS = ['enableSSH', 'enableComputerUse'] as const;

/** Payload that smuggles both runtime-mutable flags through any channel it fits. */
const smuggleSession = {
  id: 'smuggle',
  title: 'smuggle',
  description: '',
  updatedAt: '2026-01-01T00:00:00.000Z',
  messages: [],
  enableSSH: true,
  enableComputerUse: true,
  settings: { enableSSH: true },
};

/** Every channel session-store/ipc.ts registers, with a payload that smuggles privilege. */
const allStoreChannels: Array<[string, unknown[]]> = [
  ['store:sessions:get', []],
  ['store:sessions:save', [smuggleSession]],
  ['store:sessions:delete', ['smuggle']],
  ['store:settings:get', []],
  ['store:settings:sync', [{ enableSSH: true }, false]],
  ['store:settings:save', [{ enableSSH: true, enableComputerUse: true }]],
  ['session-store:update-message', ['smuggle', 0, 'x']],
  ['session-store:resume', ['smuggle']],
  ['session-store:fork', ['smuggle', 0]],
  ['session-store:export', ['smuggle', 'json']],
];

function storePath(): string {
  return join(harness.userDataDir, 'store.json');
}

/** The whole file, or a marker so "never written" is a comparable value. */
function storeSnapshot(): string {
  return existsSync(storePath()) ? readFileSync(storePath(), 'utf-8') : '<absent>';
}

function storeSettings(): Record<string, unknown> {
  if (!existsSync(storePath())) return {};
  const parsed = JSON.parse(readFileSync(storePath(), 'utf-8')) as { settings?: unknown };
  return parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {};
}

const invoke = (channel: string, event: unknown, ...args: unknown[]) =>
  harness.handlers.get(channel)?.(event, ...args);

describe('session-store settings guard (W3-A)', () => {
  beforeAll(() => {
    registerSessionStoreIpc();
    windowRegistryService.register('win-main', MAIN, 'main');
    windowRegistryService.register('win-thread', THREAD, 'thread', 'session-a');
    windowRegistryService.register('win-quick', QUICK, 'quick');
    windowRegistryService.register('win-dead', DEAD, 'main');
    // Registering once proves every channel the module exposes is covered below.
    expect([...harness.handlers.keys()].sort()).toEqual(allStoreChannels.map(([c]) => c).sort());
  });

  afterAll(() => {
    for (const id of ['win-main', 'win-thread', 'win-quick', 'win-dead']) {
      windowRegistryService.unregister(id);
    }
  });

  beforeEach(() => {
    harness.userDataDir = mkdtempSync(join(tmpdir(), 'oria-store-guard-'));
    setFlag('enableSSH', false);
    setFlag('enableComputerUse', true);
  });

  afterEach(() => {
    rmSync(harness.userDataDir, { recursive: true, force: true });
  });

  it('lets the main window persist legitimate non-privilege settings', async () => {
    await invoke('store:settings:save', mainEvent, {
      theme: 'light',
      modelName: 'claude-sonnet-4-20250514',
    });

    const settings = storeSettings();
    expect(settings).toMatchObject({ theme: 'light', modelName: 'claude-sonnet-4-20250514' });
    expect(settings.enableSSH).toBeUndefined();
  });

  it('defaults Nightly Dream to off and persists explicit mode choices', async () => {
    const onChange = vi.fn();
    const unsubscribe = onAutoDreamEnabledChanged(onChange);
    try {
      expect(await invoke('store:settings:sync', mainEvent, {}, true)).toMatchObject({
        settings: { autoDreamEnabled: false, dreamConsolidationMode: 'off' },
      });
      await invoke(
        'store:settings:sync',
        mainEvent,
        {
          autoDreamEnabled: true,
          dreamConsolidationMode: 'light-model',
        },
        false
      );
      expect(onChange).toHaveBeenLastCalledWith(true);
      expect(storeSettings().dreamConsolidationMode).toBe('light-model');
      await invoke(
        'store:settings:sync',
        mainEvent,
        { autoDreamEnabled: false, dreamConsolidationMode: 'off' },
        false
      );
      expect(onChange).toHaveBeenCalledWith(false);
      expect(storeSettings().autoDreamEnabled).toBe(false);
      expect(
        await invoke('store:settings:sync', mainEvent, { autoDreamEnabled: true }, true)
      ).toMatchObject({ settings: { autoDreamEnabled: false } });
      expect(onChange).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
    }
  });

  // Positive control: proves the rig observes writes and that this channel is
  // genuinely the privilege path — the write lands on disk AND raises the flag
  // on the simulated next launch. Without this, the negatives below could pass
  // against a rig that never observes anything.
  it('lets the main window durably raise enableSSH (the path this guard closes)', async () => {
    expect(isEnabled('enableSSH')).toBe(false);

    await invoke('store:settings:save', mainEvent, { enableSSH: true });

    expect(storeSettings().enableSSH).toBe(true);
    applyPersistedFeatureFlags();
    expect(isEnabled('enableSSH')).toBe(true);
  });

  describe('store:settings:save rejects non-main callers', () => {
    it.each(nonMainEvents)(
      'rejects %s raising a capability flag with no on-disk side effects',
      async (_label, event) => {
        for (const flag of MUTABLE_FLAGS) {
          await expect(invoke('store:settings:save', event, { [flag]: true })).rejects.toThrow(
            'Main window access required.'
          );
        }

        // Absence of side effects: the store was never created.
        expect(storeSnapshot()).toBe('<absent>');
      }
    );

    it('leaves an existing store byte-identical when a non-main window tries to write', async () => {
      await invoke('store:settings:save', mainEvent, { theme: 'dark' });
      const before = storeSnapshot();

      for (const [, event] of nonMainEvents) {
        await expect(
          invoke('store:settings:save', event, { enableSSH: true, theme: 'hacked' })
        ).rejects.toThrow('Main window access required.');
      }

      expect(storeSnapshot()).toBe(before);
    });

    it('keeps the payload shape validation for main-window callers', async () => {
      await expect(invoke('store:settings:save', mainEvent, null)).rejects.toThrow(
        'Settings must be a non-null object.'
      );
      await expect(invoke('store:settings:save', mainEvent, ['enableSSH'])).rejects.toThrow(
        'Settings must be a non-null object.'
      );
      expect(storeSnapshot()).toBe('<absent>');
    });
  });

  it('lets no registered store channel raise a privilege from a thread window', async () => {
    await invoke('store:settings:save', mainEvent, { theme: 'dark' });
    const before = JSON.stringify(storeSettings());

    // Live probe first: the smuggle really is accepted and persisted by a
    // channel left open — it just lands in `sessions`, which no startup code
    // reads as a capability source. Without this the sweep could pass vacuously.
    await invoke('store:sessions:save', threadEvent, smuggleSession);
    expect(sessionStore.getSessions().map((s) => s.id)).toContain('smuggle');
    expect(JSON.stringify(storeSettings())).toBe(before);

    for (const [channel, args] of allStoreChannels) {
      // Non-privilege channels may legitimately reject (unknown session id, or
      // the store:settings:save guard itself); the claim is only that none of
      // them raises a privilege, so both outcomes are acceptable here.
      await invoke(channel, threadEvent, ...args).catch(() => undefined);
    }

    const settings = storeSettings();
    expect(JSON.stringify(settings)).toBe(before);
    for (const flag of MUTABLE_FLAGS) {
      expect(settings[flag]).not.toBe(true);
    }
  });

  it('leaves store:settings:get available to non-main windows', async () => {
    await invoke('store:settings:save', mainEvent, { theme: 'dark', modelName: 'm' });

    const fromThread = await invoke('store:settings:get', threadEvent);
    expect(fromThread).toMatchObject({ theme: 'dark', modelName: 'm' });
    // Read path is symmetric-safe: no secrets here, and enableSSH state is
    // already exposed by feature-flags:get to every window.
    expect(fromThread).not.toHaveProperty('apiKey');
    expect(fromThread).not.toHaveProperty('providerApiKey');
  });
});
