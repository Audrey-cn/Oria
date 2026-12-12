import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexHeader } from '../../src/widgets/codex-shell/ui/CodexHeader';

vi.mock('../../src/shared/hooks', () => ({
  useInbox: () => ({ items: [], unreadCount: 0 }),
}));

vi.mock('../../src/entities/thread-runtime', () => ({
  selectThreadGoal: () => null,
  useThreadRuntimeSnapshot: () => null,
}));

const messages = [
  { id: 'message-1', role: 'user' as const, content: 'Hello', timestamp: new Date(0) },
];

const baseProps: ComponentProps<typeof CodexHeader> = {
  title: 'New thread',
  language: 'en',
  activityCount: 0,
  activityStatus: 'idle',
  isWorkspaceOpen: false,
  isProgressOpen: false,
  activeView: null,
  isSidebarOpen: true,
  threadId: '',
  onToggleSidebar: () => undefined,
};

afterEach(cleanup);

describe('CodexHeader workspace capability', () => {
  it('keeps the visible strict-mode badge free of native tooltips', () => {
    render(<CodexHeader {...baseProps} strictMode />);
    expect(screen.getByText('Strict').hasAttribute('title')).toBe(false);
  });

  it.each([false, true])(
    'hides the right-panel toggle when unavailable in floating mode = %s',
    (floatingWindowHeader) => {
      render(
        <CodexHeader
          {...baseProps}
          floatingWindowHeader={floatingWindowHeader}
          capabilities={{ progress: true, workspace: false, goal: false }}
          onToggleWorkspace={vi.fn()}
        />
      );
      expect(screen.queryByRole('button', { name: 'Open right panel' })).toBeNull();
      expect(document.querySelector('[data-shell-toggle-right-panel]')).toBeNull();
    }
  );

  it.each([false, true])(
    'keeps the available right-panel toggle working in floating mode = %s',
    (floatingWindowHeader) => {
      const onToggleWorkspace = vi.fn();
      render(
        <CodexHeader
          {...baseProps}
          floatingWindowHeader={floatingWindowHeader}
          capabilities={{ progress: true, workspace: true, goal: false }}
          onToggleWorkspace={onToggleWorkspace}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Open right panel' }));
      expect(onToggleWorkspace).toHaveBeenCalledOnce();
    }
  );
});

describe('CodexHeader conversation title availability', () => {
  it.each([
    { name: 'default empty', threadId: '', messages: undefined },
    { name: 'empty persisted session', threadId: 'empty-session', messages: [] },
    { name: 'new conversation draft', threadId: '', messages: [] },
    { name: 'draft submission before a session exists', threadId: '', messages },
  ])('renders a static title for $name', (state) => {
    const { container } = render(<CodexHeader {...baseProps} {...state} />);

    const title = screen.getByText('New thread');
    expect(title.closest('button')).toBeNull();
    expect(container.querySelector('[data-shell-header-title] .lucide-chevron-down')).toBeNull();
    expect(container.querySelector('button[aria-haspopup="menu"]')).toBeNull();
    fireEvent.click(title);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByText('Copy title')).toBeNull();
    expect(screen.queryByText('Copy thread ID')).toBeNull();
    expect(screen.queryByText('Copy content')).toBeNull();
  });

  it.each(['en', 'zh'] as const)(
    'does not expose registry menu actions on an empty %s conversation',
    (language) => {
      const title = language === 'zh' ? '新对话' : 'New thread';
      const { container } = render(
        <CodexHeader
          {...baseProps}
          language={language}
          title={title}
          titleMenuGroups={[
            { id: 'copy', items: [{ id: 'copy-title', label: 'Copy title', onSelect: vi.fn() }] },
          ]}
        />
      );

      expect(screen.getByText(title).closest('button')).toBeNull();
      expect(container.querySelector('button[aria-haspopup="menu"]')).toBeNull();
      fireEvent.click(screen.getByText(title));
      expect(screen.queryByRole('menu')).toBeNull();
    }
  );

  it.each(['active-session', 'historical-session'])(
    'offers the supplied Rename action without a default Copy submenu for %s with messages',
    (threadId) => {
      const onRename = vi.fn();
      render(
        <CodexHeader {...baseProps} threadId={threadId} messages={messages} onRename={onRename} />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Title menu' }));
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Rename']);
      expect(screen.queryByRole('menuitem', { name: 'Copy' })).toBeNull();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
      expect(onRename).toHaveBeenCalledOnce();
      expect(screen.queryByRole('menu')).toBeNull();
    }
  );

  it('closes an open conversation menu when returning to an empty draft', () => {
    const { rerender } = render(
      <CodexHeader {...baseProps} threadId="existing-session" messages={messages} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Title menu' }));
    expect(screen.getByRole('menu')).toBeDefined();

    rerender(<CodexHeader {...baseProps} />);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Title menu' })).toBeNull();
    expect(screen.getByText('New thread').closest('button')).toBeNull();

    rerender(<CodexHeader {...baseProps} threadId="existing-session" messages={messages} />);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('CodexHeader running processes', () => {
  it('opens the terminal from a compact pill only while processes run', () => {
    const onOpenRunningProcesses = vi.fn();
    const { rerender, container } = render(
      <CodexHeader
        {...baseProps}
        language="zh"
        runningProcessCount={2}
        onOpenRunningProcesses={onOpenRunningProcesses}
        onToggleProgress={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '2 个运行中' }));
    expect(onOpenRunningProcesses).toHaveBeenCalledOnce();
    expect(container.querySelector('[data-shell-toggle-progress]')).toBeNull();
    rerender(
      <CodexHeader
        {...baseProps}
        runningProcessCount={0}
        onOpenRunningProcesses={onOpenRunningProcesses}
      />
    );
    expect(container.querySelector('[data-running-process-pill]')).toBeNull();
  });
});
