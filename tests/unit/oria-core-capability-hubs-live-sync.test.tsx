import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePluginManagement } from '../../src/features/plugin-management';
import { useOriaCoreCapabilityHubs } from '../../src/modules/oria-shell/hooks/useOriaCoreCapabilityHubs';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  oriaCoreInvalidationBus.resetForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function setup() {
  const api = {
    listHubSkills: vi.fn(async () => []),
    getHubMcpCatalog: vi.fn(async (): Promise<{ servers: { name: string }[] }> => ({
      servers: [],
    })),
    addHubMcpServer: vi.fn(async () => undefined),
    removeHubMcpServer: vi.fn(async () => ({ ok: true })),
    authMcpServer: vi.fn(async () => ({ status: 'approved' })),
    testMcpServer: vi.fn(async () => ({ ok: true })),
    getHubMemoryStatus: vi.fn(async () => ({ providers: [] })),
    getCuratorStatus: vi.fn(async () => ({})),
    listHubCronJobs: vi.fn(async () => []),
    getCronDeliveryTargets: vi.fn(async () => []),
    getAutomationBlueprints: vi.fn(async () => ({ blueprints: [] })),
    toggleHubSkill: vi.fn(async () => ({})),
    setMcpServerEnabled: vi.fn(async () => ({})),
    resetHubMemory: vi.fn(async () => ({})),
    installSkillFromHub: vi.fn(async () => ({ name: 'install-skill' })),
    listHubSkillSources: vi.fn(async () => ({
      sources: [],
      featured: [],
      indexAvailable: true,
      installed: {},
    })),
    searchSkillsHub: vi.fn(),
    getHubActionStatus: vi.fn(async () => ({ running: false, exitCode: 0 })),
    installHubMcpEntry: vi.fn(async () => ({ ok: true, background: true, action: 'install-mcp' })),
  };
  vi.stubGlobal('electronAPI', undefined);
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { oriaCore: api } });
  return api;
}
async function flush() {
  await act(async () => {
    vi.advanceTimersByTime(200);
  });
}

