import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useOriaCoreDesktopSurface,
  readMatchingBrowserPreview,
  type UseOriaCoreDesktopSurfaceInput,
} from '../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface';
import type { BrowserViewReadResult } from '../../src/modules/oria-shell/model/desktop-workspace-state';
import { ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY } from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

let onHostEvent: ((event: any) => void) | undefined;
const close = vi.fn(async () => ({ ok: true }));
const read = vi.fn(
  async (_input: any): Promise<{ ok: boolean; value?: BrowserViewReadResult; error?: string }> => ({
    ok: true,
    value: undefined,
  })
);
const respond = vi.fn(async () => undefined);
const input = (
  overrides: Partial<UseOriaCoreDesktopSurfaceInput> = {}
): UseOriaCoreDesktopSurfaceInput => ({
  activeSessionId: 's1',
  ownedSessionIds: ['s1'],
  workspaceKindBySessionId: { s1: 'projectless', s2: 'projectless' },
  activeCwd: null,
  onMessageReaction: vi.fn(),
  onRevealSidebar: vi.fn(),
  onRevealChat: vi.fn(),
  onRevealWorkspace: vi.fn(),
  ...overrides,
});

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      browserView: { close, read, setBounds: vi.fn(async () => ({ ok: true })) },
      oriaCore: {
        onEvent: vi.fn((callback) => {
          onHostEvent = callback;
          return () => {
            onHostEvent = undefined;
          };
        }),
        resolvePreviewTarget: vi.fn(async ({ target }: { target: string }) => ({
          kind: 'url',
          source: target,
          label: target,
          url: target,
        })),
        respondDesktopRead: respond,
      },
    },
  });
});
afterEach(cleanup);

