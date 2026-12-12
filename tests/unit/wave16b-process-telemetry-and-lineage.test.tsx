import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BotLineageBar } from '../../src/modules/bot-shell/components/BotLineageBar';
import {
  BotTurnProcessRow,
  formatProcessDuration,
} from '../../src/modules/bot-shell/components/BotTurnProcessRow';
import type { BotMessage } from '../../src/modules/bot-shell/model/types';

describe('Wave 16B: TurnProcess telemetry & Subagent LineageBar', () => {
  it('formats durations cleanly across ms, seconds, and minutes', () => {
    expect(formatProcessDuration(420)).toBe('420ms');
    expect(formatProcessDuration(2350)).toBe('2.4s');
    expect(formatProcessDuration(60_000)).toBe('1m');
    expect(formatProcessDuration(75_000)).toBe('1m 15s');
  });

  it('shows running pulse state, total duration, and per-step duration inside BotTurnProcessRow', () => {
    const message: BotMessage = {
      id: 'm1',
      role: 'assistant',
      text: 'Done',
      reasoning: 'Checking repository status first.',
      toolSteps: [
        {
          id: 't1',
          name: 'read_file',
          status: 'complete',
          summary: 'package.json',
          durationMs: 320,
        } as BotMessage['toolSteps'] extends Array<infer T> ? T : never,
        {
          id: 't2',
          name: 'terminal',
          status: 'running',
          summary: 'vitest',
          startedAt: 1000,
          completedAt: 2400,
        } as BotMessage['toolSteps'] extends Array<infer T> ? T : never,
      ],
    };

    const { container } = render(<BotTurnProcessRow message={message} language="zh" />);
    const root = container.querySelector('[data-bot-turn-process]');
    expect(root?.getAttribute('data-bot-turn-process-state')).toBe('running');
    expect(
      screen.getByRole('button', { name: '正在处理 2 步 · 1.7s', expanded: true })
    ).toBeTruthy();
    const durations = Array.from(container.querySelectorAll('[data-tool-duration]')).map(
      (el) => el.textContent
    );
    expect(durations).toEqual(['320ms', '1.4s']);
  });

  it('surfaces error count pill when a tool step fails', () => {
    const message: BotMessage = {
      id: 'm2',
      role: 'assistant',
      text: 'Encountered an error.',
      toolSteps: [{ id: 't1', name: 'exec_command', status: 'error', summary: 'exit 1' }],
    };

    const { container, rerender } = render(
      <BotTurnProcessRow message={message} language="en" durationMs={850} />
    );
    const root = container.querySelector('[data-bot-turn-process]');
    expect(root?.getAttribute('data-bot-turn-process-state')).toBe('error');
    const meta = container.querySelector('[data-bot-turn-process-meta]')?.textContent;
    expect(meta).toContain('1 failed');
    expect(screen.getByRole('button', { name: /Completed 1 step · 850ms/ })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('exit 1');
    fireEvent.click(screen.getByRole('button', { expanded: true }));
    expect(screen.queryByRole('list', { name: 'Tool calls' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('exit 1');

    rerender(<BotTurnProcessRow message={message} language="en" showReasoning={false} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('exit 1');
  });

  it('renders bilingual BotLineageBar with return-to-parent and dismiss callbacks', () => {
    const onReturn = vi.fn();
    const onDismiss = vi.fn();
    const { rerender, container } = render(
      <BotLineageBar
        parentBot={{ id: 'default', name: 'Chief' }}
        currentBotName="research-partner"
        currentRunning
        language="zh"
        onReturnToParent={onReturn}
        onDismiss={onDismiss}
      />
    );

    expect(container.querySelector('[data-bot-lineage-bar]')).toBeTruthy();
    expect(
      container.querySelector('[data-lineage-running]')?.getAttribute('data-lineage-running')
    ).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: '返回 Chief' }));
    expect(onReturn).toHaveBeenCalledWith('default');

    fireEvent.click(screen.getByRole('button', { name: '关闭来源条' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    rerender(
      <BotLineageBar
        parentBot={{ id: 'default', name: 'Chief' }}
        currentBotName="research-partner"
        currentRunning={false}
        language="en"
        onReturnToParent={onReturn}
      />
    );
    expect(screen.getByRole('button', { name: 'Back to Chief' })).toBeTruthy();
  });
});
