import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WorkspaceTakeoverPiPSlot,
  WorkspaceTakeoverProvider,
} from '../../src/widgets/detail-panel';
import { BotWorkspacePiP } from '../../src/modules/bot-shell/components/BotWorkspacePiP';
import { useOriaCoreDesktopSurface } from '../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface';
import { emitCompanionPipState } from '../../src/shared/events/companionPipState';
import { companionEndpointKey } from '../../electron/shared/companion-screen';

const rfb = vi.hoisted(() => ({
  open: vi.fn(),
  disconnect: vi.fn(),
  clients: [] as EventTarget[],
}));
vi.mock('@novnc/novnc', () => ({
  default: class extends EventTarget {
    disconnect = rfb.disconnect;
    constructor(host: HTMLElement, url: string) {
      super();
      rfb.open(url);
      rfb.clients.push(this);
      const canvas = document.createElement('canvas');
      canvas.toDataURL = vi.fn(() => frame);
      host.appendChild(canvas);
    }
  },
}));
const session = {
  state: 'connected',
  host: 'studio',
  wsUrl: 'ws://127.0.0.1:5901/' + 'a'.repeat(32),
  vncPassword: null,
};
const url = 'https://example.test/';
const frame = 'data:image/jpeg;base64,YQ==';
function bridge() {
  let listener: (value: object) => void = () => {};
  let windowListener: (state: { open: boolean }) => void = () => {};
  const off = vi.fn();
  const api = {
    computerUse: { stop: vi.fn(async () => ({ ok: true })) },
    browser: {
      onAgentActivity: vi.fn((cb) => {
        listener = cb;
        return off;
      }),
      captureScreenshot: vi.fn(async () => ({ ok: true, imageDataUrl: frame, url })),
      takeOver: vi.fn(async () => ({ ok: true, controlOwner: 'user' })),
    },
    browserView: {
      open: vi.fn(async () => ({ ok: true })),
      close: vi.fn(async () => ({ ok: true })),
    },
    oriaCore: {
      onEvent: vi.fn(() => () => {}),
      interrupt: vi.fn(async (_sessionId: string) => ({ accepted: true })),
    },
    sandbox: {
      computerWindowOpen: vi.fn(async () => ({ open: true, takeover: true })),
      computerWindowStatus: vi.fn(async () => ({ open: false, takeover: false })),
      onComputerWindowState: (cb: typeof windowListener) => {
        windowListener = cb;
        return () => {};
      },
      companionScreenStatus: vi.fn(async () => session),
    },
  };
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: api });
  const expand = vi.fn(() => 'owned-scope');
  const stop = () => api.oriaCore.interrupt('session-1');
  const slot = (
    <WorkspaceTakeoverPiPSlot
      language="en"
      isRightPanelExpanded={false}
      onInterrupt={stop}
      onOpenBrowser={expand}
    />
  );
  return {
    api,
    expand,
    slot,
    stop,
    off,
    activity: (value: object) => act(() => listener(value)),
    windowState: (open: boolean) => act(() => windowListener({ open })),
  };
}

function hoverWidget() {
  fireEvent.mouseEnter(screen.getByText('AI Active').closest('[data-pip-z]')!);
}

