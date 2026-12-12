import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPreviewShortcutListener } from '../../electron/modules/preview-chrome';
import type { CompanionScreenStatus } from '../../electron/shared/companion-screen';
import { BotGlassModal } from '../../src/modules/bot-shell/components/BotGlassModal';
import { useCompanionScreen } from '../../src/modules/bot-shell/hooks/useCompanionScreen';
import { usePreviewCloseChrome } from '../../src/modules/oria-shell/hooks/usePreviewCloseChrome';
import {
  BotDesktopViewport,
  CompanionDesktopPreview,
  useComputerWindowOpen,
} from '../../src/modules/bot-shell/components/BotDesktopViewport';
import { BotComputerWindow } from '../../src/modules/bot-shell/components/BotComputerWindow';

const sessions: TestRfb[] = [];

class TestRfb extends EventTarget {
  readonly activeAtOpen = sessions.filter((client) => !client.disconnect.mock.calls.length).length;
  readonly canvas = document.createElement('canvas');
  readonly sendCtrlAltDel = vi.fn();
  readonly sendCredentials = vi.fn();
  readonly focus = () => this.canvas.focus();
  readonly disconnect = vi.fn(() => this.canvas.remove());
  viewOnly = false;
  resizeSession = true;
  scaleViewport = false;
  focusOnClick = true;

  constructor(
    host: HTMLElement,
    readonly url: string,
    readonly options: { credentials: { password?: string; username?: string } }
  ) {
    super();
    this.canvas.tabIndex = -1;
    host.appendChild(this.canvas);
    sessions.push(this);
  }
}
vi.mock('@novnc/novnc', () => ({ default: TestRfb }));

const running = {
  state: 'connected',
  host: 'lab-win',
  remoteOs: 'windows',
  wsUrl: 'ws://127.0.0.1:16080/0123456789abcdef0123456789abcdef',
  vncPassword: 'sample-private-pass',
} as const;

const defaults = {
  language: 'en',
  session: running,
  onCredentialsRequired: vi.fn(),
  onScreenError: vi.fn(),
} as const;
const viewport = <BotDesktopViewport {...defaults} />;
const endpoint = { host: 'lab-win' };

afterEach(() => {
  cleanup();
  expect(sessions.map((client) => client.activeAtOpen)).toEqual(sessions.map(() => 0));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
  sessions.length = 0;
});

