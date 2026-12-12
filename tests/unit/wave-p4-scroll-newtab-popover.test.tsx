import '@testing-library/jest-dom/vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunEvent } from '../../src/entities/run';
import {
  readConversationScroll,
  useMainScrollController,
  writeConversationScroll,
} from '../../src/modules/chat-shell/components/useMainScrollController';
import { OriaCoreBrowserTab } from '../../src/modules/oria-shell/components/OriaCoreBrowserTab';
import {
  OriaCoreDesktopWorkspace,
  type OriaCoreDesktopWorkspaceProps,
} from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { useOriaCoreNewTabSignals } from '../../src/modules/oria-shell/hooks/useOriaCoreNewTabSignals';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountScroll(sessionId: string, scrollHeight: number, scrollTop: number) {
  function Harness() {
    const controller = useMainScrollController({ sessionId, hasMessages: true, bottomInset: 176 });
    return (
      <section
        ref={controller.scrollRef}
        onScroll={controller.handleScroll}
        data-testid="viewport"
        data-following={controller.followLatestRef.current}
        data-jump={controller.showJumpToLatest}
      />
    );
  }
  const { getByTestId } = render(<Harness />);
  const viewport = getByTestId('viewport');
  Object.defineProperties(viewport, {
    clientHeight: { value: 600 },
    scrollHeight: { value: scrollHeight },
  });
  viewport.scrollTop = scrollTop;
  return { viewport };
}

describe('P4 main chat scroll intent', () => {
  it('keeps following in a non-scrollable viewport without overwriting saved scroll', () => {
    const sessionId = 'p4-no-overflow';
    writeConversationScroll(sessionId, 420);
    const { viewport } = mountScroll(sessionId, 602, 0);
    fireEvent.wheel(viewport, { deltaY: -4 });
    expect(viewport).toHaveAttribute('data-following', 'true');
    expect(viewport).toHaveAttribute('data-jump', 'false');
    fireEvent.scroll(viewport);
    expect(readConversationScroll(sessionId)).toBe(420);
  });

  it('clears the jump button on a downward wheel already clamped at the bottom', () => {
    const { viewport } = mountScroll('p4-down', 4000, 3400);
    fireEvent.wheel(viewport, { deltaY: -4 });
    expect(viewport).toHaveAttribute('data-jump', 'true');
    fireEvent.wheel(viewport, { deltaY: 4 });
    expect(viewport).toHaveAttribute('data-jump', 'false');
    expect(viewport).toHaveAttribute('data-following', 'true');
  });

  it('keeps following when Retina clamping moves scrollTop by two pixels', () => {
    const { viewport } = mountScroll('p4-retina', 4000, 3400);
    fireEvent.scroll(viewport);
    viewport.scrollTop = 3398;
    fireEvent.scroll(viewport);
    expect(viewport).toHaveAttribute('data-jump', 'false');
    expect(viewport).toHaveAttribute('data-following', 'true');
  });
});

function workspaceProps(): OriaCoreDesktopWorkspaceProps {
  return {
    sessionId: 'p4-chat',
    cwd: '/workspace',
    language: 'en',
    state: {
      activeView: 'preview',
      previewTabs: [],
      activePreviewId: null,
      agentTerminals: [],
      activeTerminalId: null,
    },
    tabs: [],
    activeTabId: null,
    width: 640,
    minWidth: 320,
    maxWidth: 920,
    closeThreshold: 216,
    isFullWidth: false,
    stripPlacement: 'header',
    onWidthChange: vi.fn(),
    onRequestClose: vi.fn(),
    onActivateTab: vi.fn(),
    onCloseTab: vi.fn(),
    onSelectTerminal: vi.fn(),
    onCloseTerminal: vi.fn(),
    onOpenPreview: vi.fn(async () => undefined),
  };
}

function toolEvent(toolName: string, result: string, sessionId = 'p4-chat'): AgentRunEvent {
  return {
    id: `${sessionId}:${toolName}`,
    sessionId,
    kind: 'tool',
    title: toolName,
    toolName,
    result,
    status: 'complete',
    timestamp: new Date(0),
  };
}

