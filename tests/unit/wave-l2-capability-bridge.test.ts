import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { configureDefaultConnectorToolPruningStore } from '@electron/modules/connectors/connector-permission-policy';
import { SkillMarketplaceService } from '@electron/modules/skill-marketplace/service';
import { usePluginManagement } from '../../src/features/plugin-management/model/usePluginManagement';

const desktop = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  send: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => desktop.userData },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      desktop.handlers.set(channel, handler);
    },
  },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: { id: 1, isDestroyed: () => false, send: desktop.send },
      },
    ],
  },
}));

vi.mock('@electron/modules/window-registry/service', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => (id === 1 ? { type: 'main' } : null),
  },
}));

vi.mock('@electron/modules/connectors', () => ({
  getConfiguredConnectorSnapshot: () => undefined,
  subscribeConfiguredConnectorSnapshots: () => () => undefined,
}));

vi.mock('@electron/modules/plugins', () => ({
  pluginRegistryService: { getEnabledSkillSources: async () => [] },
}));

let temp: string;
let coreHome: string;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'oria-wave-l2-'));
  coreHome = join(temp, 'engine');
  desktop.userData = join(temp, 'desktop');
  desktop.send.mockClear();
  vi.stubEnv('ORIA_ENGINE_HOME', coreHome);
  vi.stubEnv('NEW_CC_ORIA_ENGINE_HOME', undefined);
  vi.stubEnv('ORIA_CORE_HOME', join(temp, 'independent-engine'));
});

afterEach(() => {
  configureDefaultConnectorToolPruningStore();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(temp, { recursive: true, force: true });
});

function localSkill() {
  const packageDir = join(temp, 'weather');
  const markdown = '---\nname: weather\ndescription: Summarize the forecast.\n---\n\n# Weather';
  mkdirSync(join(packageDir, 'references'), { recursive: true });
  writeFileSync(join(packageDir, 'SKILL.md'), markdown);
  writeFileSync(join(packageDir, 'references', 'guide.md'), 'Forecast guide');
  return { packageDir, markdown, mirror: join(coreHome, 'skills', 'weather') };
}

describe('marketplace engine skill mirror', () => {
  it('copies an installed package and removes or restores it with the skill lifecycle', async () => {
    const { packageDir, markdown, mirror } = localSkill();
    mkdirSync(coreHome);
    const service = new SkillMarketplaceService();

    await expect(service.installFromLocalPath({ path: packageDir })).resolves.toMatchObject({
      ok: true,
    });
    expect(readFileSync(join(mirror, 'SKILL.md'), 'utf8')).toBe(markdown);
    expect(readFileSync(join(mirror, 'references', 'guide.md'), 'utf8')).toBe('Forecast guide');

    service.setEnabled('weather', false);
    await vi.waitFor(() => expect(() => readFileSync(join(mirror, 'SKILL.md'))).toThrow(/ENOENT/u));
    service.setEnabled('weather', true);
    await vi.waitFor(() => expect(readFileSync(join(mirror, 'SKILL.md'), 'utf8')).toBe(markdown));

    expect(service.uninstall('weather')).toEqual({ ok: true });
    await vi.waitFor(() => expect(() => readFileSync(join(mirror, 'SKILL.md'))).toThrow(/ENOENT/u));
  });

  it('preserves a skill already installed independently in the engine', async () => {
    const { packageDir, mirror } = localSkill();
    const service = new SkillMarketplaceService();
    mkdirSync(mirror, { recursive: true });
    writeFileSync(join(mirror, 'SKILL.md'), 'Existing engine skill');

    await service.installFromLocalPath({ path: packageDir });
    expect(readFileSync(join(mirror, 'SKILL.md'), 'utf8')).toBe('Existing engine skill');
    service.uninstall('weather');
    expect(readFileSync(join(mirror, 'SKILL.md'), 'utf8')).toBe('Existing engine skill');
  });

  it('keeps marketplace operations available when the engine home cannot be written', async () => {
    const { packageDir, markdown } = localSkill();
    const service = new SkillMarketplaceService();
    writeFileSync(coreHome, 'Unavailable engine directory');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await service.installFromLocalPath({ path: packageDir });
    expect(result.ok).toBe(true);
    expect(readFileSync(join(desktop.userData, 'skills', 'weather', 'SKILL.md'), 'utf8')).toBe(
      markdown
    );
    expect(service.uninstall('weather')).toEqual({ ok: true });
  });

  it('invalidates engine skills after a direct skill IPC mutation', async () => {
    const { registerSkillHandlers } = await import('@electron/ipc/handlers/skillHandlers');
    registerSkillHandlers();
    const { packageDir, mirror } = localSkill();
    mkdirSync(coreHome);
    const event = { sender: { id: 1, send: vi.fn() } };
    const invoke = async (channel: string, ...args: unknown[]) => {
      event.sender.send.mockClear();
      desktop.send.mockClear();
      await desktop.handlers.get(channel)!(event, ...args);
      expect(event.sender.send).toHaveBeenCalledExactlyOnceWith(
        'oria-engine:event',
        expect.objectContaining({
          type: 'tool.complete',
          payload: { tool: 'skill_manage' },
        })
      );
    };

    await invoke('skill:install-from-local-path', { path: packageDir });
    expect(desktop.send).toHaveBeenCalledExactlyOnceWith(
      'oria-engine:event',
      expect.objectContaining({ type: 'tool.complete', payload: { tool: 'skill_manage' } })
    );
    await invoke('skill:set-enabled', 'weather', false);
    await vi.waitFor(() =>
      expect(desktop.send).toHaveBeenCalledExactlyOnceWith(
        'oria-engine:event',
        expect.objectContaining({ type: 'tool.complete', payload: { tool: 'skill_manage' } })
      )
    );
    expect(() => readFileSync(join(mirror, 'SKILL.md'))).toThrow(/ENOENT/u);
    await invoke('skill:uninstall', 'weather');
  });
});

