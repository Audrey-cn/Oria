import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GatewayStatusDot,
  requestGatewayRestartManagement,
} from '../../src/widgets/codex-shell/ui/GatewayStatusDot';
import { buildChatSearchCommands } from '../../src/widgets/codex-shell/ui/chat-search-commands';
import { ChatSearchPalette } from '../../src/widgets/codex-shell/ui/ChatSearchPalette';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function runtimeApi(overrides: Record<string, unknown> = {}) {
  return {
    getStatus: vi.fn(async () => ({ state: 'ready', version: '0.20.0', commit: 'fixture' })),
    onStatus: vi.fn(() => vi.fn()),
    restartOriaCoreGateway: vi.fn(async () => ({
      ok: true,
      name: 'gateway-restart',
      pid: 42,
      actionId: 'action-1',
      alreadyRunning: false,
    })),
    getHubActionStatus: vi.fn(async () => ({
      name: 'gateway-restart',
      running: false,
      exitCode: 0,
      pid: 42,
      lines: ['Gateway restarted'],
    })),
    ...overrides,
  };
}

function installApi(
  oriaCore: unknown,
  logger: unknown = { openLogFile: vi.fn(async () => undefined) }
) {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore, logger },
  });
}

function trigger() {
  return document.querySelector<HTMLButtonElement>('[data-gateway-status-trigger]')!;
}

async function openManagement() {
  await act(async () => fireEvent.click(trigger()));
  return screen.getByRole('dialog', { name: 'Oria Core gateway' });
}

async function confirmRestart() {
  fireEvent.click(screen.getByRole('button', { name: 'Restart gateway' }));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm restart' })));
}

