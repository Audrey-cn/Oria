import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const terminalHarness = vi.hoisted(() => ({ useTerminalSessions: vi.fn() }));

vi.mock('../../src/modules/chat-shell', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/modules/chat-shell')>();
  return { ...actual, useTerminalSessions: terminalHarness.useTerminalSessions };
});

describe('Hermes workspace authority gate', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('does not execute the terminal session hook until the active owner is bound', async () => {
    terminalHarness.useTerminalSessions.mockReturnValue({
      sessions: [],
      activeSessionId: '',
      activeSession: undefined,
      setActiveSessionId: vi.fn(),
      createSession: vi.fn(),
      renameSession: vi.fn(),
      startSession: vi.fn(),
      killSession: vi.fn(),
    });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    vi.stubGlobal('electronAPI', { browserView: undefined, terminal: undefined });
    const { OriaCoreDesktopWorkspace } =
      await import('../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace');

    renderToStaticMarkup(
      <OriaCoreDesktopWorkspace
        sessionId="session-b"
        cwd="/workspace-b"
        language="en"
        state={{
          activeView: 'terminal',
          previewTabs: [],
          activePreviewId: null,
          agentTerminals: [],
          activeTerminalId: null,
        }}
        tabs={[
          {
            id: 'terminal',
            kind: 'terminal' as const,
            title: 'Terminal',
            source: 'manual',
            closable: true,
            createdAt: 0,
            updatedAt: 0,
          },
        ]}
        activeTabId="terminal"
        width={420}
        minWidth={240}
        maxWidth={720}
        closeThreshold={216}
        workspaceReady={false}
        onWidthChange={vi.fn()}
        onRequestClose={vi.fn()}
        onActivateTab={vi.fn()}
        onCloseTab={vi.fn()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onOpenPreview={vi.fn(async () => undefined)}
      />
    );

    expect(terminalHarness.useTerminalSessions).not.toHaveBeenCalled();
  });
});
