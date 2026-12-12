import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import type { BotStreamMotionState } from '../../src/modules/bot-shell/model/botMotion';
import { BotTurnProcessRow } from '../../src/modules/bot-shell/components/BotTurnProcessRow';
import { BotActivityPopover } from '../../src/modules/bot-shell/components/BotActivityPopover';
import { useSettledMotionState } from '../../src/modules/bot-shell/hooks/useSettledMotionState';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Bot turn process disclosure', () => {
  it('opens a tool failure by default and lets the user collapse it', () => {
    render(
      <BotTurnProcessRow
        language="en"
        message={{
          id: 'answer',
          role: 'assistant',
          text: 'Answer',
          reasoning: 'Check the configuration first.',
          toolSteps: [
            { id: 'read', name: 'read_file', status: 'complete', summary: 'Read settings.json' },
            {
              id: 'shell',
              name: 'terminal',
              status: 'error',
              summary: 'Command exited with code 1',
            },
            { id: 'find', name: 'web_search', status: 'running' },
          ],
        }}
      />
    );
    const toggle = screen.getByRole('button', { name: /Working on 3 steps/ });
    expect(toggle.querySelector('[data-oria-mascot]')?.getAttribute('data-oria-mascot-state')).toBe(
      'tool'
    );
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Check the configuration first.')).toBeTruthy();
    expect(screen.getByText('Read file')).toBeTruthy();
    expect(screen.getByText('Command exited with code 1')).toBeTruthy();
    expect(screen.getByText('Web search')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByText('Check the configuration first.')).toBeNull();
  });

  it('does not render a process disclosure for plain assistant prose', () => {
    const { container } = render(
      <BotTurnProcessRow
        language="zh"
        message={{
          id: 'plain',
          role: 'assistant',
          text: '你好',
          reasoning: '   ',
          toolSteps: [],
        }}
      />
    );
    expect(container.childElementCount).toBe(0);
  });
});

const ledgerTask = (overrides: Partial<BotTaskRecord> = {}): BotTaskRecord => ({
  id: 'background',
  botId: 'alpha',
  sessionId: 'session-a',
  title: 'Background research',
  prompt: 'Research the product',
  tier: 'long',
  backend: 'oriaCore',
  status: 'running',
  budget: { maxDurationMs: 60000, maxRetries: 1, checkpointIntervalMs: 10000 },
  createdAt: 1,
  updatedAt: 1,
  retryCount: 0,
  approvals: [],
  tokenUsage: { input: 0, output: 0, total: 0 },
  eventSeq: 0,
  ...overrides,
});

describe('Bot activity disclosure', () => {
  it('hides the empty control and sorts active work before recovered receipts', () => {
    const { rerender } = render(<BotActivityPopover language="en" />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(
      <BotActivityPopover
        language="en"
        tasks={[ledgerTask()]}
        delegations={[
          {
            id: 'recovered',
            sessionId: 'session-a',
            status: 'recovered',
            summary: 'Earlier delegation',
            result: 'Recovered result',
          },
        ]}
      />
    );
    const toggle = screen.getByRole('button', { name: /Activity/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    const dialog = screen.getByRole('dialog', { name: 'Activity' });
    const items = within(dialog).getAllByRole('listitem');
    expect(items[0].textContent).toContain('Background research');
    expect(items[1].textContent).toContain('Earlier delegation');
    const summary = within(items[1]).getByText('Earlier delegation');
    fireEvent.click(summary);
    expect(summary.closest('details')?.open).toBe(true);
    expect(within(items[1]).getByText('Recovered result')).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('closes on an outside pointer event and provides an explicit close button', () => {
    render(<BotActivityPopover language="zh" tasks={[ledgerTask()]} />);
    const toggle = screen.getByRole('button', { name: /活动/ });
    fireEvent.click(toggle);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: '关闭活动' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('settled Bot motion', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
    );
  });

  const mount = (state: BotStreamMotionState = 'thinking') =>
    renderHook(({ state, owner }) => useSettledMotionState(state, owner), {
      initialProps: { state, owner: 'session-a' },
    });

  it('holds the current visual for 420ms and applies only the latest requested state', () => {
    const { result, rerender } = mount();
    act(() => vi.advanceTimersByTime(100));
    rerender({ state: 'executing', owner: 'session-a' });
    act(() => vi.advanceTimersByTime(100));
    rerender({ state: 'searching', owner: 'session-a' });
    act(() => vi.advanceTimersByTime(219));
    expect(result.current).toBe('thinking');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe('searching');
    rerender({ state: 'inspecting', owner: 'session-a' });
    act(() => vi.advanceTimersByTime(419));
    expect(result.current).toBe('searching');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe('inspecting');
  });

  it.each(['idle', 'error', 'delivered'] as const)(
    'shows %s immediately and cancels pending work',
    (terminal) => {
      const { result, rerender } = mount();
      rerender({ state: 'executing', owner: 'session-a' });
      rerender({ state: terminal, owner: 'session-a' });
      expect(result.current).toBe(terminal);
      act(() => vi.advanceTimersByTime(1000));
      expect(result.current).toBe(terminal);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('resets immediately on session change and starts a new hold window', () => {
    const { result, rerender } = mount();
    rerender({ state: 'executing', owner: 'session-a' });
    rerender({ state: 'searching', owner: 'session-b' });
    expect(result.current).toBe('searching');
    rerender({ state: 'inspecting', owner: 'session-b' });
    act(() => vi.advanceTimersByTime(419));
    expect(result.current).toBe('searching');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe('inspecting');
  });

  it('bypasses the hold for reduced motion and cleans up timers on unmount', () => {
    const first = mount();
    first.rerender({ state: 'searching', owner: 'session-a' });
    expect(vi.getTimerCount()).toBe(1);
    first.unmount();
    expect(vi.getTimerCount()).toBe(0);
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
    );
    const second = mount();
    second.rerender({ state: 'searching', owner: 'session-a' });
    expect(second.result.current).toBe('searching');
    expect(vi.getTimerCount()).toBe(0);
  });
});
