import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BotTaskRecoveryCard } from '../../src/modules/bot-shell/components/BotInteractiveCards';
import { BotReasoningChoice } from '../../src/modules/bot-shell/components/BotReasoningChoice';
import { BotActivityPopover } from '../../src/modules/bot-shell/components/BotActivityPopover';
import {
  emptyBotInteractiveRuntime,
  reduceBotInteractiveEvent,
} from '../../src/modules/bot-shell/model/botInteractiveCards';

afterEach(cleanup);

const failure =
  "Error invoking remote method 'oria-engine:configure-profile': Error: ENOENT: /Users/example/settings.json";

it('localizes an automatic thinking effort save failure and keeps retry available', async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error(failure)).mockResolvedValue(undefined);
  const choice = (model: string, reasoningEfforts: ('medium' | 'high')[]) => (
    <BotReasoningChoice
      model={{ provider: 'local', model, reasoningEfforts }}
      language="zh"
      confirmed="high"
      disabled={false}
      save={save}
    />
  );
  const view = render(choice('first', ['medium', 'high']));
  view.rerender(choice('second', ['medium']));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toMatch(/文件/);
  expect(view.container.innerHTML).not.toMatch(/private|ENOENT|oria-engine/);
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(save.mock.calls).toEqual([['medium'], ['medium']]);
});

it('formats only failed delegation results and keeps successful Markdown and business reasons', () => {
  const state = reduceBotInteractiveEvent(emptyBotInteractiveRuntime(), 's', 'subagent.complete', {
    delegation_id: 'batch',
    subagent_id: 'child',
    status: 'failed',
    error: failure,
    goal: 'Check the settings',
  });
  const task = state.tasks[0].value;
  const business = 'The document has changed. Reopen it to continue.';
  const view = render(
    <BotTaskRecoveryCard
      language="en"
      cards={[]}
      onOpenBot={vi.fn()}
      task={{
        ...task,
        items: [
          ...task.items!,
          { id: 'b', title: 'Review', status: 'failed', result: business },
          {
            id: 'c',
            title: 'Report',
            status: 'recovered',
            result: '**Saved** /Users/alice/log.txt',
          },
        ],
      }}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: /Details/ }));
  expect(view.container.innerHTML).not.toMatch(/private|ENOENT|oria-engine/);
  expect(screen.getByText(/file.*try again/i)).toBeTruthy();
  expect(screen.getByText(business)).toBeTruthy();
  expect(view.container.querySelector('strong')?.textContent).toBe('Saved');
  expect(view.container.textContent).toContain('/Users/alice/log.txt');
  expect(task.result).toBe(failure);
  view.unmount();
  render(<BotActivityPopover language="en" delegations={[task]} />);
  fireEvent.click(screen.getByRole('button', { name: /Activity/ }));
  const dialog = screen.getByRole('dialog');
  expect(dialog.innerHTML).not.toMatch(/private|ENOENT|oria-engine/);
  expect(dialog.textContent).toMatch(/file.*try again/i);
});
