import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexHeader } from '../../src/widgets/codex-shell/ui/CodexHeader';
import type {
  ThreadHeaderActionDef,
  ThreadHeaderMenuGroupDef,
} from '../../src/widgets/codex-shell/model/thread-header-registry';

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

vi.mock('../../src/entities/thread-runtime', () => ({
  selectThreadGoal: () => null,
  useThreadRuntimeSnapshot: () => null,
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

const menuGroups: ThreadHeaderMenuGroupDef[] = [
  {
    id: 'primary',
    items: [{ id: 'pin', label: 'Pin', icon: <span />, onSelect: () => undefined }],
  },
];

beforeEach(() => {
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

function renderWindowRow(overrides: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    <CodexHeader
      {...baseProps}
      titleMenuGroups={menuGroups}
      floatingWindowHeader
      onNewChat={() => undefined}
      {...overrides}
    />
  );
}

describe('CodexHeader 窗口行形态（B8 batch-2）', () => {
  it.each([
    ['en', 'Back to Bot'],
    ['zh', '返回 Bot'],
  ] as const)('renders the %s return pill when a return action is available', (language, label) => {
    expect(renderWindowRow({ language })).not.toContain(label);
    const inspected = renderWindowRow({ language, onReturnToBot: vi.fn() });
    expect(inspected).toContain('data-workbench-return-to-bot');
    expect(inspected).toContain(label);
  });

  it('floating：左 pad 随侧栏状态切换（开 8px / 关 98px 红绿灯让位）、header pl-0 pr-2、无 border-b、gap-0.5', () => {
    const open = renderWindowRow();
    expect(open).toContain('padding-left:8px');
    expect(open).not.toContain('padding-left:98px');
    expect(open).toContain('pl-0 pr-2');
    expect(open).not.toContain('border-b border-border-subtle');
    expect(open).toContain('gap-0.5');

    // 勘误 2026-08-24 §2.4/§3：侧栏收拢 → 折叠钮回 head leading，左 pad 回到 98px 让位
    const closed = renderWindowRow({ isSidebarOpen: false });
    expect(closed).toContain('padding-left:98px');
  });

  it('非 floating 保留 8/76px 动画 pad，并保持透明、无分隔线的拖拽头行', () => {
    const open = renderToStaticMarkup(<CodexHeader {...baseProps} titleMenuGroups={menuGroups} />);
    expect(open).toContain('padding-left:8px');
    expect(open).not.toContain('surface-panel');
    expect(open).toContain('class="draggable grid');
    expect(open).toContain('px-2 pr-3');
    expect(open).not.toContain('border-b border-border-subtle');

    const closed = renderToStaticMarkup(
      <CodexHeader {...baseProps} titleMenuGroups={menuGroups} isSidebarOpen={false} />
    );
    expect(closed).toContain('padding-left:76px');
  });

  it('toggle aria/tooltip 用 R1 键：隐藏边栏/显示边栏 + 切换边栏 · ⌘B（双形态：开=侧栏条带 / 关=头行 leading）', () => {
    const open = renderWindowRow();
    // 侧栏开 → 折叠钮在侧栏 46px 条带内，头行不含 toggle（勘误 2026-08-24 §2.4）
    expect(open).not.toContain('data-shell-toggle-sidebar');
    expect(renderToStaticMarkup(<CodexHeader {...baseProps} isSidebarOpen />)).not.toContain(
      'data-shell-toggle-sidebar'
    );

    const closed = renderWindowRow({ isSidebarOpen: false });
    expect(closed).toContain('aria-label="Show sidebar"');
    expect(closed).toContain('Toggle sidebar · ⌘B');
    expect(closed).toContain('data-shell-toggle-sidebar');
  });

  it('侧栏收起时不再重复渲染新聊天按钮', () => {
    const withNewChat = renderWindowRow({ isSidebarOpen: false });
    expect(withNewChat).not.toContain('data-shell-window-new-chat');
    expect(withNewChat).not.toContain('aria-label="New chat"');

    const sidebarOpen = renderWindowRow({ isSidebarOpen: true });
    expect(sidebarOpen).not.toContain('data-shell-window-new-chat');

    const noHandler = renderWindowRow({ isSidebarOpen: false, onNewChat: undefined });
    expect(noHandler).not.toContain('data-shell-window-new-chat');
  });

  it.each([
    { language: 'en', floatingWindowHeader: true },
    { language: 'zh', floatingWindowHeader: true },
    { language: 'en', floatingWindowHeader: false },
    { language: 'zh', floatingWindowHeader: false },
  ])(
    'omits the back button with callbacks supplied in $language (floating=$floatingWindowHeader)',
    (options) => {
      const html = renderWindowRow({
        ...options,
        onNavigateBack: vi.fn(),
        onNavigateForward: vi.fn(),
      });
      expect(html).not.toContain('data-shell-navigate-back');
      expect(html).not.toContain('lucide-chevron-left');
      expect(html).not.toContain(`aria-label="${options.language === 'zh' ? '返回' : 'Back'}"`);
      expect(html).toContain('data-shell-navigate-forward');
      expect(html).toContain('lucide-chevron-right');
    }
  );

  it.each([true, false])(
    'omits the topbar project folder with sidebar open=%s',
    (isSidebarOpen) => {
      const html = renderWindowRow({ isSidebarOpen });
      expect(html).not.toContain('M5.55957 2.14136C6.06503 2.14136 6.55801 2.30207 6.9668');
      expect(html).not.toContain('me-1.5 h-5 w-[0.5px] shrink-0 bg-border');
      expect(html).toContain('data-shell-header-title');
    }
  );

  it('zh：toggle aria 用 R1 中文值且不重复渲染新聊天', () => {
    const html = renderWindowRow({ language: 'zh', isSidebarOpen: false });
    expect(html).toContain('aria-label="显示边栏"');
    expect(html).toContain('切换边栏 · ⌘B');
    expect(html).not.toContain('aria-label="新聊天"');
  });

  it.each(['en', 'zh'] as const)(
    'keeps one gateway without the removed summary toggle in %s',
    (language) => {
      const html = renderWindowRow({ language, onToggleProgress: () => undefined });
      expect(html).not.toContain('data-shell-toggle-progress');
      expect(html.match(/data-gateway-status-trigger/g)).toHaveLength(1);
    }
  );

  it('places the gateway before git, summary and panel actions without changing their slots', () => {
    const headerActions: ThreadHeaderActionDef[] = [
      {
        actionId: 'git-branch',
        align: 'end',
        order: 200,
        render: () => <button type="button" data-test-git-branch />,
      },
      {
        actionId: 'summary',
        align: 'end',
        order: 250,
        slotPosition: 'right',
        render: () => <button type="button" data-test-radar />,
      },
      {
        actionId: 'panel',
        align: 'end',
        order: 300,
        slotPosition: 'right',
        render: () => <button type="button" data-test-panel />,
      },
    ];
    const html = renderWindowRow({ headerActions });
    const gatewayAt = html.indexOf('data-gateway-status-trigger');
    const gitAt = html.indexOf('data-test-git-branch');
    expect(gatewayAt).toBeGreaterThan(-1);
    expect(gatewayAt).toBeLessThan(gitAt);
    expect(gitAt).toBeLessThan(html.indexOf('data-test-radar'));
    expect(html.indexOf('data-test-radar')).toBeLessThan(html.indexOf('data-test-panel'));
    expect(html.match(/data-gateway-status-trigger/g)).toHaveLength(1);
    expect(html).toMatch(/data-thread-header-center-actions[\s\S]*data-test-git-branch/);

    const fullWidth = renderWindowRow({ headerActions, isRightPanelFullWidth: true });
    expect(fullWidth.match(/data-gateway-status-trigger/g)).toHaveLength(1);
    expect(fullWidth.indexOf('data-gateway-status-trigger')).toBeLessThan(
      fullWidth.indexOf('data-test-radar')
    );
  });

  it('右侧面板开关恰好一枚（2026-08-25 修复：headerActions 与 floating 内联互斥）', () => {
    const headerActions: ThreadHeaderActionDef[] = [
      {
        actionId: 'thread-panel-toggles',
        align: 'end',
        order: 300,
        slotPosition: 'right',
        render: () => <button type="button" data-shell-toggle-right-panel />,
      },
    ];
    // headerActions 存在 → 只渲染 headerActions 槽位那一枚，floating 内联不再渲染
    const viaActions = renderWindowRow({ headerActions, isWorkspaceOpen: false });
    expect(viaActions.match(/data-shell-toggle-right-panel/g)).toHaveLength(1);

    // 无 headerActions + floating + workspace 开关 → 内联那一枚
    const inline = renderWindowRow({ isWorkspaceOpen: false, onToggleWorkspace: () => undefined });
    expect(inline.match(/data-shell-toggle-right-panel/g)).toHaveLength(1);

    // 无 headerActions 且无 workspace 开关（非 floating 走 portal，此处文档不可用）→ 0 枚
    const none = renderWindowRow({ isWorkspaceOpen: false });
    expect(none).not.toContain('data-shell-toggle-right-panel');
  });

  it('keeps scrolling tabs separate from non-shrinking window actions at narrow widths', () => {
    const html = renderWindowRow({
      isWorkspaceOpen: true,
      inFlow: true,
      rightSurfaceMounted: true,
      rightWorkspaceWidth: 380,
      rightSurfaceTabs: <span>Tabs</span>,
      onToggleWorkspace: () => undefined,
    });
    expect(html).toMatch(
      /data-right-surface-tabs-wrapper="true" class="min-w-0 flex-1 overflow-x-auto hide-scrollbar"/
    );
    expect(html).toMatch(
      /data-right-header-actions="true" class="flex shrink-0 items-center gap-1"/
    );
    expect(html).not.toContain('margin-right:-8px');
    expect(html.match(/data-shell-toggle-right-panel/g)).toHaveLength(1);
  });

  it('槽位分派（用户 2026-08-25 裁示）：center 动作入中心段 ms-auto 组，right 动作贴窗口最右', () => {
    const headerActions: ThreadHeaderActionDef[] = [
      {
        actionId: 'thread-summary-toggle',
        align: 'end',
        order: 250,
        slotPosition: 'right',
        render: () => <button type="button" data-test-summary />,
      },
      {
        actionId: 'thread-right-panel-full-width-toggle',
        align: 'end',
        order: 290,
        slotPosition: 'right',
        render: () => <button type="button" data-test-expand />,
      },
      {
        actionId: 'thread-panel-toggles',
        align: 'end',
        order: 300,
        slotPosition: 'right',
        render: () => <button type="button" data-test-toggle />,
      },
    ];
    const html = renderWindowRow({ headerActions, isWorkspaceOpen: false });
    // Summary and panel actions share the top-right action bar.
    const centerMatch = html.match(/data-thread-header-center-actions[\s\S]*?<\/div>/)?.[0] ?? '';
    expect(centerMatch).not.toContain('data-test-summary');
    const gatewayAt = html.indexOf('data-gateway-status-trigger');
    const summaryAt = html.indexOf('data-test-summary');
    expect(gatewayAt).toBeGreaterThan(-1);
    expect(gatewayAt).toBeLessThan(summaryAt);
    expect(html.match(/data-gateway-status-trigger/g)).toHaveLength(1);
    expect(centerMatch).not.toContain('data-test-expand');
    expect(centerMatch).not.toContain('data-test-toggle');
    expect(html).toContain('data-thread-header-slot="right"');
    // 面板开 → 右槽占位右栏宽（370），中心段缩进；关 → 无占位（Codex T6a slot 复制）
    const open = renderWindowRow({
      headerActions,
      isWorkspaceOpen: true,
      inFlow: true,
      rightSurfaceMounted: true,
      rightWorkspaceWidth: 370,
      headerTransitionMs: 260,
      headerTransitionEasing: 'cubic-bezier(0.4, 0, 0.2, 1)',
    });
    expect(open).toContain('width:370px');
    const closed = renderWindowRow({ headerActions, isWorkspaceOpen: false });
    expect(closed).not.toContain('width:370px');
  });
});
