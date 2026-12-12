import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { MessageBubble } from '../../src/modules/chat-shell/components/MessageBubble';
import { StreamingText } from '../../src/modules/chat-shell/components/StreamingText';
import { MarkdownRenderer } from '../../src/modules/chat-shell/components/MarkdownRenderer';
import { TerminalTab } from '../../src/widgets/detail-panel/ui/tabs/TerminalTab';
import {
  makeTerminalReader,
  registerTerminalReader,
} from '../../src/widgets/terminal/model/terminal-buffer-reader';
import { captureTerminalDiagnostic } from '../../src/widgets/terminal/model/terminal-diagnostic';
import {
  TERMINAL_COMMAND_EVENT,
  dispatchTerminalCommand,
  isTerminalCommandForSession,
  type TerminalCommandDetail,
} from '../../src/shared/events/workbenchEvents';

afterEach(cleanup);
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
  value: vi.fn(),
  configurable: true,
});

function installReader(scopeId: string, terminalId: string, selection: string, lines: string[]) {
  return registerTerminalReader(
    scopeId,
    terminalId,
    makeTerminalReader({
      rows: 8,
      getSelection: () => selection,
      buffer: {
        active: {
          length: lines.length,
          baseY: 0,
          cursorY: 0,
          getLine: (index: number) => ({ translateToString: () => lines[index] }),
        },
      },
    } as unknown as Terminal)
  );
}

describe('terminal diagnostic capture', () => {
  it('takes the requested xterm selection before output tail and isolates sessions', () => {
    const releaseA = installReader('diagnostic-a', 'interactive:1', 'selected failure', [
      'other output',
    ]);
    const releaseB = installReader('diagnostic-b', 'interactive:1', 'private text', [
      'private tail',
    ]);
    const summary = captureTerminalDiagnostic({
      sessionId: 'diagnostic-a',
      terminalId: 'interactive:1',
      language: 'en',
    });
    expect(summary).toContain('selected failure');
    expect(summary).not.toContain('other output');
    expect(summary).not.toContain('private');
    releaseA();
    releaseB();
  });

  it('uses a bounded output tail when no selection exists, including agent terminals', () => {
    const release = installReader(
      'diagnostic-tail',
      'agent:1',
      '',
      Array.from({ length: 130 }, (_, i) => `line-${i}`)
    );
    const summary = captureTerminalDiagnostic({
      sessionId: 'diagnostic-tail',
      terminalId: 'agent:1',
      language: 'zh',
    });
    expect(summary).toContain('line-129');
    expect(summary).not.toContain('line-0\n');
    expect(summary!.length).toBeLessThan(13000);
    release();
  });

  it('uses bounded fallback output when a reader is absent or fails, and ignores empty output', () => {
    expect(
      captureTerminalDiagnostic({
        sessionId: 'missing',
        terminalId: '1',
        fallbackText: '',
        language: 'en',
      })
    ).toBeNull();
    const release = registerTerminalReader('failed', '1', () => {
      throw new Error('disposed');
    });
    const summary = captureTerminalDiagnostic({
      sessionId: 'failed',
      terminalId: '1',
      fallbackText: '\u001b[31mfailure\u001b[0m',
      language: 'en',
    });
    expect(summary).toContain('failure');
    expect(summary).not.toContain('\u001b');
    release();
  });
});

describe('assistant shell code actions', () => {
  it('requires explicit opt-in and a session for shell fences', () => {
    const { rerender } = render(
      <MarkdownRenderer content={'```bash\npwd\n```'} language="en" sessionId="task-1" />
    );
    expect(screen.queryByRole('button', { name: 'Run in terminal' })).toBeNull();
    rerender(
      <MarkdownRenderer
        content={'```python\nprint(1)\n```'}
        language="en"
        sessionId="task-1"
        onRunInTerminal={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'Run in terminal' })).toBeNull();
    rerender(
      <MarkdownRenderer content={'```sh\npwd\n```'} language="en" onRunInTerminal={vi.fn()} />
    );
    expect(screen.queryByRole('button', { name: 'Run in terminal' })).toBeNull();
  });

  it('passes the original multiline command and session without execution', () => {
    const onRunInTerminal = vi.fn();
    render(
      <MarkdownRenderer
        content={'```zsh\npwd\nprintf hello\n```'}
        language="en"
        sessionId="task-shell"
        onRunInTerminal={onRunInTerminal}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run in terminal' }));
    expect(onRunInTerminal).toHaveBeenCalledWith('pwd\nprintf hello', 'task-shell', 'zsh');
  });

  it('keeps incomplete streaming code disabled', async () => {
    await act(async () =>
      render(
        <MarkdownRenderer
          content={'```shell\necho pending'}
          language="en"
          sessionId="task-stream"
          isStreaming
          onRunInTerminal={vi.fn()}
        />
      )
    );
    expect(screen.getByRole('button', { name: 'Run in terminal' })).toBeDisabled();
  });
});

