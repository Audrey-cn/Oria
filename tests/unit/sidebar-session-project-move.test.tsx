// @vitest-environment jsdom

import { type ReactNode } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatSession, ProjectItem } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import {
  canAssignSessionToProject,
  canAssignSessionToRecent,
  canReassignSessionWorkspace,
  SESSION_PROJECT_DRAG_TYPE,
} from '../../src/widgets/codex-shell/model/session-project-move';
import { ChatsSection } from '../../src/widgets/codex-shell/ui/ChatsSection';
import { ProjectGroup } from '../../src/widgets/codex-shell/ui/ProjectGroup';
import { ThreadContextMenu } from '../../src/widgets/codex-shell/ui/ThreadContextMenu';
import { ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';

vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>();
  const patched = { ...actual, createPortal: (node: ReactNode) => node as never };
  return { ...patched, default: patched };
});

vi.mock('../../src/widgets/codex-shell/hooks/useSessionPullRequest', () => ({
  useSessionPullRequest: () => null,
}));

vi.mock('../../src/widgets/codex-shell/ui/SidebarActionMenu', () => ({
  SidebarActionMenu: SidebarActionMenuStub,
}));

const settings = { language: 'zh' } as AppSettings;
const menuCopy = { moveToProject: '移到项目', moveToRecent: '移到最近' };

type MenuItemStub = {
  id: string;
  label: string;
  moveProjectId?: string;
  onSelect?: () => void;
  submenu?: MenuItemStub[];
};

type MenuSectionStub = { id: string; items: MenuItemStub[] } | { id: string; type: 'separator' };

function SidebarActionMenuStub({ sections }: { sections: MenuSectionStub[] }) {
  const renderItem = (item: MenuItemStub) => (
    <span
      key={item.id}
      data-menu-item={item.id}
      data-sidebar-move-project-id={item.moveProjectId}
      onClick={item.onSelect}
    >
      {item.label}
      {item.submenu?.map(renderItem)}
    </span>
  );

  return (
    <div data-sidebar-action-menu-stub>
      {sections.flatMap((section) => ('items' in section ? section.items.map(renderItem) : []))}
    </div>
  );
}

function session(overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id: 'session-1',
    storedSessionId: 'stored-session-1',
    title: '待归类对话',
    description: '',
    updatedAt: new Date('2026-08-22T00:00:00.000Z'),
    messages: [],
    mode: 'act',
    workspaceKind: 'projectless',
    oriaCoreProfile: 'default',
    ...overrides,
  };
}

function project(id = 'project-target', name = '目标项目'): ProjectItem {
  return {
    id,
    oriaCoreProjectId: `hermes-${id}`,
    name,
    rootPath: `/repo/${id}`,
    profile: 'default',
    isAuto: false,
    description: '',
    createdAt: new Date('2026-08-01T00:00:00.000Z'),
    updatedAt: new Date('2026-08-22T00:00:00.000Z'),
  };
}

