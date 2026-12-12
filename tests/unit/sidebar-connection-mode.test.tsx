import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { ChatSession } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';

const sidebarState = vi.hoisted(() => ({
  value: {
    organizeMode: 'connections',
    activityFilter: 'running',
    isActivityMode: false,
    collapsedGroups: {},
    collapsedSections: {},
    chatSearchOpen: false,
    contextMenu: null,
    isUserMenuOpen: false,
    threadSortKey: 'updated_at',
    setOrganizeMode: vi.fn(),
    openActivity: vi.fn(),
    closeActivity: vi.fn(),
    setActivityFilter: vi.fn(),
    toggleGroupCollapsed: vi.fn(),
    toggleSectionCollapsed: vi.fn(),
    setChatSearchOpen: vi.fn(),
    openContextMenu: vi.fn(),
    closeContextMenu: vi.fn(),
    setUserMenuOpen: vi.fn(),
    setThreadSortKey: vi.fn(),
  },
}));

vi.mock('../../src/widgets/codex-shell/model/useSidebarStore', () => ({
  useSidebarStore: <T,>(selector: (state: typeof sidebarState.value) => T) =>
    selector(sidebarState.value),
}));

import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';

const noOp = () => undefined;

function session(id: string, title: string): ChatSession {
  return {
    id,
    title,
    description: '',
    updatedAt: new Date('2026-07-28T12:00:00Z'),
    messages: [],
    mode: 'act',
    workspaceKind: 'projectless',
  };
}

describe('sidebar connection mode', () => {
  it('keeps supplied connection groups intact while Activity has a transient filter', () => {
    const running = session('remote-running', '运行中的远程任务');
    const failed = session('remote-failed', '失败的远程任务');
    const html = renderToStaticMarkup(
      <SidebarContent
        {...({
          sessions: [running, failed],
          projects: [],
          currentSessionId: running.id,
          settings: { language: 'zh' } as AppSettings,
          taskStatusBySessionId: {
            [running.id]: 'running',
            [failed.id]: 'failed',
          },
          connectionGroups: [
            {
              connection: {
                id: 'remote',
                name: '远程主机',
                host: 'example.test',
                status: 'connected',
              },
              sessions: [running, failed],
            },
          ],
          onSelect: noOp,
          onNew: noOp,
          onContextMenu: noOp,
          onProjectContextMenu: noOp,
          onSelectProject: noOp,
          onCreateProject: noOp,
        } as unknown as ComponentProps<typeof SidebarContent>)}
      />
    );

    expect(html).toContain('data-sidebar-connection-group="remote"');
    expect(html).toContain('运行中的远程任务');
    expect(html).toContain('进行中');
    expect(html).toContain('失败的远程任务');
  });
});