describe('terminal command delivery', () => {
  it('dispatches only scoped valid commands and rejects another session', () => {
    const listener = vi.fn();
    window.addEventListener(TERMINAL_COMMAND_EVENT, listener);
    expect(
      dispatchTerminalCommand({ sessionId: 'session-a', command: 'pwd', language: 'bash' })
    ).toBe(true);
    const detail = (listener.mock.calls[0][0] as CustomEvent<TerminalCommandDetail>).detail;
    expect(isTerminalCommandForSession(detail, 'session-a')).toBe(true);
    expect(isTerminalCommandForSession(detail, 'session-b')).toBe(false);
    expect(dispatchTerminalCommand({ sessionId: '', command: 'pwd' })).toBe(false);
    expect(dispatchTerminalCommand({ sessionId: 'session-a', command: ' \n' })).toBe(false);
    window.removeEventListener(TERMINAL_COMMAND_EVENT, listener);
  });

  it('prefills and focuses a multiline draft, then runs only on explicit submit', () => {
    const onTerminalCommand = vi.fn();
    render(
      <TerminalTab
        language="en"
        terminalLines={[]}
        terminalStatus="idle"
        onClearTerminal={vi.fn()}
        onRestartTerminal={vi.fn()}
        onTerminalCommand={onTerminalCommand}
        commandPrefill={{ requestId: 'prefill-1', command: 'pwd\nprintf hello' }}
      />
    );
    const input = screen.getByRole('textbox');
    expect(input).toHaveValue('pwd\nprintf hello');
    expect(input).toHaveFocus();
    expect(onTerminalCommand).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(onTerminalCommand).toHaveBeenCalledWith('pwd\nprintf hello');
  });
});

it('keeps the latest pending request scoped and consumes it once after terminal mount', async () => {
  const { consumePendingTerminalCommand } = await import('../../src/shared/events/workbenchEvents');
  dispatchTerminalCommand({ sessionId: 'queued-a', command: 'first' });
  dispatchTerminalCommand({ sessionId: 'queued-a', command: 'second' });
  dispatchTerminalCommand({ sessionId: 'queued-b', command: 'separate' });
  expect(consumePendingTerminalCommand('queued-a')?.command).toBe('second');
  expect(consumePendingTerminalCommand('queued-a')).toBeNull();
  expect(consumePendingTerminalCommand('queued-b')?.command).toBe('separate');
});

it('preserves a terminal draft and does not apply the same prefill twice', () => {
  const props = {
    language: 'en' as const,
    terminalLines: [],
    terminalStatus: 'idle' as const,
    onClearTerminal: vi.fn(),
    onRestartTerminal: vi.fn(),
    onTerminalCommand: vi.fn(),
  };
  const { rerender } = render(<TerminalTab {...props} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'existing draft' } });
  rerender(<TerminalTab {...props} commandPrefill={{ requestId: 'append-one', command: 'pwd' }} />);
  expect(screen.getByRole('textbox')).toHaveValue('existing draft\npwd');
  rerender(<TerminalTab {...props} commandPrefill={{ requestId: 'append-one', command: 'pwd' }} />);
  expect(screen.getByRole('textbox')).toHaveValue('existing draft\npwd');
  expect(props.onTerminalCommand).not.toHaveBeenCalled();
});

it('bounds very large diagnostics and contains embedded Markdown fences', () => {
  const summary = captureTerminalDiagnostic({
    sessionId: 'long-tail',
    terminalId: 'absent',
    fallbackText: 'x'.repeat(20000) + '\n```\nlatest failure',
    language: 'en',
  });
  expect(summary!.length).toBeLessThan(12100);
  expect(summary).toContain('````text');
  expect(summary).toContain('latest failure');
});

describe('assistant message boundary', () => {
  it('exposes terminal prefill for assistant messages and never user content', async () => {
    const message = {
      id: 'shell-message',
      role: 'user' as const,
      content: '```bash\npwd\n```',
      timestamp: new Date(),
    };
    const { rerender } = render(
      <MessageBubble message={message} language="en" sessionId="message-session" />
    );
    expect(screen.queryByRole('button', { name: 'Run in terminal' })).toBeNull();
    await act(async () =>
      rerender(
        <MessageBubble
          message={{ ...message, role: 'assistant' }}
          language="en"
          sessionId="message-session"
        />
      )
    );
    const listener = vi.fn();
    window.addEventListener(TERMINAL_COMMAND_EVENT, listener);
    fireEvent.click(screen.getByRole('button', { name: 'Run in terminal' }));
    expect((listener.mock.calls[0][0] as CustomEvent<TerminalCommandDetail>).detail).toMatchObject({
      sessionId: 'message-session',
      command: 'pwd',
    });
    window.removeEventListener(TERMINAL_COMMAND_EVENT, listener);
  });

  it('opts completed streamed assistant text into terminal prefill', async () => {
    await act(async () =>
      render(
        <StreamingText
          text={'```shell\npwd\n```'}
          isStreaming={false}
          language="en"
          sessionId="stream-session"
        />
      )
    );
    expect(screen.getByRole('button', { name: 'Run in terminal' })).toBeEnabled();
  });
});