describe('Stable native browser workspace identity', () => {
  it('keeps an initially empty browser tab and scope stable through multiple native URL changes and exact close', async () => {
    const { result } = renderHook(() => useOriaCoreDesktopSurface(input()));
    act(() => result.current.ensurePreviewTab());
    const originalId = result.current.activeTabId;
    expect(originalId).toBe('preview');
    for (const url of ['https://one.test/', 'https://one.test/redirect', 'https://two.test/']) {
      await act(async () => result.current.openPreview(url, { origin: 'tab-nav' }));
      expect(result.current.activeTabId).toBe(originalId);
      expect(result.current.tabs).toHaveLength(1);
      expect(result.current.state.previewTabs).toHaveLength(1);
      expect(result.current.state.previewTabs[0]).toMatchObject({
        id: originalId,
        target: { url },
      });
      expect(result.current.previewScopeId).toBe('oria-core-preview:s1:preview');
    }
    close.mockClear();
    act(() => result.current.closeTab(originalId!));
    expect(close.mock.calls).toEqual([[{ scopeId: 'oria-core-preview:s1:preview' }]]);
    expect(result.current.tabs).toEqual([]);
    expect(result.current.state.previewTabs).toEqual([]);
  });

  it('selects the active stable browser for agent reads and creates a genuinely empty new browser', async () => {
    const props = input();
    const { result } = renderHook(() => useOriaCoreDesktopSurface(props));
    await act(async () => result.current.openPreview('https://first.test/'));
    const first = result.current.activeTabId!;
    await act(async () =>
      result.current.openPreview('https://first.test/next', { origin: 'tab-nav' })
    );
    await act(async () => result.current.openPreview('https://second.test/'));
    act(() => result.current.activateTab(first));
    expect(result.current.previewScopeId).toBe(`oria-core-preview:s1:${first}`);
    expect(result.current.previewUrl).toBe('https://first.test/next');
    act(() =>
      onHostEvent?.({
        ownerId: 7,
        receivedAt: 1,
        type: 'preview.read.request',
        session_id: 's1',
        payload: { request_id: 'active-browser' },
      })
    );
    await waitFor(() =>
      expect(read).toHaveBeenCalledWith({ scopeId: `oria-core-preview:s1:${first}` })
    );
    act(() => result.current.ensurePreviewTab());
    expect(result.current.activeTabId).toBe('preview');
    expect(result.current.previewScopeId).toBeNull();
    expect(result.current.previewUrl).toBeNull();
    await act(async () => result.current.openPreview('https://new.test/', { origin: 'tab-nav' }));
    expect(result.current.state.previewTabs.map((tab) => tab.id)).toEqual([
      first,
      'url:https://second.test/',
      'preview',
    ]);
    act(() => result.current.ensurePreviewTab());
    expect(result.current.activeTabId).toMatch(/^preview:/);
    expect(result.current.previewScopeId).toBeNull();
    expect(result.current.previewUrl).toBeNull();
    const emptyId = result.current.activeTabId!;
    close.mockClear();
    act(() => result.current.closeTab(emptyId));
    expect(close).toHaveBeenCalledWith({ scopeId: `oria-core-preview:s1:${emptyId}` });
  });

  it('releases all prior owned scopes once and never closes another session scopes', async () => {
    const initial = input({ ownedSessionIds: ['s1', 's2'] });
    const { result, rerender } = renderHook((props) => useOriaCoreDesktopSurface(props), {
      initialProps: initial,
    });
    await act(async () => result.current.openPreview('https://one.test/'));
    const firstId = result.current.activeTabId!;
    rerender({ ...initial, activeSessionId: 's2' });
    await act(async () => result.current.openPreview('https://two.test/'));
    close.mockClear();
    rerender({ ...initial, activeSessionId: 's2', ownedSessionIds: ['s2'] });
    expect(close.mock.calls).toEqual([
      [{ scopeId: 'oria-core-preview:s1:preview' }],
      [{ scopeId: `oria-core-preview:s1:${firstId}` }],
    ]);
    expect(result.current.previewScopeId).toBe('oria-core-preview:s2:url:https://two.test/');
  });

  it('restores a URL tab payload under its existing topology identity', async () => {
    localStorage.setItem(
      ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY,
      JSON.stringify({
        s1: {
          right: {
            tabIds: ['url:https://restored.test/'],
            activeTabId: 'url:https://restored.test/',
          },
        },
      })
    );
    const props = input();
    const { result } = renderHook(() => useOriaCoreDesktopSurface(props));
    await act(async () =>
      result.current.openPreview('https://restored.test/', { origin: 'tab-nav' })
    );
    await act(async () =>
      result.current.openPreview('https://restored.test/new', { origin: 'tab-nav' })
    );
    expect(result.current.activeTabId).toBe('url:https://restored.test/');
    expect(result.current.state.previewTabs).toHaveLength(1);
    expect(result.current.state.previewTabs[0]).toMatchObject({
      id: 'url:https://restored.test/',
      target: { url: 'https://restored.test/new' },
    });
  });

  it('accepts a natural navigation read whose current URL matches the active payload', async () => {
    const page = {
      kind: 'url' as const,
      requested_url: 'https://initial.test/',
      current_url: 'https://current.test/',
      url: 'https://current.test/',
      title: 'Current',
      text: 'Visible',
      start: 0,
      end: 7,
      total_chars: 7,
    };
    await expect(
      readMatchingBrowserPreview(
        { read: vi.fn(async () => ({ ok: true, value: page })) },
        'oria-core-preview:s1:preview',
        'https://current.test/',
        {}
      )
    ).resolves.toEqual(page);
  });

  it('only forwards paging for foreground reads and omits account URL parameters', async () => {
    const url = 'https://example.test/demo?code=private#secret';
    const page = {
      kind: 'url' as const,
      requested_url: url,
      current_url: url,
      url,
      title: 'Current',
      text: 'Page',
      start: 0,
      end: 4,
      total_chars: 4,
    };
    const read = vi.fn(async () => ({ ok: true, value: page }));
    const options = { start: 0, count: 4, manualCopy: true, scopeId: 'other' };
    expect(
      await readMatchingBrowserPreview({ read }, 'active', url, options, () => false)
    ).toBeNull();
    expect(read).not.toHaveBeenCalled();
    const result = await readMatchingBrowserPreview({ read }, 'active', url, options, () => true);
    expect(read).toHaveBeenCalledWith({ scopeId: 'active', start: 0, count: 4 });
    expect(result).toEqual({
      ...page,
      url: 'https://example.test/demo',
      current_url: 'https://example.test/demo',
      requested_url: 'https://example.test/demo',
    });
  });

  it('closes an empty active browser without deleting another tab payload', async () => {
    const props = input();
    const { result } = renderHook(() => useOriaCoreDesktopSurface(props));
    await act(async () => result.current.openPreview('https://keep.test/'));
    act(() => result.current.ensurePreviewTab());
    close.mockClear();
    act(() => result.current.closePreview());
    expect(close.mock.calls).toEqual([[{ scopeId: 'oria-core-preview:s1:preview' }]]);
    expect(result.current.state.previewTabs.map((tab) => tab.id)).toEqual([
      'url:https://keep.test/',
    ]);
    expect(result.current.previewScopeId).toBe('oria-core-preview:s1:url:https://keep.test/');
  });

  it('keeps a pending navigation bound to its original browser when the active tab changes', async () => {
    const props = input();
    const { result } = renderHook(() => useOriaCoreDesktopSurface(props));
    await act(async () => result.current.openPreview('https://first.test/'));
    const first = result.current.activeTabId!;
    await act(async () => result.current.openPreview('https://second.test/'));
    const second = result.current.activeTabId!;
    act(() => result.current.activateTab(first));
    let finish!: (target: any) => void;
    vi.mocked(window.electronAPI.oriaCore.resolvePreviewTarget).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.openPreview('https://first.test/next', { origin: 'tab-nav' });
    });
    act(() => result.current.activateTab(second));
    await act(async () => {
      finish({
        kind: 'url',
        source: 'https://first.test/next',
        label: 'Next',
        url: 'https://first.test/next',
      });
      await pending;
    });
    expect(result.current.activeTabId).toBe(second);
    expect(result.current.previewUrl).toBe('https://second.test/');
    expect(result.current.state.previewTabs.find((tab) => tab.id === first)?.target).toMatchObject({
      url: 'https://first.test/next',
    });
    expect(result.current.state.previewTabs.find((tab) => tab.id === second)?.target).toMatchObject(
      { url: 'https://second.test/' }
    );
  });
});