describe('BotDesktopViewport connections', () => {
  it('reveals an opaque black desktop and stops sampling after its first complete frame', async () => {
    vi.useFakeTimers();
    let opaque = false;
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      clearRect() {},
      getImageData: () => ({
        data: Uint8ClampedArray.from({ length: 8 * 8 * 4 }, (_, i) =>
          opaque && i % 4 === 3 ? 255 : 0
        ),
      }),
    } as unknown as CanvasRenderingContext2D);
    const { container } = render(
      <BotDesktopViewport {...defaults} poster="data:image/jpeg;base64,bGFzdA==" />
    );
    await vi.waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].dispatchEvent(new Event('connect')));
    expect(container.querySelector('.bot-desktop-mini-poster')).toBeTruthy();
    opaque = true;
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(container.querySelector('.bot-desktop-mini-poster')).toBeNull();
    expect(container.querySelector('canvas')).toBe(sessions[0].canvas);
    const samples = drawImage.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(drawImage).toHaveBeenCalledTimes(samples);
  });
  it('disconnects each preceding client, routes keys to the active desktop and returns focus on Escape', async () => {
    const drawerKeyDown = vi.fn();
    const { unmount } = render(<div onKeyDown={drawerKeyDown}>{viewport}</div>);
    await waitFor(() => expect(sessions).toHaveLength(1));
    const [preview] = sessions;
    expect(preview).toMatchObject({
      viewOnly: true,
      focusOnClick: false,
      scaleViewport: true,
      resizeSession: false,
      url: running.wsUrl,
      options: { credentials: { password: running.vncPassword } },
    });
    expect(screen.getByRole('status').textContent).toBe('Connecting to desktop…');
    act(() => {
      preview.dispatchEvent(new Event('connect'));
    });
    expect(screen.getByRole('status').textContent).toBe('Desktop connected');

    const opener = screen.getByRole('button', { name: 'Take Control' });
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Human Takeover · Companion Screen' });
    const controls = within(dialog);
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(controls.getByRole('button', { name: 'Return to Bot' }));
    await waitFor(() => expect(sessions).toHaveLength(2));
    const interactive = sessions[1];
    expect(preview.disconnect).toHaveBeenCalledTimes(1);
    expect(interactive).toMatchObject({
      viewOnly: false,
      focusOnClick: true,
      scaleViewport: true,
      resizeSession: false,
    });
    const cad = controls.getByRole<HTMLButtonElement>('button', { name: 'Ctrl+Alt+Del' });
    expect(cad.disabled).toBe(true);
    act(() => {
      interactive.dispatchEvent(new Event('connect'));
    });
    fireEvent.click(cad);
    expect(interactive.sendCtrlAltDel).toHaveBeenCalledTimes(1);
    expect(preview.sendCtrlAltDel).not.toHaveBeenCalled();
    fireEvent.click(controls.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(sessions).toHaveLength(3));
    expect(interactive.disconnect).toHaveBeenCalledTimes(1);
    act(() => {
      interactive.dispatchEvent(new Event('connect'));
    });
    expect(cad.disabled).toBe(true);
    expect(controls.getByRole('status').textContent).toBe('Connecting to desktop…');
    act(() => sessions[2].dispatchEvent(new Event('connect')));
    expect(controls.getByRole('status').textContent).toBe('Desktop connected');

    sessions[2].canvas.focus();
    sessions[2].canvas.addEventListener('keydown', (event) => event.stopPropagation());
    fireEvent.keyDown(sessions[2].canvas, { key: 'Escape' });
    expect(drawerKeyDown).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
    await waitFor(() => expect(sessions).toHaveLength(4));
    expect(sessions[2].disconnect).toHaveBeenCalledTimes(1);
    expect(sessions[3].viewOnly).toBe(true);
    expect(document.body.innerHTML).not.toContain(running.vncPassword);
    unmount();
    expect(sessions[3].disconnect).toHaveBeenCalledTimes(1);
  });

  it.each(['button', 'backdrop', 'native cancel', 'IPC'])(
    'returns to the same bezel through %s and keeps the preview and window open',
    async (exit) => {
      let closeRequested!: () => void;
      const closePreview = vi.fn();
      const unsubscribe = vi.fn();
      const closeWindow = vi.spyOn(window, 'close').mockImplementation(() => {});
      vi.stubGlobal('electronAPI', {
        onClosePreviewRequested: (callback: () => void) => {
          closeRequested = callback;
          return unsubscribe;
        },
      });
      function Shell() {
        usePreviewCloseChrome({ previewOpen: true, onClosePreview: closePreview });
        return viewport;
      }
      const { unmount } = render(<Shell />);
      await waitFor(() => expect(sessions).toHaveLength(1));
      const opener = screen.getByRole('button', { name: 'Take Control' });
      fireEvent.click(opener);
      await waitFor(() => expect(sessions).toHaveLength(2));
      const dialog = screen.getByRole('dialog');
      fireEvent.click(sessions[1].canvas);
      expect(dialog.isConnected).toBe(true);
      if (exit === 'button')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Return to Bot' }));
      if (exit === 'backdrop') fireEvent.click(dialog);
      if (exit === 'native cancel') fireEvent(dialog, new Event('cancel', { cancelable: true }));
      if (exit === 'IPC') act(closeRequested);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(opener);
      await waitFor(() => expect(sessions).toHaveLength(3));
      expect(sessions[2].viewOnly).toBe(true);
      expect(closePreview).not.toHaveBeenCalled();
      expect(closeWindow).not.toHaveBeenCalled();
      act(closeRequested);
      expect(closePreview).toHaveBeenCalledOnce();
      unmount();
      expect(unsubscribe).toHaveBeenCalledOnce();
    }
  );

  it.each([
    ['⌘W', true],
    ['Ctrl+W', false],
  ] as const)(
    'consumes the entire %s chord with no Workbench preview open',
    async (_chord, isMac) => {
      let requestClose!: () => void;
      const closeWindow = vi.spyOn(window, 'close').mockImplementation(() => {});
      vi.stubGlobal('electronAPI', {
        onClosePreviewRequested: (callback: () => void) => {
          requestClose = callback;
          return () => {};
        },
      });
      function BotWindow() {
        usePreviewCloseChrome({ previewOpen: false, onClosePreview: vi.fn() });
        return viewport;
      }
      render(<BotWindow />);
      const opener = screen.getByRole('button', { name: 'Take Control' });
      fireEvent.click(opener);
      await waitFor(() => expect(screen.getByRole('dialog').hasAttribute('open')).toBe(true));
      const dispatch = createPreviewShortcutListener({ isMac, sendCloseRequested: requestClose });
      const key = { key: 'w', meta: isMac, control: !isMac };
      const event = { preventDefault: vi.fn() };
      act(() => dispatch(event, { ...key, type: 'keyDown' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      act(() => dispatch(event, { ...key, type: 'keyDown', isAutoRepeat: true }));
      act(() => dispatch(event, { ...key, type: 'keyUp' }));
      expect(document.activeElement).toBe(opener);
      expect(closeWindow).not.toHaveBeenCalled();
    }
  );

  it('retains credentials through preview, interactive reconnect and return, and ignores stale prompts', async () => {
    const request =
      vi.fn<
        NonNullable<React.ComponentProps<typeof BotDesktopViewport>['onCredentialsRequired']>
      >();
    const { rerender } = render(
      <BotDesktopViewport
        {...defaults}
        session={{ ...running, vncPassword: null }}
        onCredentialsRequired={request}
      />
    );
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(sessions[0].options.credentials).toEqual({});
    const types = ['username', 'password'];
    act(() =>
      sessions[0].dispatchEvent(new CustomEvent('credentialsrequired', { detail: { types } }))
    );
    expect(request).toHaveBeenCalledWith(types, expect.any(Function));
    expect(document.querySelector('input')).toBeNull();
    const credentials = { username: 'operator', password: 'temporary' };
    const submit = request.mock.calls[0][1];
    act(() => submit(credentials));
    expect(sessions[0].sendCredentials).toHaveBeenCalledWith(credentials);
    fireEvent.click(screen.getByRole('button', { name: 'Take Control' }));
    await waitFor(() => expect(sessions).toHaveLength(2));
    const host = sessions[1].canvas.parentElement;
    expect(host?.closest('dialog')).toBeTruthy();
    expect(sessions[1].options.credentials).toEqual(credentials);
    const freshRequest = vi.fn();
    rerender(
      <BotDesktopViewport
        {...defaults}
        session={{ ...running }}
        onCredentialsRequired={freshRequest}
        onScreenError={() => {}}
      />
    );
    expect(sessions).toHaveLength(2);
    expect(sessions[1].canvas.parentElement).toBe(host);
    act(() =>
      sessions[1].dispatchEvent(new CustomEvent('credentialsrequired', { detail: { types } }))
    );
    expect(freshRequest).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(sessions).toHaveLength(3));
    expect(sessions[2].options.credentials).toEqual(credentials);
    act(() => freshRequest.mock.calls[0][1]({ password: 'stale' }));
    expect(sessions[1].sendCredentials).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Return to Bot' }));
    await waitFor(() => expect(sessions).toHaveLength(4));
    expect(sessions[3].options.credentials).toEqual(credentials);
    expect(document.body.innerHTML).not.toContain(credentials.password);
    rerender(
      <BotDesktopViewport
        {...defaults}
        session={{ ...running, wsUrl: running.wsUrl.replace('16080', '16081'), vncPassword: null }}
      />
    );
    await waitFor(() => expect(sessions).toHaveLength(5));
    expect(sessions[4].options.credentials).toEqual({});
  });

  it('reports a localized handshake timeout only while waiting on the server', async () => {
    vi.useFakeTimers();
    render(<BotDesktopViewport {...defaults} language="zh" />);
    await vi.waitFor(() => expect(sessions).toHaveLength(1));
    act(() =>
      sessions[0].dispatchEvent(
        new CustomEvent('credentialsrequired', { detail: { types: ['password'] } })
      )
    );
    act(() => vi.advanceTimersByTime(30_000));
    expect(defaults.onScreenError).not.toHaveBeenCalled();
    act(() => defaults.onCredentialsRequired.mock.calls[0][1]({ password: 'example' }));
    act(() => vi.advanceTimersByTime(20_000));
    expect(defaults.onScreenError).toHaveBeenCalledWith('VNC 握手超时。');
    expect(screen.getByRole('status').textContent).toBe('VNC 握手超时。');
  });

  it.each([
    ['securityfailure', 'VNC authentication failed.'],
    ['disconnect', 'VNC disconnected unexpectedly.'],
    ['serververification', 'VNC server verification is required.'],
    ['unknown credential', 'Unsupported VNC credentials.'],
  ])(
    'releases a rejected client on %s and asks the device owner to retry with fresh credentials',
    async (reason, message) => {
      render(viewport);
      await waitFor(() => expect(sessions).toHaveLength(1));
      act(() =>
        sessions[0].dispatchEvent(
          reason === 'unknown credential'
            ? new CustomEvent('credentialsrequired', { detail: { types: ['token'] } })
            : new CustomEvent(reason, { detail: { clean: false } })
        )
      );
      expect(sessions[0].disconnect).toHaveBeenCalledOnce();
      expect(defaults.onScreenError).toHaveBeenCalledOnce();
      expect(defaults.onScreenError).toHaveBeenCalledWith(message);
      expect(screen.getByRole('status').textContent).toBe(message);
      fireEvent.click(screen.getByRole('button', { name: 'Take Control' }));
      await waitFor(() => expect(sessions).toHaveLength(2));
      expect(sessions[1].options.credentials).toEqual({});
      act(() =>
        sessions[1].dispatchEvent(
          new CustomEvent('credentialsrequired', { detail: { types: ['password'] } })
        )
      );
      expect(defaults.onCredentialsRequired).toHaveBeenCalledWith(
        ['password'],
        expect.any(Function)
      );
    }
  );

  it('cycles focus across the visible device settings and skips collapsed and disabled controls', () => {
    const onClose = vi.fn();
    render(
      <BotGlassModal title="Device settings" onClose={onClose}>
        <details>
          <summary>Advanced settings</summary>
          <input aria-label="SSH host" data-modal-autofocus />
        </details>
        <fieldset disabled>
          <input aria-label="Waiting" tabIndex={0} />
        </fieldset>
      </BotGlassModal>
    );
    const close = screen.getByRole('button', { name: 'Close' });
    const summary = screen.getByText('Advanced settings');
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(summary);
    fireEvent.keyDown(summary, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('lets the topmost glass modal own Escape and restores focus to the underlying prompt', () => {
    const closeSettings = vi.fn();
    function Shell() {
      const [confirm, setConfirm] = useState(false);
      return (
        <>
          <BotGlassModal title="Settings" onClose={closeSettings}>
            <button onClick={() => setConfirm(true)}>Remove host</button>
          </BotGlassModal>
          {confirm && (
            <BotGlassModal title="Confirm" onClose={() => setConfirm(false)}>
              <input aria-label="Confirmation" data-modal-autofocus />
            </BotGlassModal>
          )}
        </>
      );
    }
    render(<Shell />);
    const opener = screen.getByRole('button', { name: 'Remove host' });
    opener.focus();
    fireEvent.click(opener);
    const field = screen.getByRole('textbox');
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Confirm' })).toBeNull();
    expect(closeSettings).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
    fireEvent.keyDown(opener, { key: 'Escape' });
    expect(closeSettings).toHaveBeenCalledOnce();
  });

  it('keeps the device prompt reachable if the active tunnel disappears', async () => {
    function Shell({ connected }: { connected: boolean }) {
      const [prompt, setPrompt] = useState(false);
      return (
        <>
          {connected && (
            <BotDesktopViewport {...defaults} onCredentialsRequired={() => setPrompt(true)} />
          )}
          {prompt && (
            <BotGlassModal title="Device settings" onClose={() => setPrompt(false)}>
              <input data-modal-autofocus aria-label="Host" />
            </BotGlassModal>
          )}
        </>
      );
    }
    const { rerender } = render(<Shell connected />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Take Control' }));
    await waitFor(() => expect(sessions).toHaveLength(2));
    act(() =>
      sessions[1].dispatchEvent(
        new CustomEvent('credentialsrequired', { detail: { types: ['password'] } })
      )
    );
    const takeover = screen.getByRole('dialog', { name: /Human Takeover/ });
    expect(within(takeover).getByRole('textbox')).toBe(document.activeElement);
    rerender(<Shell connected={false} />);
    const prompt = await screen.findByRole('dialog', { name: 'Device settings' });
    expect(takeover.isConnected).toBe(false);
    expect(document.activeElement).toBe(within(prompt).getByRole('textbox'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps a nested glass prompt focusable in the native takeover and consumes close requests while busy', async () => {
    let closeRequested!: () => void;
    vi.stubGlobal('electronAPI', {
      onClosePreviewRequested: (fn: () => void) => {
        closeRequested = fn;
        return () => {};
      },
    });
    const closeWindow = vi.spyOn(window, 'close').mockImplementation(() => {});
    const closePreview = vi.fn();
    function Shell({ busy }: { busy: boolean }) {
      usePreviewCloseChrome({ previewOpen: false, onClosePreview: closePreview });
      const [prompt, setPrompt] = useState(false);
      return (
        <>
          <BotDesktopViewport {...defaults} onCredentialsRequired={() => setPrompt(true)} />
          {prompt && (
            <BotGlassModal title="Sign in" busy={busy} onClose={() => setPrompt(false)}>
              <input data-modal-autofocus aria-label="Username" />
            </BotGlassModal>
          )}
        </>
      );
    }
    const { rerender } = render(<Shell busy />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Take Control' }));
    await waitFor(() => expect(sessions).toHaveLength(2));
    const native = screen.getByRole('dialog');
    const ask = () =>
      act(() =>
        sessions[1].dispatchEvent(
          new CustomEvent('credentialsrequired', { detail: { types: ['username'] } })
        )
      );
    ask();
    const prompt = within(native).getByRole('dialog', { name: 'Sign in' });
    expect(document.activeElement).toBe(within(prompt).getByRole('textbox'));
    act(closeRequested);
    fireEvent.click(native);
    fireEvent(native, new Event('cancel', { cancelable: true }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(prompt.isConnected).toBe(true);
    rerender(<Shell busy={false} />);
    act(closeRequested);
    expect(prompt.isConnected).toBe(false);
    expect(native.isConnected).toBe(true);
    ask();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Sign in' })).toBeNull();
    expect(native.isConnected).toBe(true);
    act(closeRequested);
    expect(native.isConnected).toBe(false);
    expect(closeWindow).not.toHaveBeenCalled();
    expect(closePreview).not.toHaveBeenCalled();
    act(closeRequested);
    expect(closeWindow).toHaveBeenCalledOnce();
  });
});

describe('native companion computer window', () => {
  it('keeps the preview paused while native status is unknown and ignores a stale status read', async () => {
    let publish!: (state: { open: boolean }) => void;
    let resolveRead!: (state: { open: boolean }) => void;
    const unsubscribe = vi.fn();
    vi.stubGlobal('electronAPI', {
      sandbox: {
        computerWindowOpen: vi.fn(),
        computerWindowStatus: () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
        onComputerWindowState: (cb: typeof publish) => {
          publish = cb;
          return unsubscribe;
        },
      },
    });
    const { result, unmount } = renderHook(useComputerWindowOpen);
    expect(result.current).toBeNull();
    act(() => publish({ open: true }));
    await act(async () => resolveRead({ open: false }));
    expect(result.current).toBe(true);
    act(() => publish({ open: false }));
    expect(result.current).toBe(false);
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('keeps one connection across expanded view, takeover and return to the read-only thumbnail', async () => {
    const computerWindowOpen = vi.fn();
    vi.stubGlobal('electronAPI', { sandbox: { computerWindowOpen } });
    const title = "Atlas's Computer";
    const { unmount } = render(<BotDesktopViewport {...defaults} title={title} />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    const client = sessions[0];
    expect(client.viewOnly).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Open computer window' }));
    const dialog = screen.getByRole('dialog', { name: title });
    expect(dialog.contains(client.canvas)).toBe(true);
    expect(client.viewOnly).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take Control' }));
    expect(client.viewOnly).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'View Only' }));
    expect(client.viewOnly).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Shrink' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Open computer window' }).contains(client.canvas)
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Take Control' }));
    expect(client.viewOnly).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Shrink' }));
    expect(client.viewOnly).toBe(true);
    expect(sessions).toHaveLength(1);
    expect(computerWindowOpen).not.toHaveBeenCalled();
    expect(client.disconnect).not.toHaveBeenCalled();
    unmount();
    expect(client.disconnect).toHaveBeenCalledOnce();
  });

  it('switches input and focus in place, releases held keys before view-only, and closes the window', async () => {
    const previous = window.location.href;
    window.history.replaceState(null, '', '?computer=1&mode=view&lang=zh&title=Atlas');
    try {
      let mode!: (value: { takeover: boolean }) => void;
      let read!: (value: { open: boolean; takeover: boolean }) => void;
      let ready!: (value: typeof running) => void;
      const unsubscribe = vi.fn();
      const computerWindowSetMode = vi.fn(async () => {});
      const close = vi.spyOn(window, 'close').mockImplementation(() => {});
      vi.stubGlobal('electronAPI', {
        sandbox: {
          onComputerWindowMode: (cb: typeof mode) => {
            mode = cb;
            return unsubscribe;
          },
          computerWindowStatus: () =>
            new Promise((resolve) => {
              read = resolve;
            }),
          companionScreenStatus: () =>
            new Promise((resolve) => {
              ready = resolve;
            }),
          computerWindowSetMode,
        },
      });
      const { unmount } = render(<BotComputerWindow />);
      expect(document.title).toBe('Atlas');
      expect(within(screen.getByRole('banner')).getAllByRole('button')).toHaveLength(1);
      expect(
        within(screen.getByRole('region', { name: 'Atlas' })).queryAllByRole('button')
      ).toHaveLength(0);
      expect(within(screen.getByRole('contentinfo')).getAllByRole('button')).toHaveLength(4);
      expect(screen.getByRole('button', { name: '适应' }).getAttribute('aria-pressed')).toBe(
        'true'
      );
      fireEvent.click(screen.getByRole('button', { name: '铺满' }));
      expect(screen.getByRole('button', { name: '铺满' }).getAttribute('aria-pressed')).toBe(
        'true'
      );
      const view = screen.getByRole('button', { name: '仅观看' });
      const control = screen.getByRole('button', { name: '接管' });
      expect(view.getAttribute('aria-pressed')).toBe('true');
      act(() => mode({ takeover: true }));
      await act(async () => {
        read({ open: true, takeover: false });
        ready(running);
      });
      await waitFor(() => expect(sessions).toHaveLength(1));
      const [rfb] = sessions;
      expect(control.getAttribute('aria-pressed')).toBe('true');
      expect(rfb).toMatchObject({
        viewOnly: false,
        focusOnClick: true,
        scaleViewport: true,
        resizeSession: true,
      });
      expect(rfb.canvas.closest('.bot-computer-screen')?.getAttribute('data-display-mode')).toBe(
        'fill'
      );
      fireEvent.click(screen.getByRole('button', { name: '适应' }));
      expect(rfb.canvas.closest('.bot-computer-screen')?.getAttribute('data-display-mode')).toBe(
        'fit'
      );
      expect(document.activeElement).toBe(rfb.canvas);
      const released: boolean[] = [];
      rfb.canvas.addEventListener('keyup', () => released.push(rfb.viewOnly));
      const mouseReleased = vi.fn();
      rfb.canvas.addEventListener('mouseup', (event) => mouseReleased(event.buttons, rfb.viewOnly));
      fireEvent.mouseDown(rfb.canvas, { buttons: 1 });
      fireEvent.keyDown(rfb.canvas, { key: 'Shift', code: 'ShiftLeft' });
      fireEvent.click(view);
      expect(released).toEqual([false]);
      expect(mouseReleased).toHaveBeenCalledExactlyOnceWith(0, false);
      expect(rfb).toMatchObject({ viewOnly: true, focusOnClick: false });
      expect(document.activeElement).not.toBe(rfb.canvas);
      expect(computerWindowSetMode).toHaveBeenLastCalledWith({ takeover: false });
      fireEvent.click(control);
      expect(rfb).toMatchObject({ viewOnly: false, focusOnClick: true });
      expect(document.activeElement).toBe(rfb.canvas);
      expect(computerWindowSetMode).toHaveBeenLastCalledWith({ takeover: true });
      expect(sessions).toHaveLength(1);
      expect(rfb.disconnect).not.toHaveBeenCalled();
      expect(document.body.innerHTML).not.toContain(running.vncPassword);
      fireEvent.click(screen.getByRole('button', { name: '缩回' }));
      expect(close).toHaveBeenCalledOnce();
      unmount();
      expect(unsubscribe).toHaveBeenCalledOnce();
      expect(rfb.disconnect).toHaveBeenCalledOnce();
    } finally {
      window.history.replaceState(null, '', previous);
    }
  });

  it('rejects an unsafe endpoint, retries via IPC, and accepts a desktop credential challenge', async () => {
    const companionScreenStatus = vi
      .fn()
      .mockResolvedValueOnce({ ...running, wsUrl: 'ws://external.invalid/' })
      .mockResolvedValue({ ...running, vncPassword: null });
    vi.stubGlobal('electronAPI', { sandbox: { companionScreenStatus } });
    render(<BotComputerWindow />);
    expect(await screen.findByText('Desktop connection failed')).toBeTruthy();
    expect(sessions).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(sessions[0].options.credentials).toEqual({});
    act(() =>
      sessions[0].dispatchEvent(
        new CustomEvent('credentialsrequired', { detail: { types: ['username', 'password'] } })
      )
    );
    const username = screen.getByLabelText('Username');
    expect(document.activeElement).toBe(username);
    fireEvent.change(username, { target: { value: 'guest' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'temporary' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(sessions[0].sendCredentials).toHaveBeenCalledWith({
      username: 'guest',
      password: 'temporary',
    });
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('waits for a starting tunnel and drops rejected credentials when reconnecting to it', async () => {
    vi.useFakeTimers();
    const companionScreenStatus = vi
      .fn()
      .mockResolvedValueOnce({ state: 'connecting', host: running.host })
      .mockResolvedValue(running);
    vi.stubGlobal('electronAPI', { sandbox: { companionScreenStatus } });
    render(<BotComputerWindow />);
    await act(async () => {});
    expect(sessions).toHaveLength(0);
    expect(screen.getByRole('status').textContent).toBe('Connecting to desktop…');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(sessions).toHaveLength(1);
    expect(sessions[0].options.credentials).toEqual({ password: running.vncPassword });
    act(() => sessions[0].dispatchEvent(new Event('securityfailure')));
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await act(async () => {});
    expect(companionScreenStatus).toHaveBeenCalledTimes(3);
    expect(sessions).toHaveLength(2);
    expect(sessions[1].options.credentials).toEqual({});
  });

  it('renders a read-only, nonfocusable live thumbnail for the floating preview', async () => {
    const onScreenConnected = vi.fn();
    render(<CompanionDesktopPreview {...defaults} onScreenConnected={onScreenConnected} />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(sessions[0]).toMatchObject({
      viewOnly: true,
      focusOnClick: false,
      scaleViewport: true,
      options: { credentials: { password: running.vncPassword } },
    });
    expect(sessions[0].canvas.closest('[inert]')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    act(() => sessions[0].dispatchEvent(new Event('connect')));
    expect(onScreenConnected).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toBe('Desktop connected');
  });
});

describe('companion screen status used by the viewport', () => {
  it('ignores an older status read after starting the tunnel and accepts subsequent polls', async () => {
    vi.useFakeTimers();
    let resolveOld!: (status: CompanionScreenStatus) => void;
    const companionScreenStatus = vi
      .fn<() => Promise<CompanionScreenStatus>>()
      .mockResolvedValueOnce({ state: 'disconnected' })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          })
      )
      .mockResolvedValue(running);
    const companionScreenConnect = vi.fn(async () => running);
    vi.stubGlobal('electronAPI', { sandbox: { companionScreenStatus, companionScreenConnect } });
    const { result } = renderHook(() => useCompanionScreen(endpoint));
    await act(async () => {});
    expect(sessions).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(companionScreenStatus).toHaveBeenCalledTimes(2);
    await act(() => result.current.perform('connect'));
    await act(async () => {});
    expect(companionScreenConnect).toHaveBeenCalledWith({ host: 'lab-win' });
    await act(async () => {
      resolveOld({ state: 'disconnected' });
    });
    expect(result.current.status).toEqual(running);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(companionScreenStatus).toHaveBeenCalledTimes(3);
    expect(result.current.status).toEqual(running);
  });

  it.each([
    'https://127.0.0.1:6080',
    'wss://example.test:6080',
    'ws://localhost:6080',
    'ws://127.0.0.1:6080/path',
    'ws://127.0.0.1:6080@other.test',
    'ws://127.0.0.1:65536',
    'ws://127.0.0.1:65536/0123456789abcdef0123456789abcdef',
    'ws://127.0.0.1:0',
    'ws://127.0.0.1',
    'ws://127.0.0.1:22?redirect=other',
  ])('does not supply VNC credentials to an invalid bridge address (%s)', async (wsUrl) => {
    vi.stubGlobal('electronAPI', {
      sandbox: { companionScreenStatus: async () => ({ ...running, wsUrl }) },
    });
    const { result } = renderHook(() => useCompanionScreen(endpoint));
    await waitFor(() => expect(result.current.status.state).toBe('error'));
    expect(result.current.status).not.toHaveProperty('vncPassword');
    render(<BotDesktopViewport {...defaults} session={{ ...running, wsUrl }} />);
    await waitFor(() => expect(defaults.onScreenError).toHaveBeenCalledOnce());
    expect(sessions).toHaveLength(0);
  });

  it('keeps a failed startup diagnostic through status polling and clears it on retry', async () => {
    vi.useFakeTimers();
    const companionScreenConnect = vi
      .fn<() => Promise<CompanionScreenStatus>>()
      .mockResolvedValueOnce({
        state: 'error',
        host: 'lab-win',
        message: 'SSH authentication failed.',
      })
      .mockResolvedValue(running);
    vi.stubGlobal('electronAPI', {
      sandbox: {
        companionScreenStatus: async () => ({ state: 'disconnected' }),
        companionScreenConnect,
      },
    });
    const { result } = renderHook(() => useCompanionScreen(endpoint));
    await act(async () => {});
    await act(() => result.current.perform('connect'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(result.current.failure?.message).toBe('SSH authentication failed.');
    expect(result.current.status.state).toBe('disconnected');
    await act(() => result.current.perform('connect'));
    await act(async () => {});
    expect(result.current.failure).toBeNull();
    expect(result.current.status).toEqual(running);
  });

  it('shows unavailable and starting states without opening a viewer, and cancels polling on unmount', async () => {
    vi.useFakeTimers();
    const companionScreenStatus = vi
      .fn<() => Promise<CompanionScreenStatus | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ state: 'connecting', host: 'lab-win' });
    vi.stubGlobal('electronAPI', { sandbox: { companionScreenStatus } });
    const { result, unmount } = renderHook(() => useCompanionScreen(endpoint));
    await act(async () => {});
    expect(result.current.status.state).toBe('bridgeUnavailable');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(result.current.status.state).toBe('connecting');
    expect(sessions).toHaveLength(0);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(companionScreenStatus).toHaveBeenCalledTimes(2);
  });
  it('rejects a session for the same host on a different VNC port', async () => {
    vi.stubGlobal('electronAPI', { sandbox: { companionScreenStatus: async () => running } });
    const { result, rerender } = renderHook(
      (remoteVncPort: number) => useCompanionScreen({ ...endpoint, remoteVncPort }),
      { initialProps: 5900 }
    );
    await waitFor(() => expect(result.current.status).toEqual(running));
    rerender(5901);
    await waitFor(() => expect(result.current.status.state).toBe('disconnected'));
  });
});
