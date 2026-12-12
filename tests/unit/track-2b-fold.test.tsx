import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useTurnQuietWait } from '../../src/shared/ui/TurnProcessFold';
import { BotTurnProcessRow } from '../../src/modules/bot-shell/components/BotTurnProcessRow';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it('waits two seconds after each activity before showing an unnamed wait', () => {
  vi.useFakeTimers();
  function Wait({ activity }: { activity: number }) {
    return <span>{useTurnQuietWait(true, activity) ? 'Thinking' : 'Quiet'}</span>;
  }
  const { rerender } = render(<Wait activity={1} />);
  act(() => vi.advanceTimersByTime(1900));
  expect(screen.getByText('Quiet')).toBeTruthy();
  rerender(<Wait activity={2} />);
  act(() => vi.advanceTimersByTime(1999));
  expect(screen.getByText('Quiet')).toBeTruthy();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByText('Thinking')).toBeTruthy();
});
it('keeps failed tools visible when the process is collapsed', () => {
  render(
    <BotTurnProcessRow
      language="en"
      message={{
        id: 'a',
        role: 'assistant',
        text: 'Done',
        reasoning: 'Reason',
        toolSteps: [
          { id: '1', name: 'terminal', status: 'error', summary: 'Command failed' },
          { id: '2', name: 'read_file', status: 'complete' },
        ],
      }}
    />
  );
  const toggle = screen.getByRole('button');
  fireEvent.click(toggle);
  expect(screen.getByText('Command failed')).toBeTruthy();
});

it('does not collapse a workbench process that requires attention', async () => {
  const { OriaCoreTurnProcessBlock } =
    await import('../../src/modules/chat-shell/components/OriaCoreTurnProcessBlock');
  const { container } = render(
    <OriaCoreTurnProcessBlock toolCount={1} language="en" forceOpen>
      <span>Approval required</span>
    </OriaCoreTurnProcessBlock>
  );
  const summary = container.querySelector('summary')!;
  expect(container.querySelector('details')?.open).toBe(true);
  fireEvent.click(summary);
  expect(container.querySelector('details')?.open).toBe(true);
  expect(screen.getByText('Approval required')).toBeTruthy();
});

it('does not flash the bot thinking line during a short quiet gap', () => {
  vi.useFakeTimers();
  render(
    <BotTurnProcessRow
      language="en"
      running
      message={{ id: 'quiet', role: 'assistant', text: '' }}
    />
  );
  expect(screen.queryByText('Thinking…')).toBeNull();
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByText('Thinking…')).toBeTruthy();
});
