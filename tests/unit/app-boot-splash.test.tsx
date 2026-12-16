import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppBootSplash,
  AppBootSplashFallback,
} from '../../src/modules/oria-shell/components/AppBootSplash';
import { createOriaCoreRuntimeApi } from '../../electron/preload-api/oria-engine';
import { useWorkspaceBootReady } from '../../src/modules/oria-shell/model/workspaceBoot';
import { GATEWAY_STARTUP_MS, STARTUP_RECOVERY_MS } from '../../electron/shared/startup-budgets';

type Status = { state: string; failure?: { code: string } };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
function bridge(state = 'starting') {
  let listener: ((status: Status) => void) | undefined;
  const unsubscribe = vi.fn();
  const api = {
    getStatus: vi.fn(async () => ({ state })),
    onStatusChanged: vi.fn((callback: (status: Status) => void) => {
      listener = callback;
      return unsubscribe;
    }),
    restart: vi.fn(async () => undefined),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCoreRuntime: api },
  });
  return { api, unsubscribe, emit: (status: Status) => act(() => listener?.(status)) };
}
const mount = (language = 'en') =>
  render(
    <AppBootSplash language={language}>
      <div>workspace</div>
    </AppBootSplash>
  );
const flush = () =>
  act(async () => {
    await Promise.resolve();
  });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.documentElement.classList.remove('reduce-motion');
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
});