function terminalSessions(
  sessions: NonNullable<OriaCoreDesktopWorkspaceProps['terminalSessions']>['sessions'] = []
) {
  return {
    sessions,
    activeSession: sessions[0],
    activeSessionId: sessions[0]?.id ?? '',
    setActiveSessionId: vi.fn(),
    createSession: vi.fn(() => ''),
    renameSession: vi.fn(async () => false),
    startSession: vi.fn(async () => undefined),
    killSession: vi.fn(async () => undefined),
  };
}

describe('P4 session-scoped New Tab data', () => {
  it('keeps explicit and local URLs for the active session, ignoring file tool output', () => {
    const explicitUrl = 'https://example.com/path?query=1';
    const devServerUrl = 'https://dev.workspace.test/live';
    const { result } = renderHook(() =>
      useOriaCoreNewTabSignals({
        sessionId: 'p4-chat',
        language: 'en',
        changedFileCount: 0,
        terminalSessions: terminalSessions(),
        agentTerminals: [],
        previewTabs: [{ label: 'Preview title', target: { kind: 'url', url: explicitUrl } }],
        devServerUrl,
        runEvents: [
          toolEvent('read_file', 'Docs: https://random.test and http://localhost:1234'),
          toolEvent('grep', 'http://127.0.0.1:1111'),
          toolEvent('edit_file', 'https://file-output.test'),
          toolEvent('terminal', 'Running at localhost:5173 and http://[::1]:5173/app'),
          toolEvent('browser_navigate', 'https://external.test and https://demo.local/dashboard'),
          toolEvent('terminal', 'http://0.0.0.0:9999', 'other-chat'),
        ],
      })
    );

    expect(result.current.detectedUrls).toEqual([
      expect.objectContaining({ url: explicitUrl, title: 'Preview title' }),
      expect.objectContaining({ url: devServerUrl, title: 'dev.workspace.test/live' }),
      expect.objectContaining({ url: 'https://demo.local/dashboard' }),
      expect.objectContaining({ url: 'http://localhost:5173' }),
      expect.objectContaining({ url: 'http://[::1]:5173/app' }),
    ]);
  });

  it('omits untouched idle shells and keeps real terminal sessions', async () => {
    const shell = {
      id: 'placeholder',
      name: 'Untouched shell',
      status: 'idle' as const,
      lines: [],
      renderRevision: 0,
      resetRevision: 0,
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      write: vi.fn(),
      clear: vi.fn(),
    };
    await act(async () => {
      render(
        <OriaCoreDesktopWorkspace
          {...workspaceProps()}
          terminalSessions={terminalSessions([
            shell,
            { ...shell, id: 'live', name: 'Dev shell', electronSessionId: 'pty-1' },
          ])}
        />
      );
    });
    expect(screen.getByText('Dev shell')).toBeInTheDocument();
    expect(screen.queryByText('Untouched shell')).toBeNull();
  });

  it('filters detected URLs through the launcher omnibox', () => {
    const props = workspaceProps();
    const url = 'http://127.0.0.1:3030/dev?mode=full';
    render(<OriaCoreDesktopWorkspace {...props} runEvents={[toolEvent('terminal', url)]} />);
    expect(screen.getByText('127.0.0.1:3030/dev')).toBeInTheDocument();
    const search = screen.getByRole('textbox', { name: 'Search or enter a URL' });
    fireEvent.change(search, { target: { value: 'other' } });
    expect(screen.queryByText('127.0.0.1:3030/dev')).toBeNull();
    fireEvent.change(search, { target: { value: 'mode=full' } });
    expect(screen.getByText('127.0.0.1:3030/dev')).toBeInTheDocument();
  });

  it('shows the main conversation title in the side question context bar', () => {
    const { container } = render(
      <OriaCoreDesktopWorkspace
        {...workspaceProps()}
        sessionTitle="Refine the workspace launcher"
        activeTabId="side-question"
        tabs={[
          {
            id: 'side-question',
            kind: 'side-chat',
            title: 'Side question',
            source: 'manual',
            closable: false,
            createdAt: 0,
            updatedAt: 0,
          },
        ]}
      />
    );
    expect(container.querySelector('[data-side-chat-context-bar]')).toHaveTextContent(
      'Refine the workspace launcher'
    );
  });

  it.each([false, true])(
    'keeps the PR inbox scoped when isRepository is %s',
    async (isRepository) => {
      const gitPanel = {
        getSummary: vi.fn(async () => ({
          isRepository,
          originUrl: isRepository ? 'git@github.com:owner/workspace.git' : null,
        })),
        prList: vi.fn(async () => ({ prs: [], ghReady: true })),
        prInbox: vi.fn(async ({ repo }: { repo?: string }) => ({
          status: 'ready',
          sections: {
            results: repo ? [] : [{ number: 13, title: 'Unrelated PR', state: 'OPEN' }],
          },
        })),
      };
      vi.stubGlobal('electronAPI', { gitPanel });
      await act(async () => {
        render(<OriaCoreDesktopWorkspace {...workspaceProps()} />);
      });
      expect(gitPanel.getSummary).toHaveBeenCalledWith({ sessionId: 'p4-chat' });
      if (isRepository) {
        expect(gitPanel.prInbox).toHaveBeenCalledExactlyOnceWith({
          sessionId: 'p4-chat',
          repo: 'owner/workspace',
          view: 'all',
          state: 'OPEN',
          query: 'is:open',
        });
      } else {
        expect(gitPanel.prList).not.toHaveBeenCalled();
        expect(gitPanel.prInbox).not.toHaveBeenCalled();
      }
      expect(screen.queryByText('Unrelated PR')).toBeNull();
    }
  );
});

