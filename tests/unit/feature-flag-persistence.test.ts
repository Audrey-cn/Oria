import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The SSH toggle IPC writes the user's choice to store.json.
// applyPersistedFeatureFlags() re-applies it at startup before IPC checks isEnabled.
// Precedence: NEW_CC_FLAG_* env override > persisted choice > default (on).

let userDataDir = '';
const handlers = new Map<string, (...args: unknown[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    },
  },
  app: {
    getPath: () => userDataDir,
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => (id === 1 ? { type: 'main' } : undefined),
  },
}));

async function freshModules() {
  vi.resetModules();
  const flags = await import('@electron/shared/featureFlags');
  const { sessionStore } = await import('@electron/modules/session-store/service');
  const { applyPersistedFeatureFlags, registerFeatureFlagHandlers } =
    await import('@electron/ipc/handlers/featureFlagHandlers');
  return { flags, sessionStore, applyPersistedFeatureFlags, registerFeatureFlagHandlers };
}

describe('persisted capability flags (startup apply)', () => {
  beforeEach(() => {
    handlers.clear();
    userDataDir = mkdtempSync(join(tmpdir(), 'new-cc-flag-persist-'));
  });

  afterEach(() => {
    delete process.env.NEW_CC_FLAG_ENABLESSH;
    rmSync(userDataDir, { recursive: true, force: true });
  });

  it('keeps SSH enabled when no choice was persisted', async () => {
    const { flags, applyPersistedFeatureFlags } = await freshModules();
    expect(flags.isEnabled('enableSSH')).toBe(true);

    applyPersistedFeatureFlags();

    expect(flags.isEnabled('enableSSH')).toBe(true);
  });

  it('re-applies a persisted true at startup', async () => {
    const { flags, sessionStore, applyPersistedFeatureFlags } = await freshModules();
    sessionStore.saveSettings({ enableSSH: true });

    flags.setFlag('enableSSH', false);
    applyPersistedFeatureFlags();

    expect(flags.isEnabled('enableSSH')).toBe(true);
  });

  it('re-applies a persisted false at startup', async () => {
    const { flags, sessionStore, applyPersistedFeatureFlags } = await freshModules();
    sessionStore.saveSettings({ enableSSH: false });

    applyPersistedFeatureFlags();

    expect(flags.isEnabled('enableSSH')).toBe(false);
    expect(flags.getFlag('enableSSH')).toBe(false);
  });

  it('keeps a NEW_CC_FLAG_ env enable authoritative over a persisted false', async () => {
    process.env.NEW_CC_FLAG_ENABLESSH = 'true';
    const { flags, sessionStore, applyPersistedFeatureFlags } = await freshModules();
    sessionStore.saveSettings({ enableSSH: false });

    applyPersistedFeatureFlags();

    expect(flags.isEnabled('enableSSH')).toBe(true);
  });

  it('keeps a NEW_CC_FLAG_ env disable authoritative over a persisted true', async () => {
    process.env.NEW_CC_FLAG_ENABLESSH = 'false';
    const { flags, sessionStore, applyPersistedFeatureFlags } = await freshModules();
    sessionStore.saveSettings({ enableSSH: true });

    applyPersistedFeatureFlags();

    expect(flags.isEnabled('enableSSH')).toBe(false);
  });

  it('runtime set() toggles are session-scoped and do not persist across restarts', async () => {
    const { flags } = await freshModules();
    flags.setFlag('enableSSH', false);
    expect(flags.isEnabled('enableSSH')).toBe(false);

    // Simulated restart: fresh module registry + startup apply, nothing stored.
    const restarted = await freshModules();
    restarted.applyPersistedFeatureFlags();

    expect(restarted.flags.isEnabled('enableSSH')).toBe(true);
  });

  it('applies the SSH toggle immediately and reloads the choice after restart', async () => {
    const { flags, sessionStore, registerFeatureFlagHandlers } = await freshModules();
    sessionStore.saveSettings({ reduceMotion: true });
    registerFeatureFlagHandlers();
    const set = handlers.get('feature-flags:set');
    await expect(set?.({ sender: { id: 1 } }, 'enableSSH', true)).resolves.toBe(true);
    expect(flags.isEnabled('enableSSH')).toBe(true);
    expect(sessionStore.getSettings()).toMatchObject({ enableSSH: true, reduceMotion: true });

    const restarted = await freshModules();
    restarted.applyPersistedFeatureFlags();

    expect(restarted.flags.isEnabled('enableSSH')).toBe(true);
  });

  describe('fail closed on malformed settings stores', () => {
    // A startup-apply crash here would abort ALL IPC registration, so every
    // malformed store must be a no-throw, enableSSH-stays-false outcome.

    function writeRawStore(raw: string): void {
      writeFileSync(join(userDataDir, 'store.json'), raw, 'utf-8');
    }

    function expectShortWarnWithoutContents(
      warnSpy: ReturnType<typeof vi.spyOn>,
      rawContent: string
    ): void {
      expect(warnSpy).toHaveBeenCalled();
      for (const call of warnSpy.mock.calls) {
        const message = call.map(String).join(' ');
        expect(message.length).toBeLessThan(200);
        // The warning must never echo store.json contents (fixed text only).
        expect(message).not.toContain(rawContent);
        expect(message).not.toContain('CANARY');
      }
    }

    it('disables SSH and warns when store.json has {"settings": null}', async () => {
      const { flags, applyPersistedFeatureFlags } = await freshModules();
      const raw = '{"settings": null, "note": "CANARY-STORE-FILE-CONTENT"}';
      writeRawStore(raw);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(() => applyPersistedFeatureFlags()).not.toThrow();

      expect(flags.isEnabled('enableSSH')).toBe(false);
      expect(flags.getFlag('enableSSH')).toBe(false);
      expectShortWarnWithoutContents(warnSpy, raw);
      warnSpy.mockRestore();
    });

    it('disables SSH and warns when store.json is a JSON array', async () => {
      const { flags, applyPersistedFeatureFlags } = await freshModules();
      const raw = '[{"enableSSH": true, "note": "CANARY-STORE-FILE-CONTENT"}]';
      writeRawStore(raw);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      expect(() => applyPersistedFeatureFlags()).not.toThrow();

      expect(flags.isEnabled('enableSSH')).toBe(false);
      expect(flags.getFlag('enableSSH')).toBe(false);
      expectShortWarnWithoutContents(warnSpy, raw);
      warnSpy.mockRestore();
    });

    it('disables SSH when store.json contains invalid JSON', async () => {
      const { flags, applyPersistedFeatureFlags } = await freshModules();
      writeRawStore('{"settings": {"enableSSH": true, "note": "CANARY');

      expect(() => applyPersistedFeatureFlags()).not.toThrow();

      expect(flags.isEnabled('enableSSH')).toBe(false);
      expect(flags.getFlag('enableSSH')).toBe(false);
    });

    it('disables SSH when the stored preference is not a boolean', async () => {
      const { flags, applyPersistedFeatureFlags } = await freshModules();
      writeRawStore('{"sessions": [], "settings": {"enableSSH": "false"}}');
      applyPersistedFeatureFlags();
      expect(flags.isEnabled('enableSSH')).toBe(false);
    });
  });
});