describe('AppBootSplash readiness barrier', () => {
  function Shell({ ready }: { ready: boolean }) {
    useWorkspaceBootReady(ready);
    return <input aria-label="workspace" />;
  }

  it('warms code before kernel readiness and reveals the same committed workspace only once', async () => {
    const { emit } = bridge();
    const code = deferred<void>();
    const prepare = vi.fn(() => code.promise);
    const view = (ready: boolean) => (
      <AppBootSplash prepareWorkspace={prepare}>
        <Shell ready={ready} />
      </AppBootSplash>
    );
    const { rerender } = render(view(false));
    await flush();
    expect(prepare).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText('workspace')).toBeNull();
    emit({ state: 'ready' });
    const input = screen.getByLabelText('workspace');
    expect(input.closest('[inert]')).toBeTruthy();
    expect(input.closest('[aria-hidden=true]')).toBeTruthy();
    await act(async () => code.resolve());
    expect(document.querySelector('[data-phase=hydrating]')).toBeTruthy();
    rerender(view(true));
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByLabelText('workspace')).toBe(input);
    expect(input.closest('[inert]')).toBeNull();
    rerender(view(false));
    expect(screen.queryByText('Oria')).toBeNull();
    // Let jsdom's own style-recalculation frame timer fire before counting app timers.
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds slow startup reads and never gates later work on a failed import', async () => {
    bridge('ready');
    render(
      <AppBootSplash
        prepareWorkspace={async () => {
          throw new Error('chunk');
        }}
      >
        <Shell ready={false} />
      </AppBootSplash>
    );
    await flush();
    expect(screen.getByLabelText('workspace').closest('[inert]')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(12000));
    expect(screen.getByLabelText('workspace').closest('[inert]')).toBeNull();
    expect(screen.queryByText('Oria')).toBeNull();
  });

  it('offers early entry during slow hydration without remounting the shell', async () => {
    bridge('ready');
    render(
      <AppBootSplash prepareWorkspace={async () => {}}>
        <Shell ready={false} />
      </AppBootSplash>
    );
    await flush();
    const input = screen.getByLabelText('workspace');
    await act(() => vi.advanceTimersByTimeAsync(2999));
    expect(screen.queryByRole('button')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    fireEvent.click(screen.getByRole('button', { name: 'Enter workspace now' }));
    expect(screen.getByLabelText('workspace')).toBe(input);
    expect(input.closest('[inert]')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('allows a responsive gateway its full cold-start window but still offers recovery', async () => {
    bridge();
    mount();
    await act(() => vi.advanceTimersByTimeAsync(GATEWAY_STARTUP_MS + STARTUP_RECOVERY_MS - 1));
    expect(screen.queryByRole('button')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('passes through synchronously without a runtime getStatus API', () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { oriaCoreRuntime: {} },
    });
    mount();
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(screen.queryByText('Oria')).toBeNull();
  });

  it('passes through immediately when the initial status is ready', async () => {
    const { unsubscribe } = bridge('ready');
    mount();
    await flush();
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(screen.queryByText('Oria')).toBeNull();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps startup effects unmounted while pending, then fades for 250ms on ready', async () => {
    const { api, emit, unsubscribe } = bridge();
    const pending = deferred<Status>();
    api.getStatus.mockReturnValueOnce(pending.promise);
    mount('zh');
    expect(screen.getByText('正在准备工作台…')).toBeTruthy();
    expect(screen.queryByText('workspace')).toBeNull();
    pending.resolve({ state: 'starting' });
    await flush();
    emit({ state: 'ready' });
    expect(screen.getByText('准备就绪')).toBeTruthy();
    expect(screen.queryByText('workspace')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(249));
    expect(screen.queryByText('workspace')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('polls every 800ms as a fallback and advances the calm status copy', async () => {
    const { api } = bridge('restarting');
    mount();
    await flush();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText('Connecting local kernel…')).toBeTruthy();
    expect(api.getStatus).toHaveBeenCalledTimes(7);
    api.getStatus.mockResolvedValue({ state: 'ready' });
    await act(() => vi.advanceTimersByTimeAsync(850));
    expect(screen.getByText('workspace')).toBeTruthy();
  });

  it.each(['DOWNGRADE_BLOCKED', 'UNSUPPORTED_SCHEMA', 'RECOVERY_REQUIRED', 'INSUFFICIENT_SPACE'])(
    'opens the workspace repair screen immediately on %s',
    async (code) => {
      const { api, unsubscribe } = bridge();
      api.getStatus.mockResolvedValue({ state: 'invalid', failure: { code } } as Status);
      mount();
      await flush();
      expect(screen.getByText('workspace')).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
      expect(api.restart).not.toHaveBeenCalled();
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it.each(['crashed', 'invalid', 'stopped'])(
    'offers recovery for %s without exposing raw failures',
    async (state) => {
      bridge(state);
      mount();
      await flush();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Enter anyway' }));
      expect(screen.getByText('workspace')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    }
  );

  it('offers recovery exactly at 35s even when the initial IPC read never resolves', async () => {
    const { api } = bridge();
    api.getStatus.mockReturnValue(new Promise(() => {}));
    mount('zh');
    await act(() => vi.advanceTimersByTimeAsync(34_999));
    expect(screen.queryByRole('button')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.getByRole('button', { name: '重试启动' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '仍要进入' }));
    expect(screen.getByText('workspace')).toBeTruthy();
  });

  it('retries startup and resets the readiness deadline', async () => {
    const { api, emit } = bridge('crashed');
    mount();
    await flush();
    api.getStatus.mockResolvedValue({ state: 'starting' });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await flush();
    expect(api.restart).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Enter anyway' })).toBeNull();
    emit({ state: 'ready' });
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByText('workspace')).toBeTruthy();
  });

  it('ignores an old status read overtaken by a live ready event and cleans up on unmount', async () => {
    const { api, emit, unsubscribe } = bridge();
    const old = deferred<Status>();
    api.getStatus.mockReturnValueOnce(old.promise);
    const view = mount();
    emit({ state: 'starting' });
    emit({ state: 'ready' });
    old.resolve({ state: 'crashed' });
    await flush();
    expect(screen.queryByRole('button')).toBeNull();
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['starting', 'restarting'])(
    'accepts a ready snapshot even when a delayed %s event overtakes the query',
    async (state) => {
      const { api, emit } = bridge();
      const pending = deferred<Status>();
      api.getStatus.mockReturnValueOnce(pending.promise);
      mount();
      emit({ state });
      pending.resolve({ state: 'ready' });
      await flush();
      expect(screen.getByRole('status').textContent).toBe('Ready');
      await act(() => vi.advanceTimersByTimeAsync(250));
      expect(screen.getByText('workspace')).toBeTruthy();
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('continues polling when an initial IPC query never resolves', async () => {
    const { api } = bridge('ready');
    api.getStatus.mockReturnValueOnce(new Promise(() => {}));
    mount();
    await act(() => vi.advanceTimersByTimeAsync(2_650));
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still accepts a slow ready reply if no newer snapshot or terminal event superseded it', async () => {
    const { api } = bridge();
    const slow = deferred<Status>();
    api.getStatus.mockReturnValue(new Promise(() => {})).mockReturnValueOnce(slow.promise);
    mount();
    await act(() => vi.advanceTimersByTimeAsync(1_600));
    slow.resolve({ state: 'ready' });
    await flush();
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a newer terminal event authoritative over an older ready snapshot, then polls again', async () => {
    const { api, emit } = bridge('ready');
    const stale = deferred<Status>();
    api.getStatus.mockReturnValueOnce(stale.promise);
    mount();
    emit({ state: 'crashed' });
    stale.resolve({ state: 'ready' });
    await flush();
    expect(screen.queryByText('workspace')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(1_050));
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores a timed out query that resolves ready after a newer snapshot', async () => {
    const { api } = bridge();
    const stale = deferred<Status>();
    api.getStatus.mockReturnValueOnce(stale.promise);
    mount();
    await act(() => vi.advanceTimersByTimeAsync(1_600));
    stale.resolve({ state: 'ready' });
    await flush();
    expect(screen.queryByText('workspace')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Preparing workspace…');
  });

  it('ignores a ready snapshot from the previous retry attempt', async () => {
    const { api, emit } = bridge('starting');
    const stale = deferred<Status>();
    api.getStatus.mockReturnValueOnce(stale.promise);
    mount();
    emit({ state: 'crashed' });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await flush();
    stale.resolve({ state: 'ready' });
    await flush();
    expect(screen.queryByText('workspace')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Preparing workspace…');
  });

  it('clears a pending query deadline on unmount and ignores its late reply', async () => {
    const { api, unsubscribe } = bridge();
    const pending = deferred<Status>();
    api.getStatus.mockReturnValueOnce(pending.promise);
    const view = mount();
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    pending.resolve({ state: 'ready' });
    await flush();
    expect(screen.queryByText('workspace')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses the normal supervisor start endpoint when only the existing Electron bridge is available', async () => {
    const { api } = bridge('stopped');
    const startGateway = vi.fn(async () => ({ ok: true }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCoreRuntime: { getStatus: api.getStatus, onStatus: api.onStatusChanged },
        oriaCoreInitialization: { startGateway },
      },
    });
    mount();
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await flush();
    expect(startGateway).toHaveBeenCalledOnce();
  });

  it('ignores the production maintenance crash echo while retry starts a fresh kernel', async () => {
    let state = 'crashed';
    let emit!: (status: Status) => void;
    const pending = deferred<{ ok: boolean }>();
    const startGateway = vi.fn(() => {
      emit({ state }); // setMaintaining(true) first broadcasts the existing status.
      state = 'starting';
      emit({ state });
      return pending.promise;
    });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCoreRuntime: {
          getStatus: async () => ({ state }),
          onStatus: (listener: typeof emit) => {
            emit = listener;
            return () => {};
          },
        },
        oriaCoreInitialization: { startGateway },
      },
    });
    mount();
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await flush();
    expect(startGateway).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/Startup needs a little help/)).toBeNull();
    act(() => emit({ state: 'ready' }));
    pending.resolve({ ok: true });
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByText('workspace')).toBeTruthy();
  });

  it('offers recovery for a new failed retry and prevents duplicate starts until it settles', async () => {
    const { api, emit } = bridge('crashed');
    const pending = deferred<undefined>();
    api.restart.mockImplementation(() => pending.promise);
    mount();
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await flush();
    emit({ state: 'starting' });
    emit({ state: 'crashed' });
    expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(api.restart).toHaveBeenCalledOnce();
    pending.resolve(undefined);
    await flush();
    expect((screen.getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it('renders a matching localized Suspense fallback', () => {
    render(<AppBootSplashFallback language="en" />);
    expect(screen.getByText('Oria')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Preparing workspace…');
  });

  it('shows calm recovery on IPC failure, and retries by rechecking when no start API exists', async () => {
    const { api } = bridge();
    api.getStatus.mockRejectedValueOnce(new Error('private runtime path'));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        oriaCoreRuntime: {
          getStatus: api.getStatus,
        },
      },
    });
    mount();
    await flush();
    expect(document.body.textContent).not.toContain('private runtime path');
    api.getStatus.mockResolvedValue({ state: 'ready' });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await flush();
    expect(screen.getByText('workspace')).toBeTruthy();
  });

  it('skips the exit animation when reduced motion is enabled', async () => {
    document.documentElement.classList.add('reduce-motion');
    const { emit } = bridge();
    mount();
    await flush();
    emit({ state: 'ready' });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('workspace')).toBeTruthy();
  });
});

it('exposes onStatusChanged on the actual preload bridge with safe subscription cleanup', () => {
  const on = vi.fn();
  const removeListener = vi.fn();
  const api = createOriaCoreRuntimeApi({ on, removeListener, invoke: vi.fn() } as never);
  const listener = vi.fn();
  const unsubscribe = api.onStatusChanged(listener);
  expect(on).toHaveBeenCalledWith('oria-engine:status', expect.any(Function));
  on.mock.calls[0][1]({}, { state: 'ready' });
  expect(listener).toHaveBeenCalledWith({ state: 'ready' });
  unsubscribe();
  expect(removeListener).toHaveBeenCalledWith('oria-engine:status', on.mock.calls[0][1]);
});

it('rechecks a briefly closed gateway status channel without offering a restart', async () => {
  const { api } = bridge('ready');
  api.getStatus.mockRejectedValueOnce(new Error('ERR_IPC_CHANNEL_CLOSED'));
  mount();
  await flush();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
  });
  expect(screen.getByText('workspace')).toBeTruthy();
  expect(api.restart).not.toHaveBeenCalled();
});

it('offers recovery after consecutive status channel failures and keeps listening for ready', async () => {
  const { api, emit } = bridge();
  api.getStatus.mockRejectedValue(new Error('ECONNRESET'));
  mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(850);
  });
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(850);
  });
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  emit({ state: 'ready' });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(screen.getByText('workspace')).toBeTruthy();
  expect(api.restart).not.toHaveBeenCalled();
});
