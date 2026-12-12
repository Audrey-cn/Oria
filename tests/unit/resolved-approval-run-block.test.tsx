import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunBlock as RunBlockData } from '../../src/entities/run';
import { RunBlock } from '../../src/modules/chat-shell/components/RunBlock';
import { ApprovalCard } from '../../src/modules/oria-shell/components/ApprovalCard';
import { useAppStore } from '../../src/stores/useAppStore';

function approval(overrides: Partial<RunBlockData> = {}): RunBlockData {
  return {
    id: 'approval:receipt-1',
    kind: 'approval',
    status: 'complete',
    title: 'Approval resolved',
    titleKey: 'approval.complete',
    input: {
      approvalId: 'internal-approval-secret',
      choices: ['once', 'session', 'always', 'deny'],
      command: 'pwd; ls -la /workspace',
      cwd: '/workspace',
      choice: 'always',
    },
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  useAppStore.setState((state) => ({
    settings: { ...state.settings, threadDetailLevel: 'normal' },
  }));
});
afterEach(cleanup);

describe('resolved approval RunBlock', () => {
  it('starts folded even when the parent and full detail preference request expansion', () => {
    useAppStore.setState((state) => ({
      settings: { ...state.settings, threadDetailLevel: 'full' },
    }));
    const view = render(<RunBlock block={approval()} language="zh" expanded />);

    const receipt = screen.getByRole('button', { name: '展开' });
    expect(receipt).toHaveAttribute('aria-expanded', 'false');
    expect(receipt.textContent).toContain('已始终允许');
    expect(receipt.textContent).toContain('pwd; ls -la /workspace');
    expect(screen.queryByRole('region', { name: '确认详情' })).toBeNull();
    expect(view.container.textContent).not.toMatch(/Approval Id|Choices|internal-approval-secret/);
  });

  it('never renders raw metadata from input, summaries, details or output after expansion', () => {
    const raw = 'Approval Id: internal-approval-secret; Choices: [once,session,always,deny]';
    const view = render(
      <RunBlock
        block={approval({ summary: raw, detail: raw, result: raw, error: raw })}
        language="en"
        expanded
      />
    );
    expect(view.container.textContent).not.toContain(raw);
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    const details = screen.getByRole('region', { name: 'Approval details' });
    expect(details).toHaveTextContent('pwd; ls -la /workspace');
    expect(details).toHaveTextContent('/workspace');
    expect(details).toHaveTextContent('Always allowed');
    expect(view.container.textContent).not.toMatch(
      /Approval Id|Choices|internal-approval-secret|\[once/
    );
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('preserves explicit expansion through parent rerenders and remounts of the same approval', () => {
    const block = approval();
    const view = render(<RunBlock block={block} language="en" expanded />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    view.rerender(<RunBlock block={{ ...block }} language="en" expanded={false} />);
    expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    view.rerender(<RunBlock block={{ ...block }} language="en" expanded />);
    expect(screen.getByRole('region', { name: 'Approval details' })).toBeInTheDocument();
    view.unmount();
    const refreshed = render(<RunBlock block={{ ...block }} language="en" expanded={false} />);
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    refreshed.unmount();
    render(<RunBlock block={{ ...block }} language="en" expanded />);
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it('keeps an untouched receipt folded after a refresh and isolates other approvals', () => {
    const view = render(<RunBlock block={approval()} language="en" expanded />);
    view.unmount();
    const refreshed = render(<RunBlock block={approval()} language="en" expanded />);
    expect(screen.getByRole('button', { name: 'Expand' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    refreshed.rerender(
      <RunBlock block={approval({ id: 'approval:receipt-2' })} language="en" expanded />
    );
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it('falls back to a sanitized receipt when a parent supplies an empty approval collection', () => {
    render(<RunBlock block={approval()} language="en" expanded approvalContent={[]} />);
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveTextContent('Always allowed');
  });

  it('folds a new pending cycle even when the same approval had an explicitly opened receipt', () => {
    const view = render(<RunBlock block={approval()} language="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    view.rerender(
      <RunBlock
        block={approval({ status: 'running', titleKey: 'approval.running' })}
        language="en"
        isPendingApproval
      />
    );
    view.rerender(<RunBlock block={approval()} language="en" expanded />);
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it.each([
    ['once', 'Allowed once'],
    ['session', 'Allowed for session'],
    ['always', 'Always allowed'],
    ['deny', 'Denied'],
    ['allow-once', 'Allowed once'],
    ['allow-session', 'Allowed for session'],
    ['allow-always', 'Always allowed'],
    ['approved_once', 'Allowed once'],
    ['approved_session', 'Allowed for session'],
    ['approved_always', 'Always allowed'],
    ['denied', 'Denied'],
  ])('summarizes the explicit %s decision without exposing its payload', (choice, label) => {
    render(
      <RunBlock block={approval({ input: { command: 'pwd', decision: choice } })} language="en" />
    );
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveTextContent(label);
  });

  it('reads only known command, path and decision fields from structured output', () => {
    const view = render(
      <RunBlock
        block={approval({
          input: undefined,
          result: JSON.stringify({
            choice: 'deny',
            command: 'rm scratch.txt',
            path: 'scratch.txt',
            approvalId: 'private-output-id',
            choices: ['once', 'deny'],
          }),
        })}
        language="en"
      />
    );
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveTextContent('Denied');
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(screen.getByRole('region', { name: 'Approval details' })).toHaveTextContent(
      'rm scratch.txt'
    );
    expect(view.container.textContent).not.toMatch(/private-output-id|choices|approvalId|\["once"/);
  });

  it('retains the requested path and a neutral decision when the archived event lost its choice', () => {
    render(
      <RunBlock
        block={approval({
          input: { path: 'app/src/demo.ts', toolName: 'filesystem.write' },
          summary: 'User approved filesystem.write.',
        })}
        language="en"
      />
    );
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveTextContent('Resolved');
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveTextContent('app/src/demo.ts');
    expect(screen.queryByText('Always allowed')).toBeNull();
  });

  it('uses a terminal event key even when its snapshot status is still running', () => {
    render(
      <RunBlock
        block={approval({
          status: 'running',
          titleKey: 'approval.complete',
          input: { command: 'pwd' },
        })}
        language="en"
        isPendingApproval={false}
        expanded
      />
    );
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveTextContent('Resolved');
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.queryByText('Running')).toBeNull();
  });

  it('keeps live approvals pending when MessageRows passes its tool-only pending flag as false', () => {
    render(
      <RunBlock
        block={approval({
          status: 'running',
          titleKey: 'approval.running',
          input: { command: 'pwd' },
        })}
        language="en"
        isPendingApproval={false}
      />
    );
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.queryByText('Resolved')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Approval details' })).toBeNull();
  });

  it('folds a pending approval when resolution arrives despite the parent staying expanded', () => {
    const pending = approval({
      status: 'running',
      titleKey: 'approval.running',
      input: { command: 'pwd' },
    });
    const view = render(<RunBlock block={pending} language="en" isPendingApproval expanded />);
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeInTheDocument();
    view.rerender(
      <RunBlock
        block={{
          ...pending,
          status: 'complete',
          titleKey: 'approval.complete',
          result: 'approved',
        }}
        language="en"
        isPendingApproval={false}
        expanded
      />
    );
    expect(screen.getByRole('button', { name: 'Expand' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it('uses the authoritative Hermes card once and keeps pending approval controls visible', () => {
    const onRespond = vi.fn(async () => undefined);
    const base = {
      approvalId: 'receipt-1',
      sessionId: 'session-1',
      command: 'pwd; ls -la /workspace',
      description: 'Read the workspace',
      choices: ['once', 'session', 'always', 'deny'] as const,
      createdAt: 1,
      expiresAt: 2,
      toolName: 'terminal',
    };
    const view = render(
      <RunBlock
        block={approval({ status: 'running', titleKey: 'approval.running' })}
        language="en"
        isPendingApproval={false}
        expanded={false}
        approvalContent={
          <ApprovalCard
            approval={{ ...base, choices: [...base.choices], status: 'pending' }}
            onRespond={onRespond}
          />
        }
      />
    );
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeVisible();
    expect(view.container.textContent).not.toMatch(/Approval Id|Choices|internal-approval-secret/);
    view.rerender(
      <RunBlock
        block={approval()}
        language="en"
        expanded
        approvalContent={
          <ApprovalCard
            approval={{ ...base, choices: [...base.choices], status: 'approved_always' }}
            onRespond={onRespond}
          />
        }
      />
    );
    expect(screen.getAllByText(/Always allowed/)).toHaveLength(1);
    expect(screen.getAllByText(/pwd; ls -la \/workspace/)).toHaveLength(1);
    expect(screen.queryByText('Approval resolved')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(view.container.textContent).not.toMatch(/Approval Id|Choices|internal-approval-secret/);
  });
});
