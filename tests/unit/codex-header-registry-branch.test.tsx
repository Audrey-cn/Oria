import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Copy, Pin } from 'lucide-react';
import { CodexHeader } from '../../src/widgets/codex-shell/ui/CodexHeader';
import type { ThreadHeaderMenuGroupDef } from '../../src/widgets/codex-shell/model/thread-header-registry';
import type { RendererThreadSnapshot } from '../../src/entities/thread-runtime';

const { useThreadRuntimeSnapshot } = vi.hoisted(() => ({
  useThreadRuntimeSnapshot: vi.fn(),
}));

vi.mock('../../src/shared/ui/Popover', () => ({
  Popover: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div>{children}</div> : null,
}));

vi.mock('../../src/shared/hooks', () => ({
  useInbox: () => ({ items: [], unreadCount: 0 }),
}));

vi.mock('../../src/shared/hooks/useEscapeDismissLayer', () => ({
  useEscapeDismissLayer: vi.fn(),
}));

vi.mock('../../src/entities/thread-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/entities/thread-runtime')>()),
  useThreadRuntimeSnapshot,
}));

const baseProps = {
  title: 'Task',
  language: 'en' as const,
  activityCount: 0,
  activityStatus: 'idle' as const,
  isWorkspaceOpen: false,
  isProgressOpen: false,
  activeView: 'files' as const,
  isSidebarOpen: true,
  threadId: 'thread-1',
  messages: [{ id: 'message-1', role: 'user' as const, content: 'Task', timestamp: new Date(0) }],
  onToggleSidebar: () => undefined,
};

const summaryToggle = () => (
  <button type="button" aria-label="Toggle summary">
    <Pin size={16} />
  </button>
);

const sidePanelToggle = () => (
  <button type="button" aria-label="Toggle side panel">
    <Copy size={16} />
  </button>
);

const menuGroups: ThreadHeaderMenuGroupDef[] = [
  {
    id: 'primary',
    items: [
      {
        id: 'pin',
        label: 'Pin',
        icon: <Pin size={15} />,
        accelerator: '⌘⇧P',
        onSelect: () => undefined,
      },
      { id: 'rename', label: 'Rename', icon: <Pin size={15} />, onSelect: () => undefined },
    ],
  },
  {
    id: 'copy',
    items: [
      {
        id: 'copy',
        label: 'Copy',
        icon: <Copy size={15} />,
        submenu: [{ id: 'copy-session-id', label: 'Copy session ID', onSelect: () => undefined }],
      },
    ],
  },
  {
    id: 'window',
    items: [
      {
        id: 'delete',
        label: 'Delete',
        icon: <Pin size={15} />,
        danger: true,
        onSelect: () => undefined,
      },
    ],
  },
];