describe('Native URL reads during initial navigation', () => {
  const url = 'https://initial.test/';
  const page = {
    kind: 'url' as const,
    requested_url: url,
    current_url: url,
    url,
    title: 'Initial page',
    text: 'iew native fixture text:',
    start: 8,
    end: 32,
    total_chars: 48,
  };
  const request = {
    ownerId: 7,
    receivedAt: 1,
    type: 'preview.read.request',
    session_id: 's1',
    payload: { request_id: 'preview-url', start: 8, count: 24 },
  };
  const response = { sessionId: 's1', kind: 'preview', requestId: 'preview-url' };

  beforeEach(() => {
    vi.useFakeTimers();
    read.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  async function startRead() {
    const hook = renderHook((props) => useOriaCoreDesktopSurface(props), {
      initialProps: input({ ownedSessionIds: ['s1', 's2'] }),
    });
    await act(async () => hook.result.current.openPreview(url));
    await act(async () => onHostEvent?.(request));
    expect(read).toHaveBeenCalledOnce();
    return hook;
  }

  it('waits for the same native scope to commit and answers the gateway once', async () => {
    read.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true, value: page });
    await startRead();
    expect(respond).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    const scoped = {
      scopeId: 'oria-core-preview:s1:url:https://initial.test/',
      start: 8,
      count: 24,
    };
    expect(read.mock.calls).toEqual([[scoped], [scoped]]);
    expect(respond).toHaveBeenCalledExactlyOnceWith({ ...response, text: JSON.stringify(page) });
  });

  it.each([
    'close',
    'switch tab',
    'switch view',
    'switch session',
    'replace intent',
    'expire',
    'release',
    'unmount',
  ])('stops waiting after %s', async (reason) => {
    const { result, rerender, unmount } = await startRead();
    expect(respond).not.toHaveBeenCalled();
    if (reason === 'close') act(() => result.current.closePreview());
    if (reason === 'switch tab') act(() => result.current.ensurePreviewTab());
    if (reason === 'switch view') act(() => result.current.selectView('files'));
    if (reason === 'switch session') {
      rerender(input({ activeSessionId: 's2', ownedSessionIds: ['s1', 's2'] }));
    }
    if (reason === 'replace intent') {
      vi.mocked(window.electronAPI.oriaCore.resolvePreviewTarget).mockImplementationOnce(
        () => new Promise(() => {})
      );
      act(() => {
        void result.current.openPreview('https://replacing.test/');
      });
    }
    if (reason === 'expire') {
      onHostEvent?.({
        ...request,
        type: 'preview.read.expire',
        payload: { request_id: 'preview-url' },
      });
    }
    if (reason === 'release') rerender(input({ activeSessionId: 's2', ownedSessionIds: ['s2'] }));
    if (reason === 'unmount') unmount();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(read).toHaveBeenCalledOnce();
    if (['expire', 'release', 'unmount'].includes(reason)) expect(respond).not.toHaveBeenCalled();
    else expect(respond).toHaveBeenCalledExactlyOnceWith({ ...response, text: '' });
  });

  it('drops an in-flight page from a closed and reopened tab with the same scope and URL', async () => {
    let complete!: (value: { ok: true; value: typeof page }) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        })
    );
    const { result } = await startRead();
    act(() => result.current.closePreview());
    await act(async () => result.current.openPreview(url));
    complete({ ok: true, value: page });
    await vi.advanceTimersByTimeAsync(0);
    expect(respond).toHaveBeenCalledExactlyOnceWith({ ...response, text: '' });
  });

  it.each(['error', 'rejection', 'wrong page', 'changed page'])(
    'does not retry a native %s',
    async (failure) => {
      if (failure === 'error') read.mockResolvedValueOnce({ ok: false, error: 'denied' });
      if (failure === 'rejection') read.mockRejectedValueOnce(new Error('IPC failed'));
      if (failure === 'wrong page') {
        const other = 'https://other.test/';
        read.mockResolvedValueOnce({
          ok: true,
          value: { ...page, requested_url: other, current_url: other, url: other },
        });
      }
      if (failure === 'changed page') {
        read.mockResolvedValueOnce({ ok: true, value: { ...page, url: 'https://other.test/' } });
      }
      await startRead();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(read).toHaveBeenCalledOnce();
      expect(respond).toHaveBeenCalledExactlyOnceWith({ ...response, text: '' });
    }
  );

  it('stops polling at the original controller deadline', async () => {
    await startRead();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(respond).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(respond).toHaveBeenCalledExactlyOnceWith({ ...response, text: '' });
    const calls = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(calls);
  });
});

