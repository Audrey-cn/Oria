import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexRunLogModal } from '../../src/widgets/codex-shell/ui/CodexRunLogModal';

const digest = {
  tone: 'idle' as const,
  title: 'Idle',
  highlights: [],
  hiddenCount: 0,
  hasActivity: false,
  hasActionRequired: false,
};
afterEach(cleanup);

describe('Workbench full run log modal', () => {
  it('keeps earlier tool history and event details available without mounting a radar', () => {
    const onClose = vi.fn();
    const { container, rerender } = render(
      <CodexRunLogModal
        isOpen
        onClose={onClose}
        language="en"
        sessionId="s"
        statusDigest={digest}
        runEvents={[
          {
            id: 'earlier',
            sessionId: 's',
            kind: 'tool',
            title: 'Earlier task',
            status: 'complete',
            timestamp: new Date(0),
            detail: 'Retained output',
          },
          {
            id: 'live',
            sessionId: 's',
            kind: 'tool',
            title: 'Live task',
            status: 'running',
            timestamp: new Date(1),
          },
        ]}
      />
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.querySelectorAll('[data-status-inspector-activity-row]')).toHaveLength(2);
    expect(container.querySelector('[data-progress-dock]')).toBeNull();
    fireEvent.click(document.querySelector('[data-status-inspector-activity-row="earlier"]')!);
    expect(screen.getAllByText('Retained output').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Back to summary' }));
    expect(document.querySelector('[data-status-inspector-activity-row="live"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Close run log/ }));
    expect(onClose).toHaveBeenCalledOnce();
    rerender(
      <CodexRunLogModal
        isOpen
        onClose={onClose}
        language="en"
        sessionId="other"
        statusDigest={digest}
        runEvents={[]}
      />
    );
    expect(screen.queryByText('Retained output')).toBeNull();
    expect(document.querySelectorAll('[data-status-inspector-activity-row]')).toHaveLength(1);
  });
});