describe('GatewayStatusDot', () => {
  const originalApi = Object.getOwnPropertyDescriptor(window, 'electronAPI');
  const originalScrollIntoView = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'scrollIntoView'
  );

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    });
    installApi(runtimeApi());
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalApi) Object.defineProperty(window, 'electronAPI', originalApi);
    else Reflect.deleteProperty(window, 'electronAPI');
    if (originalScrollIntoView) {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('remains unavailable and keeps management safe when the API is absent', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
    render(<GatewayStatusDot language="en" />);

    expect(trigger().getAttribute('data-gateway-state')).toBe('unknown');
    const panel = await openManagement();
    expect(within(panel).getByText('Status unavailable')).toBeTruthy();
    expect(
      (within(panel).getByRole('button', { name: 'Restart gateway' }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.click(within(panel).getByRole('button', { name: 'View logs' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toBe('Unable to open logs.');
  });

  it.each([
    ['rejected read', () => Promise.reject(new Error('offline'))],
    [
      'synchronous read failure',
      () => {
        throw new Error('offline');
      },
    ],
  ])('shows unavailable status after a %s', async (_name, getStatus) => {
    installApi(runtimeApi({ getStatus }));
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    expect(screen.getByText('Status unavailable')).toBeTruthy();
    expect(trigger().querySelector('span')?.className).not.toContain('bg-success');
  });

  it('renders the quiet healthy dot, exact Chinese tooltip, version, and a portal above the dock', async () => {
    const { container } = render(<GatewayStatusDot language="zh" />);
    await waitFor(() => expect(trigger().getAttribute('data-gateway-state')).toBe('ready'));
    expect(trigger().title).toBe('Oria Core 网关运行中 · 点击管理');
    expect(trigger().className).toContain('h-8 w-8');
    expect(trigger().querySelector('span')?.className).toContain('h-1.5 w-1.5');
    expect(trigger().querySelector('span')?.className).toContain('bg-success');
    vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue({
      x: 18,
      y: 700,
      left: 18,
      right: 42,
      top: 700,
      bottom: 724,
      width: 24,
      height: 24,
      toJSON: () => ({}),
    });
    fireEvent.click(trigger());
    const panel = screen.getByRole('dialog', { name: 'Oria Core 网关' });
    expect(container.contains(panel)).toBe(false);
    expect(Number.parseFloat(panel.style.top)).toBeLessThan(700);
    expect(screen.getByText('版本 · 0.20.0')).toBeTruthy();
    expect(document.querySelector('style')?.textContent).toContain(
      'prefers-reduced-motion: reduce'
    );
    expect(document.querySelector('style')?.textContent).toContain(
      '.reduce-motion .oria-core-gateway-dot-ready'
    );
  });

  it.each([
    {
      name: 'below a topbar anchor with a right-edge clamp',
      left: 1000,
      top: 16,
      height: 180,
      expectedLeft: 756,
      expectedTop: 48,
    },
    {
      name: 'below a topbar anchor with viewport and left-edge clamps',
      left: -5,
      top: 300,
      height: 500,
      expectedLeft: 12,
      expectedTop: 256,
    },
    {
      name: 'above a bottom anchor',
      left: 18,
      top: 700,
      height: 180,
      expectedLeft: 18,
      expectedTop: 510,
    },
    {
      name: 'above a bottom anchor with a top-edge clamp',
      left: 18,
      top: 400,
      height: 500,
      expectedLeft: 18,
      expectedTop: 12,
    },
  ])('positions the popover $name', async ({ left, top, height, expectedLeft, expectedTop }) => {
    vi.stubGlobal('innerWidth', 1024);
    vi.stubGlobal('innerHeight', 768);
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.hasAttribute('data-gateway-status-trigger')) {
        return new DOMRect(left, top, 24, 24);
      }
      if (this.hasAttribute('data-gateway-status-popover')) {
        return new DOMRect(0, 0, 256, height);
      }
      return originalRect.call(this);
    });
    render(<GatewayStatusDot language="en" />);
    const panel = await openManagement();
    expect(panel.style.left).toBe(`${expectedLeft}px`);
    expect(panel.style.top).toBe(`${expectedTop}px`);
  });

  it('repositions an open popover on viewport resize, scrolling, and observed size changes', async () => {
    vi.stubGlobal('innerWidth', 1024);
    vi.stubGlobal('innerHeight', 768);
    let anchor = new DOMRect(18, 16, 24, 24);
    let panelHeight = 180;
    let notifyResize!: ResizeObserverCallback;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          notifyResize = callback;
        }
        observe = observe;
        disconnect = disconnect;
      }
    );
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      if (this.hasAttribute('data-gateway-status-trigger')) return anchor;
      if (this.hasAttribute('data-gateway-status-popover'))
        return new DOMRect(0, 0, 256, panelHeight);
      return originalRect.call(this);
    });
    render(<GatewayStatusDot language="en" />);
    const panel = await openManagement();
    expect(panel.style.top).toBe('48px');
    expect(observe).toHaveBeenCalledWith(panel);
    expect(observe).toHaveBeenCalledWith(trigger());

    anchor = new DOMRect(18, 700, 24, 24);
    fireEvent.resize(window);
    expect(panel.style.top).toBe('510px');
    anchor = new DOMRect(18, 60, 24, 24);
    fireEvent.scroll(document);
    expect(panel.style.top).toBe('92px');
    panelHeight = 700;
    act(() => notifyResize([], {} as ResizeObserver));
    expect(panel.style.top).toBe('56px');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it.each([
    ['stopped', 'Stopped', 'bg-warning'],
    ['starting', 'Starting', 'bg-warning'],
    ['stopping', 'Stopping', 'bg-warning'],
    ['restarting', 'Restarting', 'bg-warning'],
    ['crashed', 'Crashed', 'bg-danger'],
    ['invalid', 'Invalid', 'bg-danger'],
    ['unexpected', 'Status unavailable', 'bg-warning'],
  ])('renders %s distinctly from healthy', async (state, label, color) => {
    installApi(runtimeApi({ getStatus: vi.fn(async () => ({ state, version: '0.21.1' })) }));
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText('Version · 0.21.1')).toBeTruthy();
    expect(trigger().querySelector('span')?.className).toContain(color);
    expect(trigger().title).not.toContain('is running');
  });

  it('subscribes before the initial read, preserves newer events, and unsubscribes on unmount', async () => {
    const initial = deferred<{ state: string; version: string }>();
    const unsubscribe = vi.fn();
    let listener!: (status: { state: string; version: string }) => void;
    const api = runtimeApi({
      getStatus: vi.fn(() => initial.promise),
      onStatus: vi.fn((callback: typeof listener) => {
        listener = callback;
        return unsubscribe;
      }),
    });
    installApi(api);
    const view = render(<GatewayStatusDot language="en" />);
    act(() => listener({ state: 'crashed', version: '0.22.0' }));
    await act(async () => initial.resolve({ state: 'ready', version: 'old' }));
    await openManagement();
    expect(screen.getByText('Crashed')).toBeTruthy();
    expect(screen.getByText('Version · 0.22.0')).toBeTruthy();
    expect(api.onStatus.mock.invocationCallOrder[0]).toBeLessThan(
      api.getStatus.mock.invocationCallOrder[0]!
    );
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
    act(() => listener({ state: 'ready', version: 'late' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not turn a newer event into unavailable when an old read rejects', async () => {
    const initial = deferred<{ state: string; version: string }>();
    let listener!: (status: { state: string; version: string }) => void;
    installApi(
      runtimeApi({
        getStatus: vi.fn(() => initial.promise),
        onStatus: vi.fn((callback: typeof listener) => {
          listener = callback;
          return () => undefined;
        }),
      })
    );
    render(<GatewayStatusDot language="en" />);
    act(() => listener({ state: 'ready', version: 'new' }));
    await act(async () => initial.reject(new Error('stale failure')));
    expect(trigger().getAttribute('data-gateway-state')).toBe('ready');
  });

  it('polls every fifteen seconds with only one pending read and cleans the timer', async () => {
    vi.useFakeTimers();
    const pending = deferred<{ state: string; version: string }>();
    const getStatus = vi.fn(() => pending.promise);
    installApi(runtimeApi({ getStatus, onStatus: undefined }));
    const view = render(<GatewayStatusDot language="en" />);
    await act(async () => vi.advanceTimersByTime(45_000));
    expect(getStatus).toHaveBeenCalledOnce();
    await act(async () => pending.resolve({ state: 'stopped', version: '1' }));
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(getStatus).toHaveBeenCalledTimes(2);
    view.unmount();
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(getStatus).toHaveBeenCalledTimes(2);
  });

  it('can poll when the event subscription throws', async () => {
    installApi(
      runtimeApi({
        onStatus: () => {
          throw new Error('not supported');
        },
      })
    );
    render(<GatewayStatusDot language="en" />);
    await waitFor(() => expect(trigger().getAttribute('data-gateway-state')).toBe('ready'));
  });

  it('uses inline confirmation and cancellation without dispatching a restart', async () => {
    const api = runtimeApi();
    installApi(api);
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    fireEvent.click(screen.getByRole('button', { name: 'Restart gateway' }));
    const confirm = screen.getByRole('button', { name: 'Confirm restart' });
    expect(document.activeElement).toBe(confirm);
    expect(screen.getByText(/Active operations may be interrupted/)).toBeTruthy();
    expect(api.restartOriaCoreGateway).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Confirm restart' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Restart gateway' }));
    expect(api.restartOriaCoreGateway).not.toHaveBeenCalled();
  });

  it('falls back to the shipped restart method and remains busy until the backend action completes', async () => {
    vi.useFakeTimers();
    let emitStatus!: (status: { state: string; version: string }) => void;
    const getHubActionStatus = vi
      .fn()
      .mockResolvedValueOnce({ running: true, exitCode: null })
      .mockResolvedValueOnce({ running: false, exitCode: 0 });
    const api = runtimeApi({
      getHubActionStatus,
      getStatus: vi.fn(async () => ({ state: 'stopped', version: '0.20.0' })),
      onStatus: vi.fn((listener: typeof emitStatus) => {
        emitStatus = listener;
        return vi.fn();
      }),
    });
    installApi(api);
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    await confirmRestart();
    expect(api.restartOriaCoreGateway).toHaveBeenCalledOnce();
    expect(getHubActionStatus).toHaveBeenLastCalledWith({
      profile: null,
      name: 'gateway-restart',
      lines: 20,
    });
    expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('true');
    expect(
      (screen.getByRole('button', { name: 'Restarting…' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(screen.queryByText('Restart request completed. See gateway status above.')).toBeNull();
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('false');
    expect(screen.getByText('Restart request completed. See gateway status above.')).toBeTruthy();
    expect(screen.queryByText('Gateway restarted.')).toBeNull();
    // A finished restart child only proves handoff, so readiness still follows runtime status.
    expect(trigger().getAttribute('data-gateway-state')).toBe('stopped');
    act(() => emitStatus({ state: 'ready', version: '0.20.0' }));
    expect(trigger().getAttribute('data-gateway-state')).toBe('ready');
  });

  it('prefers the optional requested API alias and polls its returned action name', async () => {
    const restartGateway = vi.fn(async () => ({ ok: true, name: 'alias-restart' }));
    const api = runtimeApi({ restartGateway });
    api.getHubActionStatus.mockResolvedValue({
      name: 'alias-restart',
      running: false,
      exitCode: 0,
      pid: 42,
      lines: [],
    });
    installApi(api);
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    await confirmRestart();
    expect(restartGateway).toHaveBeenCalledOnce();
    expect(api.restartOriaCoreGateway).not.toHaveBeenCalled();
    expect(api.getHubActionStatus).toHaveBeenCalledWith({
      profile: null,
      name: 'alias-restart',
      lines: 20,
    });
    expect(screen.getByText('Restart request completed. See gateway status above.')).toBeTruthy();
  });

  it.each([
    [
      'rejection',
      {
        restartOriaCoreGateway: vi.fn(async () => {
          throw new Error('restart denied');
        }),
      },
      'Gateway restart failed.',
    ],
    [
      'failed dispatch',
      { restartOriaCoreGateway: vi.fn(async () => ({ ok: false, error: 'launch failed' })) },
      'Gateway restart failed.',
    ],
    [
      'nonzero completion',
      { getHubActionStatus: vi.fn(async () => ({ running: false, exitCode: 7 })) },
      'Gateway restart failed. (exit code: 7)',
    ],
  ])('releases the busy state and reports a %s', async (_name, overrides, message) => {
    installApi(runtimeApi(overrides));
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    await confirmRestart();
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('false');
    expect(screen.queryByText('Restart request completed. See gateway status above.')).toBeNull();
  });

  it.each([
    ['unknown completion', async () => ({ running: false, exitCode: null })],
    [
      'poll rejection',
      async () => {
        throw new Error('internal /private/path');
      },
    ],
    ['unrelated process', async () => ({ running: false, exitCode: 0, pid: 89 })],
  ])('does not claim success or failure for %s', async (_name, getHubActionStatus) => {
    const api = runtimeApi({ getHubActionStatus });
    installApi(api);
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    await confirmRestart();
    expect(screen.getByText('Restart requested. Completion status is unavailable.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(api.restartOriaCoreGateway).toHaveBeenCalledOnce();
  });

  it('rechecks a transient action read without resending the restart', async () => {
    vi.useFakeTimers();
    const api = runtimeApi();
    api.getHubActionStatus.mockRejectedValueOnce(new Error('ECONNRESET /private/path'));
    installApi(api);
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    await confirmRestart();
    expect(screen.queryByRole('alert')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1200));
    expect(screen.getByText('Restart request completed. See gateway status above.')).toBeTruthy();
    expect(api.restartOriaCoreGateway).toHaveBeenCalledOnce();
    expect(api.getHubActionStatus).toHaveBeenCalledTimes(2);
  });

  it('bounds a silent restart receipt without resending it or accepting late completion', async () => {
    vi.useFakeTimers();
    const action = deferred<{ ok: boolean; name: string }>();
    const api = runtimeApi({ restartOriaCoreGateway: vi.fn(() => action.promise) });
    installApi(api);
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    await confirmRestart();
    await act(() => vi.advanceTimersByTimeAsync(90000));
    expect(screen.getByRole('dialog').getAttribute('aria-busy')).toBe('false');
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => action.resolve({ ok: true, name: 'gateway-restart' }));
    expect(api.getHubActionStatus).not.toHaveBeenCalled();
    expect(api.restartOriaCoreGateway).toHaveBeenCalledOnce();
  });

  it('recovers a hung status poll and fences its stale reply', async () => {
    vi.useFakeTimers();
    const old = deferred<{ state: string; version: string }>();
    const getStatus = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({ state: 'ready' });
    installApi(runtimeApi({ getStatus, onStatus: undefined }));
    render(<GatewayStatusDot language="en" />);
    await act(() => vi.advanceTimersByTimeAsync(16000));
    expect(trigger().getAttribute('data-gateway-state')).toBe('ready');
    await act(async () => old.resolve({ state: 'stopped', version: '1' }));
    expect(trigger().getAttribute('data-gateway-state')).toBe('ready');
  });

  it('keeps the last live status through one missed poll and quickly rechecks', async () => {
    vi.useFakeTimers();
    const api = runtimeApi();
    installApi(api);
    render(<GatewayStatusDot language="en" />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    api.getStatus.mockRejectedValueOnce(new Error('ERR_IPC_CHANNEL_CLOSED'));
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(trigger().getAttribute('data-gateway-state')).toBe('ready');
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(api.getStatus).toHaveBeenCalledTimes(3);
  });

  it('reports dispatch without claiming completion when action polling is unavailable', async () => {
    installApi(runtimeApi({ getHubActionStatus: undefined }));
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    await confirmRestart();
    expect(screen.getByText('Restart requested. Completion status is unavailable.')).toBeTruthy();
    expect(screen.queryByText('Restart request completed. See gateway status above.')).toBeNull();
  });

  it('ignores late restart completion and cancels action polling after unmount', async () => {
    vi.useFakeTimers();
    const pending = deferred<{ running: boolean; exitCode: number | null }>();
    const getHubActionStatus = vi.fn(() => pending.promise);
    installApi(runtimeApi({ getHubActionStatus }));
    const view = render(<GatewayStatusDot language="en" />);
    await openManagement();
    await confirmRestart();
    view.unmount();
    await act(async () => pending.resolve({ running: true, exitCode: null }));
    await act(async () => vi.advanceTimersByTime(30_000));
    expect(getHubActionStatus).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the log file and handles rejected log requests inline', async () => {
    const openLogFile = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('logs denied'));
    installApi(runtimeApi(), { openLogFile });
    render(<GatewayStatusDot language="en" />);
    await openManagement();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'View logs' })));
    expect(openLogFile).toHaveBeenCalledOnce();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'View logs' })));
    expect(screen.getByRole('alert').textContent).toBe('Unable to open logs.');
  });

  it('dismisses with Escape and outside clicks and restores trigger focus on Escape', async () => {
    render(<GatewayStatusDot language="en" />);
    const panel = await openManagement();
    expect(document.activeElement).toBe(
      within(panel).getByRole('button', { name: 'Restart gateway' })
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger());
    await openManagement();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens and focuses confirmation from the quick command without bypassing confirmation', async () => {
    const api = runtimeApi();
    installApi(api);
    render(<GatewayStatusDot language="en" />);
    const commands = buildChatSearchCommands(
      {
        sessions: [],
        projects: [],
        language: 'en',
        onCreateChat: vi.fn(),
        onSelectSession: vi.fn(),
        onStopCurrentTask: vi.fn(),
      },
      ''
    );
    await act(async () =>
      commands.find((command) => command.id === 'quick:restart-oria-core-gateway')!.handler()
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm restart' }));
    expect(api.restartOriaCoreGateway).not.toHaveBeenCalled();
  });

  it('keeps confirmation focused after the real command palette closes and releases its focus trap', async () => {
    const api = runtimeApi();
    installApi(api);
    function Harness() {
      const [paletteOpen, setPaletteOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setPaletteOpen(true)}>
            Open commands
          </button>
          <GatewayStatusDot language="en" />
          <ChatSearchPalette
            isOpen={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            sessions={[]}
            projects={[]}
            language="en"
            onSelectSession={vi.fn()}
            onCreateChat={vi.fn()}
            onStopCurrentTask={vi.fn()}
          />
        </>
      );
    }
    render(<Harness />);
    screen.getByRole('button', { name: 'Open commands' }).focus();
    fireEvent.click(screen.getByRole('button', { name: 'Open commands' }));
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    await act(async () => fireEvent.click(screen.getByText('Restart Oria Core gateway')));
    expect(screen.queryByRole('dialog', { name: 'Command menu' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Oria Core gateway' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm restart' }));
    expect(api.restartOriaCoreGateway).not.toHaveBeenCalled();
  });

  it('selects one visible owner when both sidebar variants are mounted', async () => {
    render(
      <>
        <div style={{ display: 'none' }}>
          <GatewayStatusDot language="zh" />
        </div>
        <GatewayStatusDot language="en" />
        <GatewayStatusDot language="en" />
      </>
    );
    await act(async () => requestGatewayRestartManagement());
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Oria Core gateway' })).toBeTruthy();
    expect(
      screen
        .getAllByRole('button', { name: /Oria Core gateway/ })
        .map((button) => button.getAttribute('aria-expanded'))
    ).toEqual(['true', 'false']);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm restart' }));
  });
});
