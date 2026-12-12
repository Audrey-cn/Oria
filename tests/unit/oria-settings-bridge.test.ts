import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  directory: '',
  windows: [vi.fn(), vi.fn()],
  theme: 'auto',
}));
vi.mock('electron', () => ({
  app: { getPath: () => state.directory, getLocale: () => 'en-US' },
  BrowserWindow: {
    getAllWindows: () =>
      state.windows.map((send) => ({
        isDestroyed: () => false,
        webContents: { send, isDestroyed: () => false },
      })),
  },
}));
vi.mock('@electron/modules/window-chrome/ipc', () => ({
  getDesktopTheme: () => state.theme,
  setDesktopThemeSource: (source: string) => {
    state.theme = source === 'system' ? 'auto' : source;
  },
}));
import { createSettingsServer } from '@electron/modules/session-store/settings-bridge';
import {
  onCloseToCompanionChanged,
  registerRunModeReader,
  saveMainWindowSettings,
  setDesktopPreferences,
} from '@electron/modules/session-store/desktop-preferences';
import { sessionStore } from '@electron/modules/session-store/service';

registerRunModeReader(() => 'strict');

const token = 'a'.repeat(64);
async function call(tool: string, args: unknown, headers: Record<string, string> = {}) {
  const server = createSettingsServer(token);
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(args))]), {
    headers: { host: '127.0.0.1:4321', authorization: 'Bearer ' + token, ...headers },
    method: 'POST',
    url: '/' + tool,
    socket: { localPort: 4321 },
  });
  return new Promise<{ status: number; body: Record<string, any> }>((resolve) => {
    const res = {
      writeHead: (status: number) => ({
        end: (body: string) => resolve({ status, body: JSON.parse(body) }),
      }),
    };
    server.emit('request', req, res);
  });
}

beforeEach(() => {
  state.directory = mkdtempSync(join(tmpdir(), 'oria-settings-'));
  state.theme = 'auto';
  vi.clearAllMocks();
});
afterEach(() => rmSync(state.directory, { force: true, recursive: true }));

