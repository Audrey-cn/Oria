import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotApprovalCard } from '../../src/modules/bot-shell/components/BotInteractiveCards';
import { ApprovalCard } from '../../src/shared/ui/ApprovalCard';
import type { BotApprovalRequest } from '../../src/modules/bot-shell/model/botInteractiveCards';

const approval: BotApprovalRequest = {
  id: 'approval-l11',
  sessionId: 'session-l11',
  toolName: 'terminal',
  summary: 'pwd',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Wave L11 compact approvals', () => {
  it('submits always allow with one click', async () => {
    const onRespond = vi.fn(async () => ({ resolved: 1, approvalId: approval.id }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval: onRespond } });
    render(<BotApprovalCard language="zh" approval={approval} />);
    fireEvent.click(screen.getByRole('button', { name: '始终允许' }));
    expect(onRespond).toHaveBeenCalledExactlyOnceWith({
      sessionId: approval.sessionId,
      approvalId: approval.id,
      choice: 'always',
    });
    expect(screen.queryByText('确认始终允许')).not.toBeInTheDocument();
    expect(await screen.findByText('已始终允许')).toBeInTheDocument();
  });

  it('localizes the compact header and keeps shortcuts out of button contents', () => {
    const { container } = render(
      <ApprovalCard
        language="zh"
        title="Read/search is outside the workspace."
        command={'a'.repeat(200)}
        onDecision={vi.fn()}
      />
    );
    expect(screen.getByRole('heading')).toHaveTextContent('读取或搜索范围在工作区外。');
    expect(screen.queryByText('需要确认')).not.toBeInTheDocument();
    expect(container.querySelector('section')).toHaveClass('rounded-lg', 'p-3');
    expect(container.querySelector('[data-approval-command]')).toHaveClass('max-h-14');
    expect(container.querySelector('kbd')).toBeNull();
    expect(screen.getByRole('button', { name: '批准一次' })).toHaveAttribute(
      'title',
      '批准一次 (⌘/Ctrl ↵)'
    );
    expect(screen.getByRole('button', { name: '拒绝' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Escape'
    );
  });

  it.each([
    ['Read/search is outside the workspace.', '工作区外读取'],
    ['Execution policy requires approval for this file write.', '文件写入授权'],
    ['Execution policy requires approval for this command.', '终端命令授权'],
  ])('localizes receipt %s and preserves its full path in the tooltip', (reason, localized) => {
    const summary = `${reason} /opt/workspace/project/a/b`;
    render(<BotApprovalCard language="zh" approval={{ ...approval, summary }} settled />);
    expect(screen.getByRole('status')).toHaveTextContent(`${localized} …/a/b`);
    expect(screen.getByRole('status')).not.toHaveTextContent('/opt/workspace');
    expect(screen.getByRole('status')).toHaveAttribute('title', `terminal · ${summary}`);
  });

  it('keeps optional shared confirmation working', () => {
    const onConfirm = vi.fn();
    render(
      <ApprovalCard
        command="pwd"
        onDecision={vi.fn()}
        confirmation={{
          decision: 'always',
          description: 'Save rule',
          confirmLabel: 'Confirm rule',
          cancelLabel: 'Cancel',
          onConfirm,
          onCancel: vi.fn(),
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm rule' }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
