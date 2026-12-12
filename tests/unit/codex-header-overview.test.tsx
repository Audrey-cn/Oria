import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatShellHeaderLayer } from '../../src/modules/chat-shell/components/ChatShellHeaderLayer';
import { SessionOverviewPopover } from '../../src/modules/oria-shell/components/SessionOverviewPopover';

vi.mock('../../src/shared/hooks', () => ({ useInbox: () => ({ items: [], unreadCount: 0 }) }));
vi.mock('../../src/entities/thread-runtime', () => ({
  selectThreadGoal: () => null,
  useThreadRuntimeSnapshot: () => null,
}));
afterEach(cleanup);

it.each([false, true])('passes Overview through the header layer with inFlow=%s', (inFlow) => {
  const onOpenTool = vi.fn();
  const { container } = render(
    <ChatShellHeaderLayer
      title="Conversation"
      language="en"
      activityCount={0}
      activityStatus="idle"
      isWorkspaceOpen={false}
      isProgressOpen={false}
      summaryDisplayMode="overlay"
      activeView={null}
      isSidebarOpen
      threadId="s"
      messages={[]}
      rightSurfaceMounted={false}
      rightWorkspaceWidth={600}
      transitionMs={260}
      transitionEasing="ease"
      inFlow={inFlow}
      floatingWindowHeader={inFlow}
      onToggleSidebar={vi.fn()}
      headerActions={[
        {
          actionId: 'thread-panel-toggles',
          align: 'end',
          order: 300,
          slotPosition: 'right',
          render: () => (
            <button type="button" data-shell-toggle-right-panel aria-label="Right Panel" />
          ),
        },
      ]}
      sessionOverview={
        <SessionOverviewPopover
          sessionId="s"
          language="en"
          subagents={[]}
          processes={[]}
          artifacts={[]}
          onOpenTool={onOpenTool}
          onOpenProcess={vi.fn()}
          onOpenSubagent={vi.fn()}
          onOpenArtifact={vi.fn()}
        />
      }
    />
  );
  const overviewTrigger = container.querySelector('[data-session-overview-trigger]')!;
  const rightPanelToggle = container.querySelector('[data-shell-toggle-right-panel]')!;
  expect(container.querySelectorAll('[data-session-overview-trigger]')).toHaveLength(1);
  expect(overviewTrigger.textContent).toBe('');
  expect(
    Boolean(
      overviewTrigger.compareDocumentPosition(rightPanelToggle) & Node.DOCUMENT_POSITION_FOLLOWING
    )
  ).toBe(true);
  const header = overviewTrigger.closest('header');
  expect(header).not.toBeNull();
  const columnsBefore = header!.style.gridTemplateColumns;
  fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
  expect(header!.style.gridTemplateColumns).toBe(columnsBefore);
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Browser' }));
  expect(onOpenTool).toHaveBeenCalledWith('browser');
  expect(screen.queryByRole('dialog')).toBeNull();
});
