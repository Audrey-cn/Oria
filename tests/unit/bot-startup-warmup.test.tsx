import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BotRuntimeProvider,
  useOptionalBotRuntime,
} from '../../src/modules/bot-shell/context/BotRuntimeContext';
import {
  getCachedCompanionConfig,
  invalidateCompanionConfigCache,
  preloadDefaultCompanionConfig,
  readCompanionConfig,
} from '../../src/modules/bot-shell/hooks/useBotEnvironment';
import { useBotShellMode } from '../../src/modules/bot-shell/hooks/useBotShellMode';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import { writeBotBackendConfig } from '../../src/modules/bot-shell/model/botBackendConfig';

const originalUrl = window.location.href;

afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', originalUrl);
  sessionStorage.clear();
  localStorage.clear();
});

function installBridge({ includeChief = false } = {}) {
  const names = ['primary', 'remote', 'cli', 'unlisted', 'beta', 'gamma', 'delta'];
  if (includeChief) names.splice(1, 0, 'default');
  const profiles = names.filter((name) => name !== 'unlisted');
  const sessions = names.map((profile, index) => ({
    profile,
    sessionId: 'boot-' + profile,
    title: 'Bot Chat',
    workspaceKind: 'projectless',
    archived: false,
    parentSessionId: null,
    source: profile === 'remote' ? 'telegram' : 'desktop',
    kind: profile === 'unlisted' ? 'group' : 'direct',
    updatedAt: new Date(Date.UTC(2026, 11, 10 - index)).toISOString(),
  }));
  writeBotBackendConfig('cli', { engine: 'codex-cli' });
  const oriaCore = {
    listProfiles: vi.fn(async () => profiles),
    getProfileCatalog: vi.fn(async () => ({
      activeProfile: null,
      profiles: profiles.map((profile) => ({ profile, name: profile })),
    })),
    listSessions: vi.fn(async () => sessions),
    onEvent: vi.fn(() => () => {}),
    activateSession: vi.fn(async (_id: string) => {}),
    getHistory: vi.fn(async () => [{ role: 'assistant', content: 'Authoritative history' }]),
    prefetchHistoryWindow: vi.fn(async (_input: { sessionId: string }) => ({
      messages: [{ role: 'assistant', content: 'Recent history' }],
      previousCursor: null,
    })),
  };
  vi.stubGlobal('electronAPI', { oriaCore });
  return oriaCore;
}

function renderRuntime() {
  return renderHook(() => useOptionalBotRuntime()!.shell, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <BotRuntimeProvider language="en">{children}</BotRuntimeProvider>
    ),
  });
}

