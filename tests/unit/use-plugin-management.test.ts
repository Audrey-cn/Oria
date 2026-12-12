import { beforeEach, describe, expect, it, vi } from 'vitest';

const hookHarness = vi.hoisted(() => ({
  setters: [] as ReturnType<typeof vi.fn>[],
  confirm: vi.fn(),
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
    getState: () => ({ showConfirm: hookHarness.confirm }),
  },
}));

import { usePluginManagement } from '../../src/features/plugin-management/model/usePluginManagement';

function usePluginManagementHarness(plugins: Record<string, unknown>) {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      dispatchEvent: vi.fn(),
      electronAPI: {
        plugins,
        tool: { getCapabilities: vi.fn().mockResolvedValue([]) },
      },
    },
  });

  return usePluginManagement({
    enabled: false,
    labels: { pluginNoDesktop: 'Desktop API unavailable' },
  });
}

describe('usePluginManagement built-in plugin operations', () => {
  beforeEach(() => {
    hookHarness.setters = [];
    hookHarness.confirm.mockReset().mockResolvedValue(true);
    vi.clearAllMocks();
  });

  it('removes an already-confirmed plugin without opening a second global confirmation', async () => {
    const remove = vi.fn().mockResolvedValue({ plugins: [] });
    const list = vi.fn().mockResolvedValue({ plugins: [] });
    const hook = usePluginManagementHarness({ remove, list });

    await hook.removePlugin('local-plugin', { confirmed: true });

    expect(hookHarness.confirm).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith('local-plugin');
    expect(list).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'setBuiltinEnabled',
      (hook: ReturnType<typeof usePluginManagement>) => hook.setBuiltinEnabled('cua-driver', true),
    ],
    [
      'installOrUpdateBuiltin',
      (hook: ReturnType<typeof usePluginManagement>) => hook.installOrUpdateBuiltin('cua-driver'),
    ],
    [
      'repairBuiltinIntegration',
      (hook: ReturnType<typeof usePluginManagement>) => hook.repairBuiltinIntegration('cua-driver'),
    ],
  ])(
    'surfaces an ok:false response from %s without refreshing as success',
    async (method, invoke) => {
      const operation = vi.fn().mockResolvedValue({
        ok: false,
        error: 'CUA Driver runtime is unavailable.',
      });
      const listBuiltin = vi.fn().mockResolvedValue([]);
      const list = vi.fn().mockResolvedValue({ plugins: [] });
      const hook = usePluginManagementHarness({
        [method]: operation,
        listBuiltin,
        list,
      });

      await invoke(hook);

      expect(operation).toHaveBeenCalledTimes(1);
      expect(hookHarness.setters[4]).toHaveBeenLastCalledWith('CUA Driver runtime is unavailable.');
      expect(listBuiltin).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      'setBuiltinEnabled',
      (hook: ReturnType<typeof usePluginManagement>) => hook.setBuiltinEnabled('cua-driver', true),
    ],
    [
      'installOrUpdateBuiltin',
      (hook: ReturnType<typeof usePluginManagement>) => hook.installOrUpdateBuiltin('cua-driver'),
    ],
    [
      'repairBuiltinIntegration',
      (hook: ReturnType<typeof usePluginManagement>) => hook.repairBuiltinIntegration('cua-driver'),
    ],
  ])('keeps the %s success path refreshing built-in and registry state', async (method, invoke) => {
    const operation = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'Retry operation' })
      .mockResolvedValue({ ok: true });
    const listBuiltin = vi.fn().mockResolvedValue([]);
    const list = vi.fn().mockResolvedValue({ plugins: [] });
    const hook = usePluginManagementHarness({
      [method]: operation,
      listBuiltin,
      list,
    });

    await invoke(hook);
    expect(hookHarness.setters[4]).toHaveBeenLastCalledWith('Retry operation');
    expect(listBuiltin).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    await invoke(hook);

    expect(listBuiltin).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
    expect(hookHarness.setters[4]).toHaveBeenLastCalledWith('');
  });
});