beforeEach(() => {
  useThreadRuntimeSnapshot.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { platform: 'MacIntel' });
  vi.stubGlobal('window', {
    setTimeout: vi.fn(() => 1),
    clearTimeout: vi.fn(),
    electronAPI: {},
    localStorage: { getItem: () => null, setItem: () => undefined },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});

afterEach(() => vi.unstubAllGlobals());

function openTitleMenu(renderer: ReturnType<typeof create>) {
  act(() => {
    renderer.root.findByProps({ 'aria-haspopup': 'menu' }).props.onClick();
  });
}

describe('CodexHeader registry branch', () => {
  it('keeps the legacy hardcoded branch when no registry props are provided', () => {
    const html = renderToStaticMarkup(
      <CodexHeader
        {...baseProps}
        onToggleWorkspace={() => undefined}
        capabilities={{ progress: true, workspace: true, goal: false }}
      />
    );
    expect(html).toContain('pr-[40px]');
    expect(html).not.toContain('data-thread-header-action');
  });

  it('renders registry actions sorted by order without the fixed stack or padding reservation', () => {
    const html = renderToStaticMarkup(
      <CodexHeader
        {...baseProps}
        headerActions={[
          {
            actionId: 'side-panel',
            align: 'end',
            order: 300,
            slotPosition: 'right',
            render: sidePanelToggle,
          },
          { actionId: 'summary-toggle', align: 'end', order: 250, render: summaryToggle },
        ]}
      />
    );
    const actionOrder = Array.from(
      html.matchAll(/data-thread-header-action="([^"]+)"/g),
      (match) => match[1]
    );
    expect(actionOrder).toEqual(['summary-toggle', 'side-panel']);
    expect(
      html.match(/data-thread-header-action="side-panel"[^>]*data-thread-header-slot="right"/)
    ).toBeTruthy();
    expect(html).not.toContain('pr-[40px]');
  });

  it('drops registry actions whose enabled flag is false', () => {
    const html = renderToStaticMarkup(
      <CodexHeader
        {...baseProps}
        headerActions={[
          {
            actionId: 'summary-toggle',
            align: 'end',
            order: 250,
            enabled: false,
            render: summaryToggle,
          },
          { actionId: 'side-panel', align: 'end', order: 300, render: sidePanelToggle },
        ]}
      />
    );
    expect(html).not.toContain('data-thread-header-action="summary-toggle"');
    expect(html).toContain('data-thread-header-action="side-panel"');
  });

  it.each([
    ['zh', 'active', '进行中'],
    ['zh', 'paused', '已暂停'],
    ['zh', 'complete', '已完成'],
    ['zh', 'completed', '已完成'],
    ['zh', 'done', '已完成'],
    ['zh', 'failed', '失败'],
    ['en', 'budgetLimited', 'Budget Limited'],
    ['en', 'usageLimited', 'Usage Limited'],
    ['zh', 'constructor', '未知状态'],
  ] as const)('labels the %s goal status %s in the title menu', (language, status, label) => {
    useThreadRuntimeSnapshot.mockReturnValue({
      schemaVersion: 1,
      id: baseProps.threadId,
      title: baseProps.title,
      description: '',
      mode: 'agent',
      updatedAt: '2026-11-29T00:00:00Z',
      pinned: false,
      draftPresent: false,
      queuedTurnCount: 0,
      revision: 1,
      goal: {
        objective: 'Review local changes',
        status: status as NonNullable<RendererThreadSnapshot['goal']>['status'],
        tokensUsed: 0,
        timeUsedSeconds: 0,
      },
      status: 'idle',
      pendingApprovalCount: 0,
      subagents: [],
    } satisfies RendererThreadSnapshot);
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(<CodexHeader {...baseProps} language={language} />);
    });
    try {
      openTitleMenu(renderer);
      const menu = renderer.root.findByProps({ role: 'menu' });
      expect(menu.findAllByType('span').map((span) => span.children.join(''))).toContain(label);
    } finally {
      act(() => renderer.unmount());
    }
  });

  it('suppresses the native title only while the chat actions menu is open', () => {
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(<CodexHeader {...baseProps} titleMenuGroups={menuGroups} />);
    });
    const trigger = () => renderer.root.findByProps({ 'data-shell-header-actions-trigger': true });
    try {
      expect(trigger().props.title).toBe('Chat actions');
      act(() => trigger().props.onClick());
      expect(trigger().props['aria-expanded']).toBe(true);
      expect(trigger().findByProps({ 'data-shell-header-title': true })).toBeTruthy();
      expect(trigger().props.title).toBeUndefined();
      act(() => trigger().props.onClick());
      expect(trigger().props['aria-expanded']).toBe(false);
      expect(trigger().props.title).toBe('Chat actions');
    } finally {
      act(() => renderer.unmount());
    }
  });

  it('renders title menu groups with separators, accelerators and danger styling', () => {
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(<CodexHeader {...baseProps} titleMenuGroups={menuGroups} />);
    });
    const trigger = renderer.root.findByProps({ 'aria-haspopup': 'menu' });
    expect(trigger.findByProps({ 'data-shell-header-title': true })).toBeTruthy();
    openTitleMenu(renderer);

    expect(
      renderer.root.findAllByProps({ 'data-thread-header-menu-group': 'primary' })
    ).toHaveLength(1);
    expect(renderer.root.findAllByProps({ 'data-thread-header-menu-group': 'copy' })).toHaveLength(
      1
    );
    expect(
      renderer.root.findAllByProps({ 'data-thread-header-menu-group': 'window' })
    ).toHaveLength(1);
    expect(renderer.root.findAllByProps({ 'data-thread-header-menu-item': 'pin' })).toHaveLength(1);
    expect(
      renderer.root.findAllByProps({ 'data-thread-header-menu-item': 'delete' })[0]?.props.className
    ).toContain('text-danger');
    expect(renderer.root.findAllByType('kbd')).toHaveLength(1);
    expect(
      renderer.root.findAll(
        (node) => node.props.className === 'mx-1 my-1 border-t border-border/60'
      )
    ).toHaveLength(2);
    act(() => renderer.unmount());
  });

  it('opens the flyout submenu on click and re-clicks the parent to close', () => {
    const onCopySessionId = vi.fn();
    const groups: ThreadHeaderMenuGroupDef[] = [
      {
        id: 'copy',
        items: [
          {
            id: 'copy',
            label: 'Copy',
            icon: <Copy size={15} />,
            submenu: [
              { id: 'copy-session-id', label: 'Copy session ID', onSelect: onCopySessionId },
            ],
          },
        ],
      },
    ];
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(<CodexHeader {...baseProps} titleMenuGroups={groups} />);
    });
    openTitleMenu(renderer);

    const copyRow = () => renderer.root.findByProps({ 'data-thread-header-menu-item': 'copy' });

    act(() => {
      copyRow().props.onClick({
        currentTarget: {
          getBoundingClientRect: () => ({
            left: 0,
            top: 0,
            right: 100,
            bottom: 30,
            width: 100,
            height: 30,
          }),
        },
      });
    });
    // flyout 打开：父行 aria-expanded；portaled 子树不并入 renderer 根树
    expect(copyRow().props['aria-expanded']).toBe(true);

    act(() => {
      copyRow().props.onClick({
        currentTarget: {
          getBoundingClientRect: () => ({
            left: 0,
            top: 0,
            right: 100,
            bottom: 30,
            width: 100,
            height: 30,
          }),
        },
      });
    });
    expect(copyRow().props['aria-expanded']).toBe(false);
    act(() => renderer.unmount());
  });
});