describe('Assisted browser consent lifecycle', () => {
  const url = 'https://example.test/compose';
  const props = () =>
    input({ activeProfile: 'partner', assistanceVisible: true, ownedSessionIds: ['s1', 's2'] });
  const request = {
    ownerId: 7,
    receivedAt: 1,
    type: 'preview.act.request',
    session_id: 's1',
    payload: { request_id: 'act-1', action: 'inspect_page' },
  };
  const target = {
    sessionId: 's1',
    requestId: 'act-1',
    scopeId: `oria-core-preview:s1:url:${url}`,
  };
  const native = '{"title": "Approved", "text":"private", "controls":[]}';
  const ref = '12345678-abcd-abcd-abcd-0123456789ab.1';
  const draft = JSON.stringify({ success: true, controls: [{ ref, kind: 'field' }] });
  const assist = vi.fn<NonNullable<typeof window.electronAPI.browserView>['assist']>();
  const cancelAssist = vi.fn(async () => ({ ok: true }));
  beforeEach(() => {
    vi.useFakeTimers();
    assist.mockReset();
    Object.assign(window.electronAPI.browserView!, { assist, cancelAssist });
  });
  afterEach(() => vi.useRealTimers());

  async function start(overrides: Partial<UseOriaCoreDesktopSurfaceInput> = {}, page = url) {
    const hook = renderHook((options) => useOriaCoreDesktopSurface(options), {
      initialProps: { ...props(), ...overrides },
    });
    if (page) await act(async () => hook.result.current.openPreview(page));
    await act(async () => onHostEvent?.(request));
    return hook;
  }

  it('passes the exact foreground scope and already encoded answer through once', async () => {
    assist.mockResolvedValueOnce({ ok: true, value: native });
    await start();
    expect(assist).toHaveBeenCalledExactlyOnceWith({
      ...target,
      expectedUrl: url,
      operation: { action: 'inspect_page' },
    });
    expect(respond).toHaveBeenCalledExactlyOnceWith({
      kind: 'previewAct',
      sessionId: 's1',
      requestId: 'act-1',
      text: native,
    });
    expect(cancelAssist).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    'release',
    'unmount',
    'session',
    'partner',
    'pending ownership',
    'switch back',
    'hide',
    'visibility',
    'replace',
    'close',
    'explicit hide',
  ])('cancels a settled draft on %s even if the view comes back', async (reason) => {
    assist.mockResolvedValueOnce({ ok: true, value: draft });
    const { result, rerender, unmount } = await start();
    expect(respond).toHaveBeenCalledOnce();
    expect(cancelAssist).not.toHaveBeenCalled();
    if (reason === 'release') rerender({ ...props(), ownedSessionIds: ['s2'] });
    if (reason === 'session') rerender({ ...props(), activeSessionId: 's2' });
    if (reason === 'partner') rerender({ ...props(), activeProfile: 'other' });
    if (reason === 'pending ownership') rerender({ ...props(), sessionOwnershipPending: true });
    if (reason === 'hide') rerender({ ...props(), assistanceVisible: false });
    if (reason === 'visibility') {
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      visibility.mockRestore();
      document.dispatchEvent(new Event('visibilitychange'));
    }
    if (reason === 'explicit hide')
      await act(async () => {
        await result.current.hidePreview();
      });
    if (reason === 'replace') await act(async () => result.current.openPreview(url));
    if (reason === 'close') act(() => result.current.closePreview());
    if (reason === 'switch back') {
      const id = result.current.activeTabId!;
      act(() => {
        result.current.selectView('files');
        result.current.activateTab(id);
      });
    }
    if (reason === 'unmount') unmount();
    else rerender(props());
    expect(cancelAssist).toHaveBeenCalledExactlyOnceWith(target);
    expect(respond).toHaveBeenCalledOnce();
  });

  it('keeps the latest draft target across normal completions and consecutive fills', async () => {
    assist.mockResolvedValueOnce({ ok: true, value: draft });
    const { unmount } = await start();
    for (const id of ['act-2', 'act-3']) {
      assist.mockResolvedValueOnce({ ok: true, value: '{"success":true,"action":"fill_draft"}' });
      await act(async () => {
        onHostEvent?.({ ...request, type: 'message.complete', payload: { status: 'complete' } });
        onHostEvent?.({ ...request, type: 'turn.complete', payload: {} });
        onHostEvent?.({
          ...request,
          payload: { request_id: id, action: 'fill_draft', ref, text: id },
        });
      });
    }
    expect(respond).toHaveBeenCalledTimes(3);
    expect(cancelAssist).not.toHaveBeenCalled();
    unmount();
    expect(cancelAssist).toHaveBeenCalledExactlyOnceWith({ ...target, requestId: 'act-3' });
  });

  it.each([
    'inactive',
    'draft',
    'hidden',
    'not owned',
    'pending ownership',
    'no tab',
    'unsupported',
    'no cancel API',
    'denied',
    'IPC error',
  ])('declines %s without opening a browser or reflecting native errors', async (reason) => {
    if (reason === 'no cancel API')
      Object.assign(window.electronAPI.browserView!, { cancelAssist: undefined });
    const overrides =
      reason === 'inactive'
        ? { activeSessionId: 's2' }
        : reason === 'draft'
          ? { activeProfile: undefined }
          : reason === 'hidden'
            ? { assistanceVisible: false }
            : reason === 'not owned'
              ? { ownedSessionIds: ['s2'] }
              : reason === 'pending ownership'
                ? { sessionOwnershipPending: true }
                : {};
    if (reason === 'denied')
      assist.mockResolvedValueOnce({ ok: false, value: native, error: 'private' });
    if (reason === 'IPC error') assist.mockRejectedValueOnce(new Error('private'));
    await start(
      overrides,
      reason === 'no tab' ? '' : reason === 'unsupported' ? 'file:///private' : url
    );
    await vi.advanceTimersByTimeAsync(100_000);
    expect(assist).toHaveBeenCalledTimes(['denied', 'IPC error'].includes(reason) ? 1 : 0);
    expect(read).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledOnce();
    expect(JSON.stringify(respond.mock.calls)).not.toContain('private');
  });

  it.each([
    'expire',
    'release',
    'unmount',
    'timeout',
    'switch session',
    'switch partner',
    'close',
    'switch back',
    'hide',
    'replace',
    'abort',
  ])('cancels the original native request after %s and discards late results', async (reason) => {
    let finish!: () => void;
    assist.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, value: native });
        })
    );
    const { result, rerender, unmount } = await start();
    expect(assist).toHaveBeenCalledOnce();
    if (reason === 'expire')
      onHostEvent?.({ ...request, type: 'preview.act.expire', payload: { request_id: 'act-1' } });
    if (reason === 'release')
      rerender({ ...props(), activeSessionId: 's2', ownedSessionIds: ['s2'] });
    if (reason === 'unmount') unmount();
    if (reason === 'timeout') {
      await vi.advanceTimersByTimeAsync(89_999);
      expect(cancelAssist).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
    }
    if (reason === 'switch session') rerender({ ...props(), activeSessionId: 's2' });
    if (reason === 'switch partner') rerender({ ...props(), activeProfile: 'other' });
    if (reason === 'close') act(() => result.current.closePreview());
    if (reason === 'switch back') {
      const id = result.current.activeTabId!;
      act(() => {
        result.current.selectView('files');
        result.current.activateTab(id);
      });
    }
    if (reason === 'hide') rerender({ ...props(), assistanceVisible: false });
    if (reason === 'replace') await act(async () => result.current.openPreview(url));
    if (reason === 'abort') onHostEvent?.({ ...request, type: 'host.runtime-exit', payload: {} });
    expect(cancelAssist).toHaveBeenCalledExactlyOnceWith(target);
    finish();
    await vi.advanceTimersByTimeAsync(100_000);
    expect(assist).toHaveBeenCalledOnce();
    expect(respond).toHaveBeenCalledTimes(
      ['expire', 'release', 'unmount', 'abort'].includes(reason) ? 0 : 1
    );
    expect(JSON.stringify(respond.mock.calls)).not.toContain('private');
  });
});
