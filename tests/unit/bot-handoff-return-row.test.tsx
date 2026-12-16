// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BotHandoffNavigationContext } from '../../src/modules/bot-shell/components/BotHandoffNavigationContext';
import { BotHandoffReturnRow } from '../../src/modules/bot-shell/components/BotHandoffReturnRow';
import { buildHandoffReturnNotice, extractHandoffReturn } from '../../src/shared/lib/botHandoff';
import { userMessageDisplayText } from '../../src/shared/utils/userMessageDisplayText';

function notice(status: 'completed' | 'failed', language: 'zh' | 'en') {
  return buildHandoffReturnNotice({
    ref: { handoffId: 'h1', taskId: 't1', targetProfileId: 'dev', status },
    botName: 'Dev',
    title: 'Ship it',
    language,
  }).text;
}

describe('BotHandoffReturnRow', () => {
  it('renders a completed receipt and navigates with the parsed ref', () => {
    const open = vi.fn();
    const text = notice('completed', 'zh');
    render(
      <BotHandoffNavigationContext.Provider value={open}>
        <BotHandoffReturnRow
          handoff={extractHandoffReturn(text)!}
          label={userMessageDisplayText(text, '', 'zh')}
          language="zh"
        />
      </BotHandoffNavigationContext.Provider>
    );
    expect(screen.getByText('Dev 完成了你转交的任务：Ship it')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Oria handoff return');
    fireEvent.click(screen.getByRole('button', { name: /查看结果/ }));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 't1', targetProfileId: 'dev', status: 'completed' })
    );
  });

  it('renders the failed wording in English and without navigation hides the button', () => {
    const text = notice('failed', 'en');
    const { rerender } = render(
      <BotHandoffNavigationContext.Provider value={vi.fn()}>
        <BotHandoffReturnRow
          handoff={extractHandoffReturn(text)!}
          label={userMessageDisplayText(text, '', 'en')}
          language="en"
        />
      </BotHandoffNavigationContext.Provider>
    );
    expect(screen.getByRole('button', { name: /Not finished · See why/ })).toBeTruthy();
    rerender(<BotHandoffReturnRow handoff={extractHandoffReturn(text)!} label="x" language="en" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
