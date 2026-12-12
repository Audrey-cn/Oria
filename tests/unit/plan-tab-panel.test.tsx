import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PlanTabPanel } from '../../src/modules/oria-shell/components/PlanTabPanel';

describe('PlanTabPanel approval & inline feedback gate', () => {
  const steps = [
    { id: '1', description: 'Inspect auth middleware', completed: true, inProgress: false },
    { id: '2', description: 'Patch token refresh race', completed: false, inProgress: false },
  ];

  it('supports inline step comment feedback and Proceed approval action', async () => {
    const onProceed = vi.fn();
    const onRequestChanges = vi.fn();
    render(
      <PlanTabPanel
        language="zh"
        steps={steps}
        onProceed={onProceed}
        onRequestChanges={onRequestChanges}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '批注此步 2' }));
    fireEvent.change(screen.getByPlaceholderText('输入你对这一步的修改意见…'), {
      target: { value: '顺便补一个并发单测' },
    });
    fireEvent.click(screen.getByRole('button', { name: '发送批注修改' }));

    expect(onRequestChanges).toHaveBeenCalledTimes(1);
    expect(onRequestChanges.mock.calls[0][0]).toContain('步骤 2 (Patch token refresh race)');
    expect(onRequestChanges.mock.calls[0][0]).toContain('顺便补一个并发单测');
    expect(await screen.findByText('已发送批注反馈')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '批准执行' }));
    expect(await screen.findByText('已发送执行指令')).toBeTruthy();
    expect(onProceed).toHaveBeenCalledTimes(1);
  });

  it('honestly labels draft mode and retains step comments without falsely claiming execution started', async () => {
    const onProceed = vi.fn();
    const onRequestChanges = vi.fn();
    render(
      <PlanTabPanel
        language="zh"
        steps={steps}
        dispatchMode="draft"
        onProceed={onProceed}
        onRequestChanges={onRequestChanges}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '批注此步 2' }));
    fireEvent.change(screen.getByPlaceholderText('输入你对这一步的修改意见…'), {
      target: { value: '保留未发送批注' },
    });
    fireEvent.click(screen.getByRole('button', { name: '将批注填入输入框' }));

    expect(onRequestChanges).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('批注已填入输入框，请按发送')).toBeTruthy();
    // Comments stay visible in draft mode instead of being silently wiped
    expect(screen.getByText('保留未发送批注')).toBeTruthy();
  });
});