it('persists matched connector pruning in the engine and sends a capability invalidation', async () => {
  const { registerConnectorIpc } = await import('@electron/modules/connectors/ipc');
  registerConnectorIpc({ getSnapshot: () => undefined, subscribe: () => () => undefined });
  const config = join(coreHome, 'config.yaml');
  mkdirSync(coreHome);
  writeFileSync(
    config,
    '# User config\nmcp_servers:\n  weather:\n    url: https://example.test/mcp\n    tools:\n      exclude: [admin]\n  other:\n    command: example\n'
  );
  const setDisabledTools = desktop.handlers.get('connector:set-disabled-tools')!;
  const event = { sender: { id: 1 } };

  await expect(setDisabledTools(event, 'weather', ['write', 'admin', 'write'])).resolves.toEqual([
    'admin',
    'write',
  ]);
  expect(parse(readFileSync(config, 'utf8'))).toMatchObject({
    mcp_servers: {
      weather: { url: 'https://example.test/mcp', tools: { exclude: ['admin', 'write'] } },
      other: { command: 'example' },
    },
  });
  expect(desktop.send).toHaveBeenCalledWith(
    'oria-engine:event',
    expect.objectContaining({
      type: 'mcp.changed',
    })
  );

  await setDisabledTools(event, 'weather', []);
  const cleared = readFileSync(config, 'utf8');
  expect(parse(cleared).mcp_servers.weather.tools.exclude).toEqual(['admin']);
  expect(cleared).toContain('# User config');
  await setDisabledTools(event, 'missing', ['write']);
  expect(readFileSync(config, 'utf8')).toBe(cleared);

  const allowlisted = 'mcp_servers:\n  weather:\n    tools:\n      include: [write]\n';
  writeFileSync(config, allowlisted);
  desktop.send.mockClear();
  await expect(setDisabledTools(event, 'weather', ['write'])).rejects.toThrow(/allowlist/u);
  expect(await desktop.handlers.get('connector:get-disabled-tools')!(event, 'weather')).toEqual([]);
  expect(readFileSync(config, 'utf8')).toBe(allowlisted);
  expect(desktop.send).not.toHaveBeenCalled();
});

describe('Plugin Management invalidation', () => {
  type Hook = ReturnType<typeof usePluginManagement>;
  const labels = { pluginNoDesktop: 'Desktop API unavailable' };

  it.each([
    [
      'plugin install',
      'plugins',
      'installFromMarketplace',
      (hook: Hook) => hook.installFromMarketplace('weather'),
    ],
    [
      'plugin enable',
      'plugins',
      'setEnabled',
      (hook: Hook) => hook.setPluginEnabled('weather', true),
    ],
    [
      'plugin disable',
      'plugins',
      'setEnabled',
      (hook: Hook) => hook.setPluginEnabled('weather', false),
    ],
    [
      'plugin uninstall',
      'plugins',
      'remove',
      (hook: Hook) => hook.removePlugin('weather', { confirmed: true }),
    ],
    [
      'built-in enable',
      'plugins',
      'setBuiltinEnabled',
      (hook: Hook) => hook.setBuiltinEnabled('weather', true),
    ],
    [
      'skill install',
      'skill',
      'installFromMarketplace',
      (hook: Hook) =>
        hook.installSkillFromMarketplace({ slug: 'weather' } as Parameters<
          Hook['installSkillFromMarketplace']
        >[0]),
    ],
  ] as const)('emits the domains after successful %s', async (_label, group, method, invoke) => {
    vi.stubGlobal('electronAPI', { [group]: { [method]: async () => ({ ok: true }) } });
    const invalidate = vi.fn();
    window.addEventListener('oria-core:invalidate', invalidate);
    try {
      const { result } = renderHook(() => usePluginManagement({ enabled: false, labels }));
      await act(async () => {
        await invoke(result.current);
      });

      expect(invalidate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          detail: ['skills', 'mcp', 'config'],
        })
      );
    } finally {
      window.removeEventListener('oria-core:invalidate', invalidate);
    }
  });

  it('does not invalidate on a rejected mutation', async () => {
    vi.stubGlobal('electronAPI', {
      plugins: { setEnabled: async () => ({ ok: false, error: 'Unavailable' }) },
    });
    const invalidate = vi.fn();
    window.addEventListener('oria-core:invalidate', invalidate);
    try {
      const { result } = renderHook(() => usePluginManagement({ enabled: false, labels }));
      await act(async () => {
        await result.current.setPluginEnabled('weather', true);
      });

      expect(result.current.pluginError).toBe('Unavailable');
      expect(invalidate).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('oria-core:invalidate', invalidate);
    }
  });
});