let renderer: RenderedTree | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('sidebar conversation workspace reassignment', () => {
  it('allows idle root conversations to change buckets in both directions', () => {
    const projectless = session();
    const inProject = session({ workspaceKind: 'project', projectId: 'project-source' });

    expect(canReassignSessionWorkspace(projectless, 'idle')).toBe(true);
    expect(canAssignSessionToProject(projectless, project())).toBe(true);
    expect(canReassignSessionWorkspace(inProject, 'idle')).toBe(true);
    expect(canAssignSessionToProject(inProject, project())).toBe(true);
    expect(canAssignSessionToRecent(inProject)).toBe(true);
    expect(canAssignSessionToProject(inProject, project('project-source'))).toBe(false);
    expect(canAssignSessionToRecent(projectless)).toBe(false);
    expect(canReassignSessionWorkspace(session({ kind: 'subagent' }), 'idle')).toBe(false);
    expect(canReassignSessionWorkspace(session({ worktreeBindingId: 'wt-1' }), 'idle')).toBe(false);
    expect(canReassignSessionWorkspace(inProject, 'completed')).toBe(true);
    expect(canReassignSessionWorkspace(inProject, 'failed')).toBe(true);
    expect(canReassignSessionWorkspace(session(), 'running')).toBe(false);
  });

  it('excludes the session current project by composite hermes id (bindings 形态)', () => {
    // 生产形态：逻辑项目 id/她的 oriaCoreProjectId 均非会话侧复合 id（勘误批盲区），
    // 归属排除必须走 bindings 的 `oria-core-project:profile:encodedId` 比对。
    const inProject = session({
      workspaceKind: 'project',
      projectId: 'oria-core-project:default:p_f5bc91d6',
    });
    const boundProject: ProjectItem = {
      ...project('lg-new-cc', 'New-cc'),
      bindings: [
        {
          projectId: 'p_f5bc91d6',
          profile: 'default',
          rootPath: '/repo/new-cc',
          name: 'New-cc',
          isAuto: false,
          lastActive: null,
        },
      ],
    };
    expect(canAssignSessionToProject(inProject, boundProject)).toBe(false);
    expect(canAssignSessionToProject(inProject, project('other'))).toBe(true);
  });

  it('marks eligible conversation rows as native drag sources', () => {
    const onDragStart = vi.fn();
    act(() => {
      renderer = create(
        <ThreadRow
          session={session()}
          currentSessionId=""
          draggable
          onSelect={vi.fn()}
          onContextMenu={vi.fn()}
          onDragStart={onDragStart}
        />
      );
    });

    const row = renderer!.root.findByProps({ 'data-sidebar-thread-row': true });
    const dataTransfer = { setData: vi.fn() } as unknown as DataTransfer;
    act(() => row.props.onDragStart({ dataTransfer }));
    expect(row.props.draggable).toBe(true);
    expect(onDragStart).toHaveBeenCalledWith(
      expect.objectContaining({ dataTransfer }),
      expect.objectContaining({ id: 'session-1' })
    );
  });

  it('exposes persisted projects and the Recent header as visible drop targets', () => {
    const targetProject = project();
    const onProjectDrop = vi.fn();
    act(() => {
      renderer = create(
        <ProjectGroup
          project={targetProject}
          currentSessionId=""
          settings={settings}
          canDropSession
          isSessionDropTarget
          onSessionDrop={onProjectDrop}
          onSelectProject={vi.fn()}
          onProjectContextMenu={vi.fn()}
          onSelect={vi.fn()}
          onContextMenu={vi.fn()}
        />
      );
    });
    const projectTarget = renderer!.root.findByProps({
      'data-sidebar-project-drop-target': 'true',
    });
    act(() => projectTarget.props.onDrop({ dataTransfer: {}, preventDefault: vi.fn() }));
    expect(onProjectDrop).toHaveBeenCalledWith(
      expect.objectContaining({ dataTransfer: {} }),
      targetProject
    );

    act(() => renderer!.unmount());
    act(() => {
      renderer = create(
        <ChatsSection
          sessions={[]}
          currentSessionId=""
          settings={settings}
          showWhenEmpty
          canDropToRecent
          isRecentDropTarget
          onRecentDrop={vi.fn()}
          onSelect={vi.fn()}
          onContextMenu={vi.fn()}
        />
      );
    });
    const recentTarget = renderer!.root.findByProps({
      'data-sidebar-recent-drop-target': 'true',
    });
    expect(recentTarget.props.onDrop).toBeTypeOf('function');
  });

  it('offers project and Recent destinations through the same context-menu callback', () => {
    vi.useFakeTimers();
    const onReassignWorkspace = vi.fn();
    act(() => {
      renderer = create(
        <ThreadContextMenu
          session={session({ workspaceKind: 'project', projectId: 'project-source' })}
          position={{ x: 20, y: 20 }}
          t={menuCopy}
          moveProjects={[project()]}
          canMoveToRecent
          onReassignWorkspace={onReassignWorkspace}
          onClose={vi.fn()}
        />
      );
    });

    const recent = renderer!.root.findByProps({ 'data-sidebar-move-project-id': 'recent' });
    act(() => recent.props.onClick());
    expect(onReassignWorkspace).toHaveBeenCalledWith('session-1', null);

    const target = renderer!.root.findByProps({
      'data-sidebar-move-project-id': 'project-target',
    });
    act(() => target.props.onClick());
    expect(onReassignWorkspace).toHaveBeenCalledWith('session-1', 'project-target');
    expect(SESSION_PROJECT_DRAG_TYPE).toBe('application/x-new-cc-session');
    vi.runAllTimers();
  });
});
