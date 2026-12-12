import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OriaCoreTerminalWorkspace } from '../../src/modules/oria-shell/components/OriaCoreTerminalWorkspace';
import type { OriaCoreDesktopWorkspaceSessionState } from '../../src/modules/oria-shell/model/desktop-workspace-state';
const emptyState = (): OriaCoreDesktopWorkspaceSessionState => ({
  activeView: 'terminal',
  previewTabs: [],
  activePreviewId: null,
  agentTerminals: [],
  activeTerminalId: null,
});
import { dispatchTerminalCommand } from '../../src/shared/events/workbenchEvents';
import { registerTerminalReader, type TerminalReadResult } from '../../src/widgets/terminal';
import type { UseTerminalSessionsReturn } from '../../src/modules/chat-shell/hooks/useTerminalSessions';

vi.mock('../../src/widgets/terminal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/widgets/terminal')>()),
  TerminalView: () => <div data-testid="agent-output" />,
}));
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
  value: vi.fn(),
  configurable: true,
});
afterEach(cleanup);

function terminalSessions(): UseTerminalSessionsReturn {
  const active = {
    id: 'interactive-1',
    name: 'Shell',
    cwd: '/workspace',
    lines: [{ id: '1', stream: 'stderr' as const, text: 'retained error', timestamp: new Date() }],
    status: 'idle' as const,
    renderRevision: 0,
    resetRevision: 0,
    start: vi.fn(),
    stop: vi.fn(),
    write: vi.fn(),
    clear: vi.fn(),
  };
  return {
    sessions: [active],
    activeSessionId: active.id,
    activeSession: active,
    createSession: vi.fn(() => 'new-id'),
    setActiveSessionId: vi.fn(),
    renameSession: vi.fn(),
    startSession: vi.fn(),
    killSession: vi.fn(),
  };
}
function result(text: string): TerminalReadResult {
  return { total_lines: 1, start: 0, end: 1, viewport_rows: 10, cursor_row: 0, text };
}

describe('Hermes terminal chat linking', () => {
  it('sends selected interactive output to the callback without writing a command', () => {
    const terminals = terminalSessions();
    const onSendToAI = vi.fn();
    const reader = Object.assign(() => result('tail output'), {
      getSelection: () => 'selected error',
    });
    const release = registerTerminalReader('terminal-chat', 'interactive:interactive-1', reader);
    render(
      <OriaCoreTerminalWorkspace
        sessionId="terminal-chat"
        cwd="/workspace"
        language="en"
        state={{ ...emptyState(), activeTerminalId: 'interactive-1' }}
        terminalSessions={terminals}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onSendToAI={onSendToAI}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    expect(onSendToAI.mock.calls[0][0]).toContain('selected error');
    expect(terminals.activeSession!.write).not.toHaveBeenCalled();
    release();
  });

  it('captures an agent output tail when no xterm selection is available', () => {
    const onSendToAI = vi.fn();
    render(
      <OriaCoreTerminalWorkspace
        sessionId="agent-chat"
        cwd="/workspace"
        language="zh"
        state={{
          ...emptyState(),
          activeTerminalId: 'agent-1',
          agentTerminals: [{ processId: 'agent-1', chunks: ['agent failure'] }],
        }}
        terminalSessions={terminalSessions()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onSendToAI={onSendToAI}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '发给 AI 诊断' }));
    expect(onSendToAI.mock.calls[0][0]).toContain('agent failure');
  });

  it('takes an agent selection instead of its retained chunks', () => {
    const onSendToAI = vi.fn();
    const release = registerTerminalReader(
      'selected-agent-chat',
      'agent:agent-1',
      Object.assign(() => result('agent tail'), { getSelection: () => 'selected agent error' })
    );
    render(
      <OriaCoreTerminalWorkspace
        sessionId="selected-agent-chat"
        cwd="/workspace"
        language="en"
        state={{
          ...emptyState(),
          activeTerminalId: 'agent-1',
          agentTerminals: [{ processId: 'agent-1', chunks: ['retained agent tail'] }],
        }}
        terminalSessions={terminalSessions()}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onSendToAI={onSendToAI}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    expect(onSendToAI.mock.calls[0][0]).toContain('selected agent error');
    expect(onSendToAI.mock.calls[0][0]).not.toContain('agent tail');
    release();
  });

  it('reports empty output without sending an empty diagnostic', () => {
    const terminals = terminalSessions();
    terminals.activeSession!.lines = [];
    const onSendToAI = vi.fn();
    render(
      <OriaCoreTerminalWorkspace
        sessionId="empty-terminal"
        cwd="/workspace"
        language="en"
        state={{ ...emptyState(), activeTerminalId: 'interactive-1' }}
        terminalSessions={terminals}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
        onSendToAI={onSendToAI}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    expect(screen.getByRole('status')).toHaveTextContent('No terminal output');
    expect(onSendToAI).not.toHaveBeenCalled();
  });

  it('consumes queued commands after mounting and never starts or writes to a terminal', () => {
    const terminals = terminalSessions();
    dispatchTerminalCommand({ sessionId: 'queued-terminal', command: 'pwd\nprintf hello' });
    render(
      <OriaCoreTerminalWorkspace
        sessionId="queued-terminal"
        cwd="/workspace"
        language="en"
        state={{ ...emptyState(), activeTerminalId: 'interactive-1' }}
        terminalSessions={terminals}
        onSelectTerminal={vi.fn()}
        onCloseTerminal={vi.fn()}
      />
    );
    expect(screen.getByRole('textbox')).toHaveValue('pwd\nprintf hello');
    act(() => {
      dispatchTerminalCommand({ sessionId: 'queued-terminal', command: 'second command' });
    });
    expect(screen.getByRole('textbox')).toHaveValue('pwd\nprintf hello\nsecond command');
    expect(terminals.startSession).not.toHaveBeenCalled();
    expect(terminals.activeSession!.write).not.toHaveBeenCalled();
    dispatchTerminalCommand({ sessionId: 'some-other-session', command: 'unrelated command' });
    expect(screen.getByRole('textbox')).toHaveValue('pwd\nprintf hello\nsecond command');
  });

  it('does not replay an executed command when returning from agent output', () => {
    const terminals = terminalSessions();
    const terminalState = {
      ...emptyState(),
      activeTerminalId: 'interactive-1',
      agentTerminals: [{ processId: 'agent-1', chunks: ['output'] }],
    };
    const componentProps = {
      sessionId: 'prefill-once',
      cwd: '/workspace',
      language: 'en' as const,
      terminalSessions: terminals,
      onSelectTerminal: vi.fn(),
      onCloseTerminal: vi.fn(),
    };
    const { rerender } = render(
      <OriaCoreTerminalWorkspace {...componentProps} state={terminalState} />
    );
    act(() => {
      dispatchTerminalCommand({ sessionId: 'prefill-once', command: 'echo once' });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(terminals.activeSession!.write).toHaveBeenCalledTimes(1);
    rerender(
      <OriaCoreTerminalWorkspace
        {...componentProps}
        state={{ ...terminalState, activeTerminalId: 'agent-1' }}
      />
    );
    rerender(<OriaCoreTerminalWorkspace {...componentProps} state={terminalState} />);
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(terminals.activeSession!.write).toHaveBeenCalledTimes(1);
  });
});
