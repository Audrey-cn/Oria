import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDaemonSyncCatchUp } from '../../src/modules/oria-shell/hooks/useDaemonSyncCatchUp';
import { ChannelOriginBadge } from '../../src/modules/oria-shell/components/ChannelOriginBadge';

const key = 'oria:daemon-sync:cursor:v1';
const page = (overrides = {}) => ({
  events: [],
  latestSeq: 0,
  truncated: false,
  unreadBySession: {},
  ...overrides,
});
const api = { catchUp: vi.fn(), markRead: vi.fn(), status: vi.fn() };

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  api.catchUp.mockResolvedValue(page());
  api.markRead.mockResolvedValue({ ok: true });
  api.status.mockResolvedValue({ latestSeq: 0, mode: 'attach', unreadTotal: 0 });
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { daemonSync: api } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('daemon desktop catch-up', () => {
  it('uses the persisted cursor and advances it on mount', async () => {
    localStorage.setItem(key, '4');
    api.catchUp.mockResolvedValue(page({ latestSeq: 7 }));
    const { result } = renderHook(() => useDaemonSyncCatchUp());
    await waitFor(() => expect(result.current.latestSeq).toBe(7));
    expect(api.catchUp).toHaveBeenCalledWith({ sinceSeq: 4 });
    expect(localStorage.getItem(key)).toBe('7');
    expect(result.current.mode).toBe('attach');
  });
  it('catches up on focus using the last cursor', async () => {
    api.catchUp
      .mockResolvedValueOnce(page({ latestSeq: 3 }))
      .mockResolvedValue(page({ latestSeq: 5 }));
    const { result } = renderHook(() => useDaemonSyncCatchUp());
    await waitFor(() => expect(result.current.latestSeq).toBe(3));
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(result.current.latestSeq).toBe(5));
    expect(api.catchUp).toHaveBeenCalledTimes(2);
    expect(api.catchUp).toHaveBeenLastCalledWith({ sinceSeq: 3 });
  });
  it('resumes from the last event until all pages are read', async () => {
    const event = (seq: number) => ({
      seq,
      ts: 0,
      kind: 'message.appended',
      sessionId: 'a',
      originChannel: 'feishu',
      externalThreadId: null,
      payload: null,
    });
    api.catchUp
      .mockResolvedValueOnce(page({ events: [event(2)], latestSeq: 4 }))
      .mockResolvedValueOnce(page({ events: [event(4)], latestSeq: 4 }));
    renderHook(() => useDaemonSyncCatchUp());
    await waitFor(() => expect(localStorage.getItem(key)).toBe('4'));
    expect(api.catchUp).toHaveBeenNthCalledWith(2, { sinceSeq: 2 });
  });
  it('coalesces wake events while catch-up is in flight', async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    api.catchUp
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        })
      )
      .mockResolvedValue(page({ latestSeq: 2 }));
    const { result } = renderHook(() => useDaemonSyncCatchUp());
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(api.catchUp).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish(page({ latestSeq: 1 }));
    });
    await waitFor(() => expect(result.current.latestSeq).toBe(2));
    expect(api.catchUp).toHaveBeenCalledTimes(2);
  });
  it('requests a full reconciliation when history is truncated', async () => {
    const reconcile = vi.fn();
    api.catchUp.mockResolvedValue(page({ truncated: true }));
    const { result } = renderHook(() => useDaemonSyncCatchUp({ onFullReconcileNeeded: reconcile }));
    await waitFor(() => expect(result.current.truncated).toBe(true));
    expect(reconcile).toHaveBeenCalledTimes(1);
  });
  it('clears unread optimistically when marking a session read', async () => {
    api.catchUp.mockResolvedValue(page({ unreadBySession: { a: 2, b: 1 } }));
    api.markRead.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useDaemonSyncCatchUp());
    await waitFor(() => expect(result.current.unreadBySession.a).toBe(2));
    act(() => {
      void result.current.markSessionRead('a');
    });
    expect(result.current.unreadBySession).toEqual({ a: 0, b: 1 });
    expect(api.markRead).toHaveBeenCalledWith({ sessionId: 'a' });
  });
});

describe('channel badge', () => {
  it('renders localized channel names and unread counts, but hides desktop', () => {
    const view = render(<ChannelOriginBadge channel="feishu" language="zh" unreadCount={3} />);
    expect(screen.getByText('飞书')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    view.rerender(<ChannelOriginBadge channel="feishu" language="en" />);
    expect(screen.getByText('Feishu')).toBeTruthy();
    expect(screen.queryByText('3')).toBeNull();
    view.rerender(<ChannelOriginBadge channel="desktop" language="en" unreadCount={2} />);
    expect(view.container.firstChild).toBeNull();
  });
});
