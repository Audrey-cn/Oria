import { beforeEach, describe, expect, it, vi } from 'vitest';

const hookHarness = vi.hoisted(() => ({
  setters: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock('react', () => ({
  useCallback: <T>(callback: T) => callback,
  useEffect: () => undefined,
  useRef: <T>(current: T) => ({ current }),
  useState: <T>(initialValue: T) => {
    const setter = vi.fn();
    hookHarness.setters.push(setter);
    return [initialValue, setter] as const;
  },
}));

vi.mock('../../src/shared/ui/GlobalConfirmDialog', () => ({
  useConfirmStore: {
    getState: () => ({ showConfirm: vi.fn().mockResolvedValue(true) }),
  },
}));

import { usePluginManagement } from '../../src/features/plugin-management/model/usePluginManagement';

const ERROR_MESSAGE = 'Plugin operation was rejected.';

function usePluginManagementHarness(
  overrides: Record<string, unknown>,
  skillApi: Record<string, unknown> = {}
) {
  const baseApi = {
    list: vi.fn().mockResolvedValue({ plugins: [] }),
    listBuiltin: vi.fn().mockResolvedValue([]),
    listMarketplace: vi.fn().mockResolvedValue([]),
    listMarketplaceSources: vi.fn().mockResolvedValue([]),
    ...overrides,
  };

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      electronAPI: {
        plugins: baseApi,
        skill: skillApi,
        tool: { getCapabilities: vi.fn().mockResolvedValue([]) },
      },
    },
  });

  return {
    api: baseApi,
    hook: usePluginManagement({
      enabled: false,
      labels: {
        pluginNoDesktop: 'Desktop API unavailable',
        confirmDeletePlugin: 'Delete this plugin?',
      },
    }),
  };
}

describe('usePluginManagement marketplace catalog', () => {
  beforeEach(() => {
    hookHarness.setters = [];
    vi.clearAllMocks();
  });

  it('loads SkillHub skills when the plugin marketplace has no entries', async () => {
    const skill = {
      id: 'weather',
      slug: 'weather',
      name: 'Weather',
      description: 'Weather helper',
      category: 'productivity',
      source: 'skillhub',
      author: 'SkillHub',
      version: '1.0.0',
      downloads: 12,
      installs: 4,
      stars: 3,
      score: 42,
      requiresApiKey: false,
      installed: false,
      updateAvailable: false,
    };
    const { hook } = usePluginManagementHarness(
      {},
      {
        listMarketplace: vi.fn().mockResolvedValue({
          skills: [skill],
          total: 1,
          sources: [
            {
              id: 'skillhub',
              name: 'SkillHub',
              source: 'https://skillhub.cn',
              kind: 'skillhub',
              skillCount: 1,
              canRemove: false,
              canInstall: true,
            },
          ],
        }),
      }
    );

    await hook.refreshMarketplace();

    expect(hookHarness.setters[12]).toBeDefined();
    expect(hookHarness.setters[13]).toBeDefined();
    expect(hookHarness.setters[12]).toHaveBeenLastCalledWith([skill]);
    expect(hookHarness.setters[13]).toHaveBeenLastCalledWith(1);
  });

  it('installs a SkillHub result through the skill lifecycle API', async () => {
    const skill = {
      id: 'weather',
      slug: 'weather',
      name: 'Weather',
      description: 'Weather helper',
      category: 'productivity',
      source: 'skillhub',
      author: 'SkillHub',
      version: '1.0.0',
      downloads: 12,
      installs: 4,
      stars: 3,
      score: 42,
      requiresApiKey: false,
      installed: false,
      updateAvailable: false,
    };
    const installFromMarketplace = vi.fn().mockResolvedValue({
      ok: true,
      skill: { slug: 'weather' },
      filesInstalled: 1,
    });
    const rescan = vi.fn().mockResolvedValue([]);
    const listMarketplace = vi.fn().mockResolvedValue({
      skills: [{ ...skill, installed: true }],
      total: 1,
      sources: [],
    });
    const { hook } = usePluginManagementHarness(
      {},
      { installFromMarketplace, listMarketplace, rescan }
    );

    const installed = await hook.installSkillFromMarketplace(skill);

    expect(installed).toBe(true);
    expect(installFromMarketplace).toHaveBeenCalledWith({
      slug: 'weather',
      version: '1.0.0',
      scope: 'global',
    });
    expect(rescan).toHaveBeenCalledTimes(1);
    expect(hookHarness.setters[15]).toHaveBeenNthCalledWith(1, 'weather');
    expect(hookHarness.setters[15]).toHaveBeenLastCalledWith(null);
  });
});