describe('capability hub live inventory', () => {
  it('keeps mentions immediate and cancels a deferred marketplace preload on unmount', async () => {
    const api = setup();
    const idle = vi.fn((_run: () => void) => 15);
    const cancel = vi.fn();
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', cancel);
    const { unmount } = renderHook(() => useOriaCoreCapabilityHubs({ warmWorkspace: true }));
    await flush();
    expect(api.getHubMcpCatalog).toHaveBeenCalledOnce();
    expect(api.listHubSkills).not.toHaveBeenCalled();
    unmount();
    expect(cancel).toHaveBeenCalledWith(15);
    idle.mock.calls[0][0]();
    expect(api.listHubSkillSources).not.toHaveBeenCalled();
  });

  it('keeps composer mentions available in a detached thread without warming the marketplace', async () => {
    const api = setup();
    const { result } = renderHook(() => useOriaCoreCapabilityHubs({ warmMentions: true }));
    await flush();
    expect(api.getHubMcpCatalog).toHaveBeenCalledOnce();
    expect(result.current.lists.mcp).toEqual({ servers: [] });
    expect(api.listHubSkills).not.toHaveBeenCalled();
    expect(api.listHubSkillSources).not.toHaveBeenCalled();
  });

  it('preloads the boot inventories without opening the hub and reuses them on first access', async () => {
    const api = setup();
    const plugins = {
      list: vi.fn(async () => ({ plugins: [{ id: 'local', name: 'Local plugin' }] })),
      listBuiltin: vi.fn(async () => [{ id: 'github' }]),
      listMarketplace: vi.fn(async () => [{ id: 'figma' }]),
      listMarketplaceSources: vi.fn(async () => [{ id: 'marketplace' }]),
    };
    const skill = { listMarketplace: vi.fn(async () => ({ skills: [{ id: 'skill' }], total: 1 })) };
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { oriaCore: api, plugins, skill },
    });
    const { result, unmount } = renderHook(() =>
      useOriaCoreCapabilityHubs({ warmWorkspace: true })
    );
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(api.listHubSkills).toHaveBeenCalledOnce();
    expect(result.current.hub).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.lists.skills).toEqual([]);
    expect(result.current.lists.mcp).toEqual({ servers: [] });
    expect(result.current.skillsHub.sources?.indexAvailable).toBe(true);
    expect(plugins.list).toHaveBeenCalledTimes(1);
    expect(plugins.listBuiltin).toHaveBeenCalledTimes(1);
    expect(plugins.listMarketplace).toHaveBeenCalledTimes(1);
    expect(plugins.listMarketplaceSources).toHaveBeenCalledTimes(1);
    expect(skill.listMarketplace).toHaveBeenCalledTimes(1);
    const pluginState = renderHook(() => usePluginManagement({ enabled: true, labels: {} }));
    expect(pluginState.result.current).toMatchObject({
      plugins: [{ id: 'local' }],
      builtinPlugins: [{ id: 'github' }],
      marketplacePlugins: [{ id: 'figma' }],
      marketplaceSources: [{ id: 'marketplace' }],
      marketplaceSkills: [{ id: 'skill' }],
      marketplaceSkillTotal: 1,
    });
    await act(async () => pluginState.result.current.refreshMarketplace(false));
    expect(plugins.listMarketplace).toHaveBeenCalledTimes(1);
    expect(skill.listMarketplace).toHaveBeenCalledTimes(1);

    await act(async () => {
      result.current.activateHub('skills');
      result.current.loadSkillHubSources();
    });
    expect(api.listHubSkills).toHaveBeenCalledTimes(1);
    expect(api.listHubSkillSources).toHaveBeenCalledTimes(1);
    unmount();

    const remount = renderHook(() => useOriaCoreCapabilityHubs({ warmWorkspace: true }));
    expect(remount.result.current.lists.skills).toEqual([]);
    expect(remount.result.current.skillsHub.sources?.indexAvailable).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(1);
    expect(plugins.list).toHaveBeenCalledTimes(1);
  });

  it('shares the in-flight preload with the marketplace and keeps stale sources on timeout', async () => {
    const api = setup();
    const sources = { sources: [], featured: [], indexAvailable: true, installed: {} };
    let complete!: (value: typeof sources) => void;
    api.listHubSkillSources.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        })
    );
    const { result } = renderHook(() => useOriaCoreCapabilityHubs({ warmWorkspace: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    await act(async () => result.current.loadSkillHubSources());
    expect(api.listHubSkillSources).toHaveBeenCalledTimes(1);
    await act(async () => complete(sources));

    api.listHubSkillSources.mockRejectedValueOnce(
      new Error('Oria Core REST request timed out after 12000ms')
    );
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await act(async () => result.current.loadSkillHubSources());
    expect(result.current.skillsHub).toMatchObject({
      sources,
      sourcesOffline: true,
      sourcesLoading: false,
      error: null,
    });
    api.searchSkillsHub.mockRejectedValueOnce(new Error('Marketplace offline'));
    await act(async () => result.current.searchSkillHub('tools'));
    expect(result.current.skillsHub).toMatchObject({ searchOffline: true, error: null });

    await act(async () => result.current.loadSkillHubSources(true));
    expect(result.current.skillsHub.sourcesOffline).toBe(false);
    expect(api.listHubSkillSources).toHaveBeenCalledTimes(3);
  });

  it('keeps the shared mention catalog available while an inactive MCP hub refreshes', async () => {
    const api = setup();
    const { result } = renderHook(() => useOriaCoreCapabilityHubs({ warmWorkspace: true }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(api.getHubMcpCatalog).toHaveBeenCalledOnce();
    api.getHubMcpCatalog.mockRejectedValueOnce(new Error('temporary'));
    act(() => oriaCoreInvalidationBus.emit(['mcp']));
    await flush();
    expect(result.current.lists.mcp).toEqual({ servers: [] });
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(2);
    await act(async () => result.current.activateHub('mcp'));
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(3);
  });

  it('shares one fresh catalog across visible consumers and drops pre-change reads immediately', async () => {
    const api = setup();
    const old = Promise.withResolvers<{ servers: { name: string }[] }>();
    const fresh = { servers: [{ name: 'fresh' }] };
    api.getHubMcpCatalog.mockReturnValueOnce(old.promise).mockResolvedValueOnce(fresh);
    const panel = renderHook(() => useOriaCoreCapabilityHubs());
    const mentions = renderHook(() => useOriaCoreCapabilityHubs({ warmMentions: true }));
    await act(async () => panel.result.current.activateHub('mcp'));
    expect(api.getHubMcpCatalog).toHaveBeenCalledOnce();
    act(() => {
      window.dispatchEvent(new CustomEvent('oria-core:invalidate', { detail: ['mcp', 'config'] }));
      oriaCoreInvalidationBus.emit(['mcp']);
    });
    await act(async () => old.resolve({ servers: [{ name: 'obsolete' }] }));
    expect(panel.result.current.lists.mcp).toBeNull();
    expect(mentions.result.current.lists.mcp).toBeNull();
    await flush();
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(2);
    expect(panel.result.current.lists.mcp).toEqual(fresh);
    expect(mentions.result.current.lists.mcp).toEqual(fresh);
  });

  it('never revives cached or pending catalogs across a profile round trip and retries after failure', async () => {
    const api = setup();
    const old = Promise.withResolvers<{ servers: { name: string }[] }>();
    const test = Promise.withResolvers<{ ok: boolean }>();
    api.testMcpServer.mockReturnValueOnce(test.promise);
    const fresh = { servers: [{ name: 'today' }] };
    api.getHubMcpCatalog
      .mockResolvedValueOnce({ servers: [{ name: 'yesterday' }] })
      .mockReturnValueOnce(old.promise)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(fresh);
    const { result, rerender } = renderHook(
      (profile: string) => useOriaCoreCapabilityHubs({ mcpProfile: profile, warmMentions: true }),
      { initialProps: 'alice' }
    );
    await act(async () => result.current.activateHub('mcp'));
    expect(result.current.lists.mcp?.servers[0].name).toBe('yesterday');
    await act(async () => {
      result.current.testMcpServer('example');
      result.current.refresh();
    });
    expect(api.testMcpServer).toHaveBeenCalledWith({ profile: 'alice', name: 'example' });
    await act(async () => rerender('bob'));
    expect(api.getHubMcpCatalog).toHaveBeenLastCalledWith({ profile: 'bob' });
    expect(result.current.lists.mcp).toBeNull();
    expect(result.current.error).toBe('offline');
    await act(async () => rerender('alice'));
    expect(api.getHubMcpCatalog).toHaveBeenLastCalledWith({ profile: 'alice' });
    await act(async () => {
      old.resolve({ servers: [{ name: 'late' }] });
      test.resolve({ ok: true });
    });
    expect(result.current.error).toBeNull();
    expect(result.current.mcpMutation.tests).toEqual({});
    expect(result.current.lists.mcp).toEqual(fresh);
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(4);
  });

  it('replaces idle mentions on a profile change while preserving an unrelated panel', async () => {
    const api = setup();
    api.getHubMcpCatalog
      .mockResolvedValueOnce({ servers: [{ name: 'default' }] })
      .mockResolvedValueOnce({ servers: [{ name: 'research' }] });
    const { result, rerender } = renderHook(
      (profile: string | null) =>
        useOriaCoreCapabilityHubs({ mcpProfile: profile, warmMentions: true }),
      { initialProps: null as string | null }
    );
    await act(async () => result.current.activateHub('skills'));
    await act(async () => rerender('research'));
    expect(result.current.lists.mcp?.servers[0].name).toBe('research');
    expect(result.current.hub).toBe('skills');
    expect(result.current.lists.skills).toEqual([]);
    expect(api.listHubSkills).toHaveBeenCalledOnce();
    await act(async () => {
      await result.current.addMcpServer({ name: 'example', url: 'https://example.test' });
      result.current.toggleMcpServer('example', true);
      result.current.startMcpOAuth('example');
      result.current.installMcpEntry('example', {});
      await result.current.removeMcpServer('example');
    });
    for (const request of [
      api.addHubMcpServer,
      api.setMcpServerEnabled,
      api.authMcpServer,
      api.installHubMcpEntry,
      api.getHubActionStatus,
      api.removeHubMcpServer,
    ]) {
      expect(request).toHaveBeenCalledWith(expect.objectContaining({ profile: 'research' }));
    }
    expect(result.current.mcpMutation.oauth.example.flow?.status).toBe('approved');
    await flush();
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(3);
    expect(api.listHubSkills).toHaveBeenCalledOnce();
  });

  it('does not reuse invalidated data on remount during a pending debounce', async () => {
    const api = setup();
    const first = renderHook(() => useOriaCoreCapabilityHubs({ warmMentions: true }));
    await flush();
    act(() => oriaCoreInvalidationBus.emit(['mcp']));
    first.unmount();
    const second = renderHook(() => useOriaCoreCapabilityHubs({ warmMentions: true }));
    expect(second.result.current.lists.mcp).toBeNull();
    await flush();
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(2);
  });

  it('retains the last catalog after a failed manual refresh and retries immediately on reopen', async () => {
    const api = setup();
    const { result } = renderHook(() => useOriaCoreCapabilityHubs());
    await act(async () => result.current.activateHub('mcp'));
    api.getHubMcpCatalog.mockRejectedValueOnce(new Error('offline'));
    await act(async () => result.current.refresh());
    expect(result.current.error).toBe('offline');
    expect(result.current.lists.mcp).toEqual({ servers: [] });
    act(() => result.current.close());
    await act(async () => result.current.activateHub('mcp'));
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(3);
    expect(result.current.error).toBeNull();
  });

  it('refreshes the active hub once per burst and expires inactive caches without eager reads', async () => {
    const api = setup();
    const { result, unmount } = renderHook(() => useOriaCoreCapabilityHubs());
    await act(async () => result.current.activateHub('skills'));
    await act(async () => result.current.activateHub('mcp'));
    expect(result.current.lists.skills).toEqual([]);
    act(() => {
      oriaCoreInvalidationBus.emit(['skills', 'mcp']);
      oriaCoreInvalidationBus.emit(['skills', 'mcp']);
    });
    await flush();
    expect(result.current.lists.skills).toBeNull();
    expect(api.listHubSkills).toHaveBeenCalledTimes(1);
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(2);
    await flush();
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(2);
    await act(async () => result.current.close());
    act(() => oriaCoreInvalidationBus.emit(['mcp']));
    await flush();
    expect(result.current.lists.mcp).toBeNull();
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(2);
    unmount();
    oriaCoreInvalidationBus.emit(['mcp']);
    await flush();
    expect(api.getHubMcpCatalog).toHaveBeenCalledTimes(2);
  });

  it('refreshes scoped cron and memory inventories after background changes', async () => {
    const api = setup();
    const { result } = renderHook(() => useOriaCoreCapabilityHubs());
    await act(async () => result.current.activateHub('cron'));
    await act(async () => result.current.setCronProfile('research'));
    const cronReads = api.listHubCronJobs.mock.calls.length;
    act(() => oriaCoreInvalidationBus.emit(['cron']));
    await flush();
    expect(api.listHubCronJobs).toHaveBeenCalledTimes(cronReads + 1);
    expect(api.listHubCronJobs).toHaveBeenLastCalledWith({ profile: 'research' });
    await act(async () => result.current.activateHub('memory'));
    act(() => oriaCoreInvalidationBus.emit(['memory']));
    await flush();
    expect(api.getHubMemoryStatus).toHaveBeenCalledTimes(2);
    expect(api.getCuratorStatus).toHaveBeenCalledTimes(2);
  });

  it('keeps sidebar cron inventory live while the hub is closed, preserving it during refresh', async () => {
    const api = setup();
    const { result } = renderHook(() => useOriaCoreCapabilityHubs());
    await act(async () => result.current.refreshCronJobs());
    expect(result.current.hub).toBeNull();
    expect(result.current.lists.cron).toEqual([]);
    let complete!: (jobs: never[]) => void;
    api.listHubCronJobs.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        })
    );
    act(() => oriaCoreInvalidationBus.emit(['cron']));
    await flush();
    expect(api.listHubCronJobs).toHaveBeenCalledTimes(2);
    expect(result.current.lists.cron).toEqual([]);
    await act(async () => complete([]));
    expect(result.current.hub).toBeNull();
    expect(result.current.lists.cron).toEqual([]);
  });

  it('broadcasts successful storefront skill, MCP, and memory changes to other subscribers', async () => {
    setup();
    const listener = vi.fn();
    const stop = oriaCoreInvalidationBus.subscribe(['skills', 'mcp', 'memory', 'config'], listener);
    const { result } = renderHook(() => useOriaCoreCapabilityHubs());
    await act(async () => result.current.toggleSkill('local', false));
    await act(async () => result.current.toggleMcpServer('github', false));
    act(() => result.current.requestMemoryReset('memory'));
    await act(async () => result.current.confirmMemoryReset());
    await flush();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(new Set(listener.mock.calls[0][0])).toEqual(
      new Set(['skills', 'mcp', 'memory', 'config'])
    );
    stop();
  });

  it('broadcasts completed skill and MCP installs even when their hub is inactive', async () => {
    const api = setup();
    const listener = vi.fn();
    const stop = oriaCoreInvalidationBus.subscribe(['skills', 'mcp', 'config'], listener);
    const { result } = renderHook(() => useOriaCoreCapabilityHubs());
    await act(async () => result.current.installSkill('hub/example'));
    await act(async () => result.current.installMcpEntry('github', {}));
    await flush();
    expect(new Set(listener.mock.calls[0][0])).toEqual(new Set(['skills', 'mcp', 'config']));
    expect(api.getHubActionStatus).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'install-skill' })
    );
    expect(api.getHubActionStatus).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'install-mcp' })
    );
    expect(api.listHubSkills).not.toHaveBeenCalled();
    expect(api.getHubMcpCatalog).not.toHaveBeenCalled();
    stop();
  });

  it('does not broadcast a failed skill or MCP toggle', async () => {
    const api = setup();
    api.toggleHubSkill.mockRejectedValueOnce(new Error('rejected'));
    api.setMcpServerEnabled.mockRejectedValueOnce(new Error('rejected'));
    const listener = vi.fn();
    const stop = oriaCoreInvalidationBus.subscribe(['skills', 'mcp', 'config'], listener);
    const { result } = renderHook(() => useOriaCoreCapabilityHubs());
    await act(async () => result.current.toggleSkill('local', false));
    await act(async () => result.current.toggleMcpServer('github', false));
    await flush();
    expect(listener).not.toHaveBeenCalled();
    expect(result.current.skillsHub.error).toBe('rejected');
    expect(result.current.mcpMutation.error).toBe('rejected');
    stop();
  });
});
