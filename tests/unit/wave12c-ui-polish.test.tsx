import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WorkspacePiPWidget } from '../../src/widgets/detail-panel/ui/WorkspacePiPWidget';
import { ApprovalCard } from '../../src/modules/oria-shell/components/ApprovalCard';
import { ApprovalPrompt } from '../../src/modules/oria-shell/components/ApprovalPrompt';
import type { OriaCoreApprovalView } from '../../src/modules/oria-shell/model/types';
import type { OriaCorePendingPrompt } from '../../src/modules/oria-shell/model/types';

const approval: OriaCoreApprovalView = {
  approvalId: 'a-1',
  status: 'pending',
  command: 'ls',
  description: 'Run ls',
  toolName: 'terminal',
  cwd: '/tmp',
  choices: ['once', 'always'],
  sessionId: 's-1',
  submittingChoice: null,
  error: undefined,
};

describe('Wave 12C: UI polish', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('PiP floats above docked overview (z-40) and exposes its z contract', () => {
    const { container } = render(
      <WorkspacePiPWidget
        active
        source="browser"
        targetLabel="example.com"
        isRightPanelExpanded={false}
        onExpand={vi.fn()}
        onTakeOver={vi.fn()}
        onEmergencyStop={vi.fn()}
        language="en"
      />
    );
    const frame = container.querySelector('[data-pip-z]') as HTMLElement;
    expect(frame.getAttribute('data-pip-z')).toBe('40');
    expect(frame.style.zIndex).toBe('40');
    expect(frame.classList.contains('top-14')).toBe(true);
    expect(frame.classList.contains('right-6')).toBe(true);
  });

  it('PiP restores a persisted drag offset and double-click resets it', () => {
    window.sessionStorage.setItem('newcc:pip-offset:v2', JSON.stringify({ x: -40, y: 20 }));
    const { container } = render(
      <WorkspacePiPWidget
        active
        source="browser"
        targetLabel="example.com"
        isRightPanelExpanded={false}
        onExpand={vi.fn()}
        onTakeOver={vi.fn()}
        onEmergencyStop={vi.fn()}
        language="en"
      />
    );
    const frame = container.querySelector('[data-pip-z]') as HTMLElement;
    expect(frame.style.transform).toBe('translate(-40px, 20px)');
    fireEvent.doubleClick(frame);
    expect(frame.style.transform).toBe('translate(0px)');
    expect(window.sessionStorage.getItem('oria:pip-offset:v2')).toBe('{"x":0,"y":0}');
  });

  it('approval queue badge and approve-all sit inline above the card (no absolute overlap)', () => {
    const { container } = render(
      <ApprovalCard
        approval={approval}
        onRespond={vi.fn().mockResolvedValue(undefined)}
        queueIndex={1}
        queueTotal={3}
        onApproveAll={vi.fn().mockResolvedValue(undefined)}
        language="zh"
      />
    );
    expect(screen.getByText('1 / 3')).toBeTruthy();
    expect(container.querySelector('.absolute.-top-6')).toBeNull();
    const approveAll = screen.getByRole('button', { name: /全部批准 \(3\)/ });
    expect(approveAll.className).toContain('rounded-full');
    expect(approveAll.className).not.toContain('w-full');
  });

  it('clarify prompt separates choices from the submit row', () => {
    const prompt = {
      kind: 'clarify',
      requestId: 'r-1',
      payload: { question: 'Pick', choices: ['A', 'B'] },
    } as unknown as OriaCorePendingPrompt;
    const { container } = render(
      <ApprovalPrompt prompt={prompt} language="en" onRespond={vi.fn()} />
    );
    const form = container.querySelector('form') as HTMLFormElement;
    expect(form.className).toContain('border-t');
  });

  it('clarify prompt without choices keeps the compact form', () => {
    const prompt = {
      kind: 'clarify',
      requestId: 'r-2',
      payload: { question: 'Name?' },
    } as unknown as OriaCorePendingPrompt;
    const { container } = render(
      <ApprovalPrompt prompt={prompt} language="en" onRespond={vi.fn()} />
    );
    const form = container.querySelector('form') as HTMLFormElement;
    expect(form.className).not.toContain('border-t');
  });
});