describe('usePluginManagement error envelope handling', () => {
  beforeEach(() => {
    hookHarness.setters = [];
    vi.clearAllMocks();
  });

  it.each([
    [
      'setEnabled',
      (hook: ReturnType<typeof usePluginManagement>) => hook.setPluginEnabled('plugin-a', true),
    ],
    ['remove', (hook: ReturnType<typeof usePluginManagement>) => hook.removePlugin('plugin-a')],
    [
      'installLocalPackage',
      (hook: ReturnType<typeof usePluginManagement>) =>
        hook.installLocalPackage({ path: '/tmp/plugin-a' }),
    ],
    [
      'addMarketplaceSource',
      (hook: ReturnType<typeof usePluginManagement>) =>
        hook.addMarketplaceSource({ source: 'https://example.com/plugins.git' }),
    ],
    [
      'removeMarketplaceSource',
      (hook: ReturnType<typeof usePluginManagement>) => hook.removeMarketplaceSource('source-a'),
    ],
    [
      'refreshMarketplaceSource',
      (hook: ReturnType<typeof usePluginManagement>) => hook.refreshMarketplaceSource('source-a'),
    ],
    [
      'installFromMarketplace',
      (hook: ReturnType<typeof usePluginManagement>) => hook.installFromMarketplace('plugin-a'),
    ],
    [
      'updateFromMarketplace',
      (hook: ReturnType<typeof usePluginManagement>) => hook.updateFromMarketplace('plugin-a'),
    ],
    [
      'setBuiltinEnabled',
      (hook: ReturnType<typeof usePluginManagement>) => hook.setBuiltinEnabled('cua-driver', true),
    ],
    [
      'installOrUpdateBuiltin',
      (hook: ReturnType<typeof usePluginManagement>) => hook.installOrUpdateBuiltin('cua-driver'),
    ],
    [
      'repairBuiltin',
      (hook: ReturnType<typeof usePluginManagement>) => hook.repairBuiltin('cua-driver'),
    ],
    [
      'uninstallBuiltin',
      (hook: ReturnType<typeof usePluginManagement>) => hook.uninstallBuiltin('cua-driver'),
    ],
    [
      'requestBuiltinPermissions',
      (hook: ReturnType<typeof usePluginManagement>) =>
        hook.requestBuiltinPermissions('cua-driver'),
    ],
  ])('%s does not refresh or cast an ok:false result as success', async (method, invoke) => {
    const operation = vi.fn().mockResolvedValue({ ok: false, error: ERROR_MESSAGE });
    const { api, hook } = usePluginManagementHarness({ [method]: operation });

    await invoke(hook);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(hookHarness.setters[4]).toHaveBeenLastCalledWith(ERROR_MESSAGE);
    expect(api.list).not.toHaveBeenCalled();
    expect(api.listBuiltin).not.toHaveBeenCalled();
    expect(api.listMarketplace).not.toHaveBeenCalled();
    expect(api.listMarketplaceSources).not.toHaveBeenCalled();
  });

  it.each([
    ['list', (hook: ReturnType<typeof usePluginManagement>) => hook.refreshPlugins()],
    ['listBuiltin', (hook: ReturnType<typeof usePluginManagement>) => hook.refreshBuiltin()],
    [
      'listMarketplace',
      (hook: ReturnType<typeof usePluginManagement>) => hook.refreshMarketplace(),
    ],
  ])('%s does not cast an ok:false result into renderer state', async (method, invoke) => {
    const operation = vi.fn().mockResolvedValue({ ok: false, error: ERROR_MESSAGE });
    const { hook } = usePluginManagementHarness({ [method]: operation });

    await invoke(hook);

    expect(hookHarness.setters[4]).toHaveBeenLastCalledWith(ERROR_MESSAGE);
  });
});