afterEach(() => {
  cleanup();
  emitCompanionPipState({ active: false });
  Reflect.deleteProperty(window, 'electronAPI');
  localStorage.clear();
  rfb.clients.length = 0;
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('workspace PiP wiring', () => {
  it('renders IPC activity and a real capture, opens an owned browser view and interrupts the active run', async () => {
    const h = bridge();
    const stopEvent = vi.fn();
    window.addEventListener('oria:emergency-stop', stopEvent, { once: true });
    const view = render(<WorkspaceTakeoverProvider>{h.slot}</WorkspaceTakeoverProvider>);
    h.activity({ active: true, label: 'Inspecting page' });
    expect(await screen.findByRole('img', { name: 'Preview' })).toHaveAttribute('src', frame);
    expect(screen.getByText('Inspecting page')).toBeVisible();
    hoverWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(h.expand).toHaveBeenCalledWith(url);
    fireEvent.click(screen.getByRole('button', { name: 'Take Over' }));
    await waitFor(() =>
      expect(h.api.browser.takeOver).toHaveBeenCalledWith({ scopeId: 'owned-scope' })
    );
    expect(h.api.browserView.open).toHaveBeenCalledWith({ scopeId: 'owned-scope', url });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(h.api.oriaCore.interrupt).toHaveBeenCalledWith('session-1');
    expect(h.api.computerUse.stop).toHaveBeenCalledOnce();
    expect(stopEvent).not.toHaveBeenCalled();
    window.removeEventListener('oria:emergency-stop', stopEvent);
    await waitFor(() => expect(screen.queryByText('AI Active')).toBeNull());
    view.unmount();
    expect(h.off).toHaveBeenCalledOnce();
  });

  it('reveals the Workbench browser tab and hands control to the exact scope on that tab', async () => {
    const h = bridge();
    const reveal = vi.fn();
    const options = {
      activeSessionId: 'work-1',
      ownedSessionIds: ['work-1'],
      workspaceKindBySessionId: { 'work-1': 'projectless' as const },
      activeCwd: null,
      onMessageReaction: vi.fn(),
      onRevealChat: vi.fn(),
      onRevealSidebar: vi.fn(),
      onRevealWorkspace: reveal,
    };
    function Workbench() {
      const desktop = useOriaCoreDesktopSurface(options);
      return (
        <>
          <output aria-label="Browser scope">{desktop.previewScopeId}</output>
          <WorkspaceTakeoverPiPSlot
            language="en"
            isRightPanelExpanded={false}
            onOpenBrowser={desktop.openActivityBrowser}
            onInterrupt={h.stop}
          />
        </>
      );
    }
    render(
      <WorkspaceTakeoverProvider>
        <Workbench />
      </WorkspaceTakeoverProvider>
    );
    h.activity({ phase: 'running', tool: 'navigate', url, controlOwner: 'agent' });
    hoverWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Take Over' }));
    const scope = await screen.findByLabelText('Browser scope');
    await waitFor(() =>
      expect(h.api.browser.takeOver).toHaveBeenCalledWith({ scopeId: scope.textContent })
    );
    expect(scope.textContent).toMatch(/^oria-core-preview:work-1:/);
    expect(reveal).toHaveBeenCalledWith('preview');
  });

  it('polls serially for native running phases, retries capture and discards results after completion', async () => {
    vi.useFakeTimers();
    const h = bridge();
    let resolve!: (value: { ok: boolean; imageDataUrl: string; url: string }) => void;
    h.api.browser.captureScreenshot
      .mockRejectedValueOnce(new Error('navigating'))
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          })
      );
    render(<WorkspaceTakeoverProvider>{h.slot}</WorkspaceTakeoverProvider>);
    h.activity({
      id: 'click',
      phase: 'running',
      tool: 'browser_click',
      controlOwner: 'agent',
      url,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7500);
    });
    expect(h.api.browser.captureScreenshot).toHaveBeenCalledTimes(2);
    h.activity({ id: 'click', phase: 'complete', tool: 'browser_click', controlOwner: 'agent' });
    await act(async () => {
      resolve({ ok: true, imageDataUrl: frame, url });
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(h.api.browser.captureScreenshot).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText('AI Active')).toBeNull();
  });

  it('shares a single activity subscription between the status pill and widget and only trusts legacy fields on the IPC subscription', async () => {
    const h = bridge();
    render(
      <WorkspaceTakeoverProvider>
        {h.slot}
        <WorkspaceTakeoverPiPSlot
          language="en"
          statusPill
          isRightPanelExpanded={false}
          onOpenBrowser={h.expand}
          onInterrupt={h.stop}
        />
      </WorkspaceTakeoverProvider>
    );
    expect(h.api.browser.onAgentActivity).toHaveBeenCalledOnce();
    act(() => {
      window.dispatchEvent(
        new CustomEvent('browser:action-cursor', {
          detail: { aiActive: true, actionLabel: 'Typing', targetLabel: 'Example', url },
        })
      );
    });
    expect(screen.queryByText('Typing')).toBeNull();
    h.activity({ aiActive: true, actionLabel: 'Typing', targetLabel: 'Example', url });
    expect(await screen.findByText('Typing')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /AI controlling/ }));
    expect(h.expand).toHaveBeenCalledWith(url);
    act(() => {
      window.dispatchEvent(new CustomEvent('browser:action-cursor', { detail: { active: false } }));
    });
    expect(screen.getByText('Typing')).toBeVisible();
    h.activity({ active: false });
    expect(screen.queryByText('Typing')).toBeNull();
  });

  it('keeps an idle preview in its drawer with auto PiP off and disconnects it on close', async () => {
    const h = bridge();
    localStorage.setItem('newcc:auto-pip-enabled', 'false');
    Object.assign(h.api, {
      oriaCoreRuntime: {
        getWorkspaceConfig: async () => ({
          profile: 'alpha',
          values: { sshHost: 'studio', deviceAlias: 'Studio screen' },
        }),
        getTerminalBackends: async () => ({
          active: 'local',
          backends: [{ name: 'local', status: 'ready' }],
        }),
      },
    });
    function DrawerAndPiP() {
      const [visible, setVisible] = useState(true);
      const controller = {
        drawerTab: visible ? 'tasks' : null,
        selectedBot: { id: 'alpha', profile: 'alpha', displayName: 'Alpha', running: false },
        info: { routines: [], errors: {} },
      } as unknown as BotShellController;
      return (
        <WorkspaceTakeoverProvider>
          <BotInfoDrawer language="en" controller={controller} onClose={() => setVisible(false)} />
          {!visible && (
            <BotWorkspacePiP
              sessionId="alpha"
              language="en"
              openDrawer={() => setVisible(true)}
              onInterrupt={h.stop}
            />
          )}
        </WorkspaceTakeoverProvider>
      );
    }
    render(<DrawerAndPiP />);
    await waitFor(() => expect(rfb.clients).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Picture-in-picture' })).toBeNull();
    act(() => rfb.clients[0].dispatchEvent(new Event('connect')));
    // Idle viewers do not publish activity PiP; closing the drawer releases its viewer.
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
    expect(screen.queryByText('Live preview')).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
    await waitFor(() => expect(rfb.disconnect).toHaveBeenCalledOnce());
    expect(rfb.clients).toHaveLength(1);
    expect(h.api.oriaCore.interrupt).not.toHaveBeenCalled();
    expect(localStorage.getItem('oria:auto-pip-enabled')).toBe('false');
  });

  it('renders the bound companion desktop in Bot PiP, requests native control, and yields/resumes the mini viewer', async () => {
    const h = bridge();
    const endpointKey = companionEndpointKey(session);
    render(
      <WorkspaceTakeoverProvider>
        <BotWorkspacePiP
          sessionId="session-1"
          language="en"
          openDrawer={vi.fn()}
          onInterrupt={h.stop}
        />
      </WorkspaceTakeoverProvider>
    );
    act(() =>
      emitCompanionPipState({
        active: true,
        endpointKey,
        targetLabel: 'studio',
        title: 'Alpha Computer',
      })
    );
    await waitFor(() => expect(rfb.open).toHaveBeenCalledWith(session.wsUrl));
    hoverWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Take Over' }));
    expect(h.api.sandbox.computerWindowOpen).toHaveBeenCalledWith({
      language: 'en',
      takeover: true,
      title: 'Alpha Computer',
    });
    h.windowState(true);
    expect(rfb.disconnect).toHaveBeenCalledOnce();
    expect(screen.queryByText('AI Active')).toBeNull();
    h.windowState(false);
    await waitFor(() => expect(rfb.open).toHaveBeenCalledTimes(2));
    hoverWidget();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.queryByText('AI Active')).toBeNull());
    expect(h.api.oriaCore.interrupt).toHaveBeenCalledWith('session-1');
  });
});
