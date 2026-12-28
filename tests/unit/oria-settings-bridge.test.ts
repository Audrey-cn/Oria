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
import {
  createSettingsServer,
  type SettingsBridgeOptions,
} from '@electron/modules/session-store/settings-bridge';
import {
  onCloseToCompanionChanged,
  onDesktopLanguageChanged,
  registerRunModeReader,
  saveMainWindowSettings,
  setDesktopPreferences,
} from '@electron/modules/session-store/desktop-preferences';
import { sessionStore } from '@electron/modules/session-store/service';
import { getAgentConnectors } from '@electron/modules/session-store/desktop-connectors';

registerRunModeReader(() => 'strict');

const token = 'a'.repeat(64);
async function call(
  tool: string,
  args: unknown,
  headers: Record<string, string> = {},
  options: SettingsBridgeOptions = {}
) {
  const server = createSettingsServer(token, options);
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
  it('notifies native menus only after language persistence and honors first-run preferences', () => {
    const changed = vi.fn((language: 'zh' | 'en') => {
      expect(sessionStore.getSettings()).toMatchObject({ language });
    });
    const unsubscribe = onDesktopLanguageChanged(changed);
    try {
      // The renderer can initialize its browser language after the native UI starts.
      setDesktopPreferences({ language: 'zh' }, true);
      setDesktopPreferences({ language: 'en' }, true);
      setDesktopPreferences({ language: 'bad' });
      saveMainWindowSettings({ fontSize: 14 });
      expect(changed.mock.calls).toEqual([['zh']]);
      saveMainWindowSettings({ language: 'en' });
      expect(changed.mock.calls).toEqual([['zh'], ['en']]);
      const save = vi.spyOn(sessionStore, 'saveSettings').mockImplementationOnce(() => {
        throw new Error('write failed');
      });
      try {
        expect(() => setDesktopPreferences({ language: 'zh' })).toThrow('write failed');
      } finally {
        save.mockRestore();
      }
      expect(changed).toHaveBeenCalledTimes(2);
      expect(sessionStore.getSettings()).toMatchObject({ language: 'en' });
    } finally {
      unsubscribe();
    }
    setDesktopPreferences({ language: 'zh' });
    expect(changed).toHaveBeenCalledTimes(2);
  });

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

  const google = {
    name: 'gmail',
    description: 'Read email',
    transport: 'http',
    authType: 'oauth',
    installed: true,
    enabled: true,
    requiredEnv: ['GOOGLE_WORKSPACE_MCP_CLIENT_ID', 'GOOGLE_WORKSPACE_MCP_CLIENT_SECRET'].map(
      (name) => ({ name, required: true })
    ),
  };
  const github = {
    ...google,
    name: 'github',
    description: 'Read public repos',
    requiredEnv: ['GITHUB_MCP_CLIENT_ID', 'GITHUB_MCP_CLIENT_SECRET'].map((name) => ({
      name,
      required: true,
    })),
  };
  const catalog = (profile: string) => ({
    entries: [
      google,
      ...['google-drive', 'google-calendar', 'google-docs', 'google-sheets'].map((name) => ({
        ...google,
        name,
        installed: false,
        enabled: false,
      })),
      github,
      {
        ...google,
        name: 'asana',
        description: 'Asana tasks',
        installed: false,
        enabled: false,
        requiredEnv: [{ name: 'ASANA_CLIENT_ID', required: true }],
      },
      {
        ...google,
        name: 'dropbox',
        description: 'Dropbox files',
        installed: false,
        enabled: false,
        requiredEnv: [],
      },
      { ...google, name: 'superpowers' },
    ],
    servers:
      profile === 'scout'
        ? [
            {
              name: 'gmail-mcp',
              transport: 'stdio',
              enabled: true,
              args: ['workspace-mcp', 'private-arg'],
            },
            { name: 'github', transport: 'http', auth: 'header', enabled: true },
          ]
        : [
            {
              name: 'gmail',
              transport: 'http',
              enabled: true,
              auth: 'oauth',
              tools: ['get_message'],
              url: 'https://example.test/private-url',
              env: { GOOGLE_OAUTH_CLIENT_ID: 'private-value' },
            },
            {
              name: 'github',
              transport: 'http',
              auth: 'oauth',
              enabled: true,
              headers: { authorization: 'private-header' },
            },
            {
              name: 'my-custom-tool',
              transport: 'stdio',
              enabled: true,
              command: 'private-command',
            },
            { name: 'local-disabled', transport: 'stdio', enabled: false },
            { name: 'CUA_DRIVER', transport: 'stdio', enabled: true },
          ],
  });

  it('reads the selected profile catalog without inferring authorization or returning credentials', async () => {
    const getConnectorCatalog = vi.fn(async (profile: string) => catalog(profile));
    const options = { getConnectorCatalog };
    const { status, body } = await call('oria_connectors_list', {}, {}, options);
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(getConnectorCatalog).toHaveBeenCalledExactlyOnceWith('default');
    const byId = (id: string) => body.connectors.find((item: { id: string }) => item.id === id);
    expect(byId('gmail')).toMatchObject({
      status: 'unverified',
      route: 'oauth',
      configuredServerName: 'gmail',
    });
    expect(byId('github')).toMatchObject({ status: 'unverified', route: 'oauth' });
    expect(byId('gmail').setupHint.zh).toContain('网页授权');
    expect(byId('my-custom-tool')).toMatchObject({ status: 'unverified', source: 'custom-mcp' });
    expect(byId('local-disabled')).toMatchObject({ status: 'disabled' });
    expect(byId('asana')).toMatchObject({
      status: 'available',
      source: 'storefront',
      setup: 'app',
    });
    expect(byId('dropbox')).toMatchObject({ status: 'available', setup: 'browser' });
    expect(byId('superpowers')).toBeUndefined();
    expect(byId('CUA_DRIVER')).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(
      /private-|GOOGLE_OAUTH_|GITHUB_PERSONAL_ACCESS_TOKEN|localhost:8000|personal access token/
    );

    const scout = await call(
      'oria_connectors_list',
      { profile: 'scout', query: '邮箱' },
      {},
      options
    );
    expect(getConnectorCatalog).toHaveBeenLastCalledWith('scout');
    expect(scout.body.connectors).toHaveLength(1);
    expect(scout.body.connectors[0]).toMatchObject({
      id: 'gmail',
      status: 'unverified',
      route: 'stdio',
      configuredServerName: 'gmail-mcp',
    });
    expect(scout.body.connectors[0].setupHint.zh).toContain('本机 Workspace');
    expect(JSON.stringify(scout.body)).not.toMatch(/private-|网页授权/);
    const token = await call(
      'oria_connectors_list',
      { profile: 'scout', query: 'github' },
      {},
      options
    );
    expect(token.body.connectors[0]).toMatchObject({
      id: 'github',
      status: 'unverified',
      route: 'header',
    });
    expect(token.body.connectors[0].setupHint.zh).toContain('令牌');
    expect(JSON.stringify(token.body)).not.toContain('网页授权');
    const connected = await call('oria_connectors_list', { status: 'connected' }, {}, options);
    expect(
      connected.body.connectors.every((item: { tier: string }) => item.tier === 'bundled')
    ).toBe(true);
    expect(body.summary.connected).toBe(connected.body.connectors.length);
    expect(body.summary.unverified).toBe(3);
  });

  it('prefers a token over unconfigured client registration and never exposes credential keys', async () => {
    const getConnectorCatalog = vi.fn(async () => ({
      entries: [google, github].map((entry) => ({ ...entry, installed: false, enabled: false })),
      servers: [],
    }));
    const result = await call(
      'oria_connectors_list',
      { status: 'available' },
      {},
      { getConnectorCatalog }
    );
    for (const id of ['gmail', 'github']) {
      const item = result.body.connectors.find((item: { id: string }) => item.id === id);
      expect(item).toMatchObject({
        id,
        status: 'available',
        ...(id === 'github'
          ? { route: 'header', setup: 'token' }
          : { route: 'oauth', setup: 'app' }),
      });
      expect(JSON.stringify(item)).not.toMatch(
        /GOOGLE_OAUTH_|GITHUB_PERSONAL_ACCESS_TOKEN|localhost:8000|personal access token/
      );
    }
  });

  it('returns a retryable failure before the desktop tool times out on a stalled catalog read', async () => {
    vi.useFakeTimers();
    try {
      const result = getAgentConnectors({ profile: 'scout' }, () => new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(4000);
      await expect(result).resolves.toMatchObject({ ok: false, unavailable: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects invalid requests before reading another profile, and fails safely if lookup is unavailable', async () => {
    const getConnectorCatalog = vi
      .fn()
      .mockRejectedValueOnce(new Error('private-details'))
      .mockResolvedValueOnce(catalog('scout'));
    for (const args of [{ profile: '../etc' }, { profile: 1 }, { unknown: true }]) {
      expect((await call('oria_connectors_list', args, {}, { getConnectorCatalog })).status).toBe(
        400
      );
    }
    expect(
      (await call('oria_connectors_list', {}, { authorization: '' }, { getConnectorCatalog }))
        .status
    ).toBe(403);
    expect(getConnectorCatalog).not.toHaveBeenCalled();
    const failed = await call(
      'oria_connectors_list',
      { profile: 'scout' },
      {},
      { getConnectorCatalog }
    );
    expect(failed.body.ok).toBe(false);
    expect(failed.body.connectors).toBeUndefined();
    expect(JSON.stringify(failed.body)).not.toMatch(/private-details/);
    const retry = await call(
      'oria_connectors_list',
      { profile: 'scout' },
      {},
      { getConnectorCatalog }
    );
    expect(retry.body.ok).toBe(true);
    expect(getConnectorCatalog.mock.calls).toEqual([['scout'], ['scout']]);
  });
});