describe('Oria settings tools', () => {
  it('persists the companion dock and switches the native close preference after saving', () => {
    const nativePreference = vi.fn((enabled: boolean) => {
      expect(sessionStore.getSettings().closeToCompanion).toBe(enabled);
    });
    const unsubscribe = onCloseToCompanionChanged(nativePreference);
    try {
      setDesktopPreferences({ windowCloseBehavior: 'quit_with_window' });
      setDesktopPreferences({ closeToCompanion: true });
      expect(sessionStore.getSettings().windowCloseBehavior).toBe('keep_daemon');
      expect(nativePreference).toHaveBeenLastCalledWith(true);

      const dock = { edge: 'left', yRatio: 0.4, halfHidden: true } as const;
      expect(setDesktopPreferences({ companionDock: dock }).ok).toBe(true);
      expect(setDesktopPreferences({ companionDock: { ...dock, yRatio: 1.1 } }).ok).toBe(false);
      expect(sessionStore.getSettings().companionDock).toEqual(dock);

      setDesktopPreferences({ windowCloseBehavior: 'quit_with_window' });
      expect(nativePreference).toHaveBeenLastCalledWith(false);
    } finally {
      unsubscribe();
    }
  });
  it('keeps Nightly Dream opt-in with the user', async () => {
    const { body } = await call('oria_settings_set', {
      patch: { autoDreamEnabled: true, dreamConsolidationMode: 'light-model' },
    });
    expect(body).toMatchObject({ ok: false, requires_confirmation: true });
    expect(sessionStore.getSettings().dreamConsolidationMode).toBeUndefined();
  });

  it('projects only typed preferences and capability summaries from a store containing credentials', async () => {
    writeFileSync(
      join(state.directory, 'store.json'),
      JSON.stringify({
        sessions: [],
        settings: {
          language: 'zh',
          textContrast: 'sensitive',
          apiKey: 'sensitive',
          voiceTranscriptionApiKey: 'sensitive',
          accessToken: 'sensitive',
          password: 'sensitive',
          providers: [{ secret: 'sensitive' }],
          projectInstructions: 'sensitive',
          allowedOrigins: ['sensitive'],
        },
      })
    );
    const { body } = await call('oria_settings_get', {});
    expect(body.settings).toMatchObject({
      language: 'zh',
      textContrast: 'high',
      runMode: 'strict',
      windowCloseBehavior: 'keep_daemon',
      enableBrowser: true,
    });
    expect(JSON.stringify(body)).not.toMatch(
      /sensitive|apiKey|password|token|providers|allowedOrigins/i
    );
  });

  it('persists before notifying every window, supports switching back, and merges legacy local values only once', async () => {
    const patch = {
      theme: 'light',
      language: 'zh',
      fontSize: 16,
      windowCloseBehavior: 'quit_with_window',
    };
    for (const send of state.windows)
      send.mockImplementation((_channel, changes) => {
        expect(
          JSON.parse(readFileSync(join(state.directory, 'store.json'), 'utf8')).settings
        ).toMatchObject(changes);
      });
    const { body } = await call('oria_settings_set', { patch });
    expect(body.settings).toMatchObject(patch);
    expect(sessionStore.getDesktopTheme()).toBe('light');
    for (const send of state.windows)
      expect(send).toHaveBeenCalledWith('store:settings:changed', {
        ...patch,
        closeToCompanion: false,
      });
    const seeded = setDesktopPreferences(
      { theme: 'dark', language: 'en', showLineNumbers: false },
      true
    );
    expect(seeded).toMatchObject({ settings: { ...patch, showLineNumbers: false } });
    await call('oria_settings_set', { patch: { windowCloseBehavior: 'keep_daemon' } });
    expect((await call('oria_settings_get', {})).body.settings.windowCloseBehavior).toBe(
      'keep_daemon'
    );
  });

  it.each([
    'runMode',
    'allowFullAutoMode',
    'enableSSH',
    'permissions',
    'voiceTranscriptionApiKey',
    'endpoint',
    'remoteHost',
    '__proto__',
    'unknownPreference',
  ])('rejects the entire patch containing %s', async (field) => {
    const { body } = await call('oria_settings_set', {
      patch: { theme: 'dark', [field]: 'sensitive' },
    });
    expect(body).toMatchObject({
      ok: false,
      requires_confirmation: true,
      error: expect.stringContaining('oria-proposal'),
    });
    expect(JSON.stringify(body)).not.toContain('sensitive');
    expect(state.theme).toBe('auto');
    expect(state.windows[0]).not.toHaveBeenCalled();
  });

  it('exposes only the safe part of an existing main-window settings write', async () => {
    saveMainWindowSettings({ theme: 'light', showLineNumbers: false, password: 'private' });
    expect(state.windows[0]).toHaveBeenCalledWith('store:settings:changed', {
      theme: 'light',
      showLineNumbers: false,
    });
    const { body } = await call('oria_settings_get', {});
    expect(body.settings).toMatchObject({ theme: 'light', showLineNumbers: false });
    expect(JSON.stringify(body)).not.toMatch(/private|password/);
  });

  it('requires a proposal for nested or misplaced restricted fields', async () => {
    for (const args of [
      { patch: { theme: { apiKey: 'secret' } } },
      { patch: {}, enableSSH: true },
    ]) {
      expect((await call('oria_settings_set', args)).body).toMatchObject({
        ok: false,
        requires_confirmation: true,
      });
    }
    expect(state.windows[0]).not.toHaveBeenCalled();
  });

  it('rejects malformed values and preserves corrupt stores', async () => {
    expect(
      (await call('oria_settings_set', { patch: { theme: 'invalid', fontSize: 128 } })).body.ok
    ).toBe(false);
    const file = join(state.directory, 'store.json');
    writeFileSync(file, 'corrupt');
    expect(() => setDesktopPreferences({ theme: 'light' })).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('corrupt');
    expect(state.theme).toBe('auto');
    expect(state.windows[0]).not.toHaveBeenCalled();
  });

  it.each([
    { authorization: '' },
    { authorization: 'Bearer ' + 'b'.repeat(64) },
    { origin: 'https://example.invalid' },
    { host: 'foreign.invalid:4321' },
  ])('denies unauthorized requests before dispatch', async (headers) => {
    expect((await call('oria_settings_set', { patch: { theme: 'dark' } }, headers)).status).toBe(
      403
    );
    expect(state.windows[0]).not.toHaveBeenCalled();
  });
});
