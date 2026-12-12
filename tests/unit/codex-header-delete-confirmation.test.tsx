import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { CodexHeader } from '../../src/widgets/codex-shell/ui/CodexHeader';

function text(node: HostNode): string {
  return node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
}

describe('CodexHeader delete confirmation', () => {
  let renderer: RenderedTree | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    vi.stubGlobal('window', {
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      localStorage: { getItem: vi.fn(() => null), setItem: vi.fn() },
    });
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    vi.unstubAllGlobals();
  });

  it('focuses the inline confirm action so Enter does not reopen or cancel the prompt', () => {
    act(() => {
      renderer = create(
        <CodexHeader
          title="Task"
          language="en"
          activityCount={0}
          activityStatus="idle"
          isWorkspaceOpen={false}
          isProgressOpen={false}
          activeView="files"
          isSidebarOpen
          threadId="thread-1"
          messages={[{ id: 'message-1', role: 'user', content: 'Task', timestamp: new Date(0) }]}
          onToggleSidebar={vi.fn()}
          onDeleteThread={vi.fn()}
        />
      );
    });

    act(() => renderer!.root.findByProps({ 'aria-label': 'Title menu' }).props.onClick());
    const deleteEntry = renderer!.root
      .findAllByProps({ 'data-title-menu-item': true })
      .find((item) => text(item) === 'Delete');
    if (!deleteEntry) throw new Error('Delete menu item not found');
    act(() => deleteEntry.props.onClick());

    const deleteActions = renderer!.root
      .findAllByProps({ 'data-title-menu-item': true })
      .filter((item) => text(item) === 'Delete');
    expect(deleteActions).toHaveLength(2);
    expect(deleteActions.at(-1)?.props.autoFocus).toBe(true);
  });
});
