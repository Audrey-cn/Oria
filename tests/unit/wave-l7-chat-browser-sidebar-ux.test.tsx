import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PlanTabPanel } from '../../src/modules/oria-shell/components/PlanTabPanel';
import {
  composerErrorSettingsSection,
  formatOriaCoreComposerError,
} from '../../src/shared/lib/oria-core/composer-errors';
import { StatusNotice } from '../../src/widgets/composer/ui/StatusNotice';

describe('Wave L7-B recovery and review', () => {
  it('keeps model settings accessible when notices and queued turns are present', () => {
    const onOpenSettings = vi.fn();
    render(
      <StatusNotice
        agentStatus="error"
        language="en"
        turnControlNotice="Stopped the previous turn"
        queuedTurns={[{ id: 'turn-1', content: 'Queued message', attachmentPaths: [] }]}
        onOpenSettings={onOpenSettings}
      />
    );

    expect(screen.getByText('Model is not ready')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('makes Request changes primary once a revision note is entered', () => {
    render(
      <PlanTabPanel
        language="zh"
        steps={[{ id: '1', description: 'Review the plan', completed: false, inProgress: false }]}
        onProceed={vi.fn()}
        onRequestChanges={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: '批准执行' }).classList.contains('bg-accent')).toBe(
      true
    );
    fireEvent.click(screen.getByRole('button', { name: '批注此步 1' }));
    fireEvent.change(screen.getByPlaceholderText('输入你对这一步的修改意见…'), {
      target: { value: '补充验收步骤' },
    });
    const requestChanges = screen.getByRole('button', { name: '发送批注修改' });
    expect(requestChanges.classList.contains('bg-accent')).toBe(true);
    expect(requestChanges.classList.contains('text-accent-fg')).toBe(true);
    expect(screen.getByRole('button', { name: '批准执行' }).classList.contains('bg-accent')).toBe(
      false
    );
  });

  it.each([
    ['unauthorized', /模型设置/, 'models'],
    ['quota exceeded', /额度/, 'models'],
    ['rate limit', /稍后重试/, 'models'],
    ['permission denied', /权限/, 'models'],
    ['network', /网络/, 'general'],
  ] as const)('localizes %s and routes Settings appropriately', (raw, guidance, settings) => {
    const message = formatOriaCoreComposerError(raw, 'zh');
    expect(message).toMatch(guidance);
    expect(message.toLowerCase()).not.toContain(raw);
    expect(composerErrorSettingsSection(raw)).toBe(settings);
  });
});