describe('P4 Site Settings actions', () => {
  it.each(['Show console', 'Hide console', 'Developer tools', 'Clear site data'])(
    'closes on %s and restores the live browser view',
    async (action) => {
      const bounds = { x: 0, y: 0, width: 800, height: 500 };
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(bounds.x, bounds.y, bounds.width, bounds.height)
      );
      const browserView = {
        open: vi.fn(async () => ({ ok: true })),
        setBounds: vi.fn(async (_input: { scopeId: string; bounds: unknown }) => ({ ok: true })),
        setZoom: vi.fn(async () => ({ ok: true })),
        captureFrame: vi.fn(async () => ({ ok: true, imageDataUrl: 'data:image/png;base64,YQ==' })),
        toggleDevTools: vi.fn(async () => ({ ok: true, opened: true })),
        clearSiteData: vi.fn(async () => ({ ok: true })),
      };
      vi.stubGlobal('electronAPI', { browserView });
      const url = 'https://workspace.test';
      const scopeId = 'oria-core-preview:p4-chat:browser';
      const { container } = render(
        <OriaCoreBrowserTab
          sessionId="p4-chat"
          tabId="browser"
          language="en"
          target={{ kind: 'url', source: url, label: 'Workspace', url }}
        />
      );
      const visible = { scopeId, bounds: expect.any(Object) };
      const settings = screen.getByRole('button', { name: 'Site settings' });
      await waitFor(() => expect(browserView.setBounds).toHaveBeenLastCalledWith(visible));
      fireEvent.click(settings);
      await screen.findByRole('dialog', { name: 'Site settings' });
      if (action === 'Hide console') {
        fireEvent.click(screen.getByRole('button', { name: 'Show console' }));
        fireEvent.click(settings);
        await screen.findByRole('dialog', { name: 'Site settings' });
      }
      expect(browserView.setBounds).toHaveBeenLastCalledWith({ scopeId, bounds: null });
      expect(container.querySelector('[data-browser-popover-backdrop]')).toBeInTheDocument();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: action }));
      });
      expect(screen.queryByRole('dialog', { name: 'Site settings' })).toBeNull();
      expect(container.querySelector('[data-browser-popover-backdrop]')).not.toBeInTheDocument();
      await waitFor(() => expect(browserView.setBounds).toHaveBeenLastCalledWith(visible));
      expect(browserView.open).toHaveBeenCalledOnce();
    }
  );
});