describe('Bot startup warmup', () => {
  it('paces inactive profiles and prioritizes a requested drawer without waiting for background data', async () => {
    const api = installBridge();
    const first = Promise.withResolvers<never[]>();
    const listHubCronJobs = vi
      .fn(async (_input: { profile: string }) => [] as never[])
      .mockReturnValueOnce(first.promise);
    Object.assign(api, { prefetchHistoryWindow: undefined, listHubCronJobs });
    const idle = vi.fn((_run: () => void) => 10);
    const cancel = vi.fn();
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', cancel);
    const { result, unmount } = renderRuntime();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(listHubCronJobs).not.toHaveBeenCalled();
    act(() => idle.mock.calls[0][0]());
    expect(listHubCronJobs).toHaveBeenCalledExactlyOnceWith({ profile: 'primary' });
    act(() => {
      result.current.selectProfile('beta');
      result.current.setDrawerTab('routines');
    });
    await waitFor(() => expect(listHubCronJobs).toHaveBeenLastCalledWith({ profile: 'beta' }));
    expect(listHubCronJobs).toHaveBeenCalledTimes(2);
    await act(async () => first.resolve([]));
    expect(idle).toHaveBeenCalledTimes(2);
    unmount();
    expect(cancel).toHaveBeenCalledWith(10);
    idle.mock.calls[1][0]();
    expect(listHubCronJobs).toHaveBeenCalledTimes(2);
  });

  it('does not supersede the initial catalog on focus, but refreshes once ready', async () => {
    const api = installBridge();
    const { result } = renderRuntime();
    fireEvent.focus(window);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(api.listSessions).toHaveBeenCalledOnce();
    fireEvent.focus(window);
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2));
  });

  it('shares the import and opens the warmed surface synchronously without loading cards twice', async () => {
    const api = installBridge();
    const first = useBotShellMode.preload();
    expect(useBotShellMode.preload()).toBe(first);
    await first;
    expect(api.listProfiles).not.toHaveBeenCalled();
    expect(api.activateSession).not.toHaveBeenCalled();

    function Host() {
      const { botsSurface, modeToggle } = useBotShellMode('en', { prerenderBots: true });
      return (
        <>
          {modeToggle}
          {botsSurface}
        </>
      );
    }
    render(<Host />);
    await waitFor(() => expect(api.getHistory).toHaveBeenCalledOnce());
    const prebuilt = await waitFor(() => {
      const surface = document.querySelector('[data-shell-surface="bots"]');
      expect(surface?.hasAttribute('inert')).toBe(true);
      expect(surface?.querySelector('.bot-card')).toBeTruthy();
      return surface;
    });
    expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    expect(screen.getByRole('region', { name: 'Bots' })).toBeTruthy();
    expect(document.querySelector('[data-shell-surface="bots"]')).toBe(prebuilt);
    expect(api.listProfiles).toHaveBeenCalledOnce();
    expect(api.listSessions).toHaveBeenCalledOnce();
  });

  it('reads two local previews sequentially before idle and keeps selection authoritative', async () => {
    const api = installBridge();
    const first = Promise.withResolvers<Awaited<ReturnType<typeof api.prefetchHistoryWindow>>>();
    api.prefetchHistoryWindow.mockReturnValueOnce(first.promise);
    const idle = vi.fn(() => 1);
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    const { result } = renderRuntime();
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(api.prefetchHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: 'boot-beta' });
    await act(async () =>
      first.resolve({
        messages: [{ role: 'assistant', content: 'First preview' }],
        previousCursor: null,
      })
    );
    expect(api.prefetchHistoryWindow.mock.calls.flat()).toEqual([
      { sessionId: 'boot-beta' },
      { sessionId: 'boot-gamma' },
    ]);
    expect(idle).toHaveBeenCalledOnce();
    expect(api.activateSession).toHaveBeenCalledExactlyOnceWith('boot-primary');
    const claim = Promise.withResolvers<void>();
    api.activateSession.mockReturnValueOnce(claim.promise);
    act(() => result.current.selectProfile('beta'));
    expect(result.current.thread.messages[0]?.text).toBe('First preview');
    expect(result.current.activeHistoryPrefetched).toBe(true);
    await act(async () => claim.resolve());
    expect(result.current.thread.messages[0]?.text).toBe('Authoritative history');
    expect(result.current.activeHistoryPrefetched).toBe(false);
  });

  it('releases a stalled preview after its deadline and ignores late results', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const api = installBridge();
    const stalled = Promise.withResolvers<Awaited<ReturnType<typeof api.prefetchHistoryWindow>>>();
    api.prefetchHistoryWindow.mockReturnValueOnce(stalled.promise);
    const { result } = renderRuntime();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(api.prefetchHistoryWindow).toHaveBeenCalledExactlyOnceWith({ sessionId: 'boot-beta' });
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(api.prefetchHistoryWindow).toHaveBeenLastCalledWith({ sessionId: 'boot-gamma' });
    await act(async () =>
      stalled.resolve({
        messages: [{ role: 'assistant', content: 'Expired preview' }],
        previousCursor: null,
      })
    );
    expect(result.current.companion.threads['boot-beta']?.loaded).not.toBe(true);
  });

  it('leaves unopened idle rows out of the runtime thread table but retains live turns', async () => {
    const api = installBridge();
    const sessions = await api.listSessions();
    api.listSessions.mockResolvedValue([
      ...sessions,
      ...Array.from({ length: 250 }, (_, index) => ({
        ...sessions[0],
        sessionId: 'bulk-' + index,
        running: index === 1,
        updatedAt: '2020-01-01T00:00:00.000Z',
      })),
    ]);
    const { result } = renderRuntime();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(
      Object.keys(result.current.companion.threads).filter((id) => id.startsWith('bulk-'))
    ).toEqual(['bulk-1']);
    expect(result.current.companion.threads['bulk-1']?.running).toBe(true);
  });

  it('discards pending previews and stops the queue when the host unmounts', async () => {
    const api = installBridge();
    const first = Promise.withResolvers<Awaited<ReturnType<typeof api.prefetchHistoryWindow>>>();
    api.prefetchHistoryWindow.mockReturnValueOnce(first.promise);
    const { result, unmount } = renderRuntime();
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(api.prefetchHistoryWindow).toHaveBeenCalledOnce();
    unmount();
    await act(async () => first.resolve({ messages: [], previousCursor: null }));
    expect(api.prefetchHistoryWindow).toHaveBeenCalledOnce();
  });

  it('yields to the main companion when it is already claiming the Chief history', async () => {
    const api = installBridge({ includeChief: true });
    vi.stubGlobal('electronAPI', { oriaCore: api, companion: { surface: 'main' } });
    const { result } = renderRuntime();
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(api.activateSession).toHaveBeenCalledWith('boot-default');
    expect(api.prefetchHistoryWindow).not.toHaveBeenCalledWith({ sessionId: 'boot-default' });
  });

  it('does not schedule auxiliary window previews', async () => {
    window.history.replaceState(null, '', '?windowType=thread&sessionId=boot-primary');
    const api = installBridge();
    const idle = vi.fn(() => 1);
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', vi.fn());
    const { result } = renderRuntime();
    await waitFor(() => expect(result.current.thread.loaded).toBe(true));
    expect(api.prefetchHistoryWindow).not.toHaveBeenCalled();
    expect(idle).not.toHaveBeenCalled();
  });

  it('shares the pending default binding and skips a redundant preload until invalidated', async () => {
    const getWorkspaceConfig = vi.fn(async () => ({
      profile: null,
      values: { sshHost: 'studio' },
    }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { getWorkspaceConfig } });
    const api = window.electronAPI.oriaCoreRuntime;
    await Promise.all([preloadDefaultCompanionConfig(), readCompanionConfig(api, 'Default')]);
    await preloadDefaultCompanionConfig();
    expect(getWorkspaceConfig).toHaveBeenCalledExactlyOnceWith({ profile: null });
    expect(getCachedCompanionConfig(null)?.sshHost).toBe('studio');
    invalidateCompanionConfigCache('default');
    await preloadDefaultCompanionConfig();
    expect(getWorkspaceConfig).toHaveBeenCalledTimes(2);
    await readCompanionConfig(api, null);
    expect(getWorkspaceConfig).toHaveBeenCalledTimes(3);
  });
});
