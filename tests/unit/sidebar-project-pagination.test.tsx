import { type ReactNode } from 'react';
import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatSession, ProjectItem } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { CodexSidebar } from '../../src/widgets/codex-shell/ui/CodexSidebar';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';

vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>();
  const patched = { ...actual, createPortal: (node: ReactNode) => node as never };
  return { ...patched, default: patched };
});

const englishSettings = { language: 'en' } as AppSettings;
const finalProjectOrder = [
  'Project 17',
  'Project 16',
  'Project 15',
  'Project 14',
  'Project 13',
  'Project 12',
  'Project 11',
  'Project 10',
  'Project 09',
  'Project 08',
  'Project 07',
  'Project 06',
  'Project 05',
  'Project 04',
  'Project 03',
  'Project 02',
  'Project 01',
] as const;

function project(index: number): ProjectItem {
  const suffix = String(index).padStart(2, '0');
  return {
    id: `project-${suffix}`,
    name: `Project ${suffix}`,
    rootPath: `/repo/project-${suffix}`,
    profile: null,
    description: '',
    createdAt: new Date('2026-08-01T00:00:00.000Z'),
    updatedAt: new Date(`2026-08-${String(Math.min(index, 20)).padStart(2, '0')}T00:00:00.000Z`),
  };
}

function recoveredSession(): ChatSession {
  return {
    id: 'recovered-session',
    title: 'Recovered session',
    description: '',
    updatedAt: new Date('2026-08-20T00:00:00.000Z'),
    messages: [],
    mode: 'act',
    projectId: 'removed-project',
    workspaceKind: 'project',
    workspaceRoot: '/repo/recovered',
    oriaCoreProfile: 'work',
  };
}

function contentProps(
  overrides: Partial<React.ComponentProps<typeof SidebarContent>> = {}
): React.ComponentProps<typeof SidebarContent> {
  return {
    sessions: [],
    profileHandoffWorkflows: [],
    projects: [],
    automations: [],
    connectionGroups: [],
    taskStatusBySessionId: {},
    subagentSummaryBySessionId: {},
    queuedTurnCountBySessionId: {},
    pausedTurnQueueBySessionId: {},
    currentSessionId: '',
    settings: englishSettings,
    projectListState: { loadState: 'ready', error: null },
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onContextMenu: vi.fn(),
    onProjectContextMenu: vi.fn(),
    onSelectProject: vi.fn(),
    onCreateProject: vi.fn(),
    ...overrides,
  };
}

function projectTitles(renderer: RenderedTree): string[] {
  return renderer.root
    .findAllByProps({ 'data-sidebar-project-title': true })
    .map((node) => node.children.join(''));
}

function text(node: HostNode): string {
  return node.children.map((child) => (typeof child === 'string' ? child : text(child))).join('');
}

let renderer: RenderedTree | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useSidebarStore.setState({
    organizeMode: 'projects',
    collapsedGroups: {},
    collapsedSections: {},
    isActivityMode: false,
    activityFilter: 'all',
    chatSearchOpen: false,
    threadSortKey: 'updated_at',
  });
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

describe('sidebar project list states and paging', () => {
  // Production break caught: an unresolved empty project request currently collapses into the
  // same one-row projectless message as an authoritative empty result.
  it('renders stable busy skeleton rows only when loading without projected groups', () => {
    act(() => {
      renderer = create(
        <SidebarContent
          {...contentProps({ projectListState: { loadState: 'loading', error: null } })}
        />
      );
    });

    const state = renderer!.root.findByProps({ 'data-sidebar-project-list-state': 'loading' });
    const rows = renderer!.root.findAllByProps({ 'data-sidebar-project-skeleton-row': true });
    expect(state.props).toMatchObject({ role: 'status', 'aria-busy': true });
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.props.className.includes('h-[34px]'))).toBe(true);
    expect(projectTitles(renderer!)).toEqual([]);
  });

  it('keeps cached project groups visible while their authoritative refresh is loading', () => {
    act(() => {
      renderer = create(
        <CodexSidebar
          {...contentProps({
            projects: [project(1)],
            projectListState: { loadState: 'loading', error: null },
          })}
          onOpenSettings={vi.fn()}
        />
      );
    });

    expect(projectTitles(renderer!)).toEqual(['Project 01']);
    expect(renderer!.root.findAllByProps({ 'data-sidebar-project-skeleton-row': true })).toEqual(
      []
    );
  });

  // Production break caught: list failures currently look like a successful empty list and offer
  // no route back to the existing refresh authority.
  it('renders an inline error beside usable groups and retries through a native button', () => {
    const retry = vi.fn();
    act(() => {
      renderer = create(
        <SidebarContent
          {...contentProps({
            projects: [project(1)],
            projectListState: {
              loadState: 'error',
              error: 'Hermes metadata unavailable',
              onRetry: retry,
            },
          })}
        />
      );
    });

    const error = renderer!.root.findByProps({ 'data-sidebar-project-list-state': 'error' });
    const button = renderer!.root.findByProps({ 'data-sidebar-project-retry': true });
    expect(error.props.role).toBe('alert');
    expect(text(error)).toContain('Hermes metadata unavailable');
    expect(projectTitles(renderer!)).toEqual(['Project 01']);
    expect(button.type).toBe('button');
    act(() => button.props.onClick());
    expect(retry).toHaveBeenCalledOnce();
  });

  it.each([
    {
      language: 'zh' as const,
      empty: '暂无项目',
      addLabel: '添加项目文件夹',
      useFolder: '选择本地项目文件夹',
    },
    {
      language: 'en' as const,
      empty: 'No projects',
      addLabel: 'Add project folder',
      useFolder: 'Choose local project folder',
    },
  ])(
    'keeps ready-empty copy and a hover-revealed header add action without a repeated text action in $language',
    ({ language, empty, addLabel, useFolder }) => {
      const add = vi.fn();
      act(() => {
        renderer = create(
          <SidebarContent
            {...contentProps({
              settings: { ...englishSettings, language },
              projectListState: { loadState: 'ready', error: null },
              onCreateProject: add,
            })}
          />
        );
      });

      const state = renderer!.root.findByProps({ 'data-sidebar-project-list-state': 'empty' });
      expect(text(state)).toContain(empty);
      expect(state.findAllByType('button')).toHaveLength(0);
      expect(text(state)).not.toContain(addLabel);
      const button = renderer!.root.findByProps({ 'aria-label': addLabel });
      expect(button.type).toBe('button');
      expect(button.parent!.props.className).toContain('pointer-events-none opacity-0');
      expect(button.parent!.props.className).toContain('group-hover:opacity-100');
      expect(button.parent!.props.className).toContain('group-focus-within:opacity-100');
      act(() => button.props.onClick());
      const useExistingFolder = renderer!.root
        .findAllByType('button')
        .find((node) => text(node) === useFolder);
      expect(useExistingFolder).toBeDefined();
      act(() => useExistingFolder!.props.onClick());
      expect(add).toHaveBeenCalledWith();
    }
  );

  it('reveals populated project actions on hover and keyboard focus', () => {
    act(() => {
      renderer = create(<SidebarContent {...contentProps({ projects: [project(1)] })} />);
    });

    const add = renderer!.root.findByProps({ 'aria-label': 'Add project folder' });
    expect(add.parent!.props.className).toContain('opacity-0');
    expect(add.parent!.props.className).toContain('group-hover:opacity-100');
    expect(add.parent!.props.className).toContain('group-focus-within:opacity-100');
    expect(add.parent!.props.className).toContain('group-focus-within:pointer-events-auto');
    expect(add.props.className).toContain('focus-visible:ring-1');
  });

  it('keeps empty project actions hover-only, identical to Recent, until the menu opens', () => {
    act(() => {
      renderer = create(<SidebarContent {...contentProps()} />);
    });

    const add = renderer!.root.findByProps({ 'aria-label': 'Add project folder' });
    const actions = renderer!.root.findByProps({ 'aria-label': 'Sidebar display options' });
    expect(add.parent!.props.className).toContain('pointer-events-none opacity-0');
    expect(add.parent!.props.className).toContain('duration-200');
    expect(add.parent!.props.className).toContain('group-hover:pointer-events-auto');
    expect(add.parent!.props.className).toContain('group-hover:opacity-100');
    expect(add.parent!.props.className).toContain('group-focus-within:opacity-100');
    expect(add.parent!.props.className).toContain('group-focus-within:pointer-events-auto');
    expect(actions.parent!.props.className).toBe(add.parent!.props.className);
    expect(actions.props.className).toContain('focus-visible:ring-1');

    act(() => add.props.onClick());
    expect(add.parent!.props.className).toContain('opacity-100');
    expect(add.parent!.props.className).not.toContain('pointer-events-none opacity-0');
  });

  it('reveals the Recent add and menu actions on hover or keyboard focus', () => {
    const recent: ChatSession = {
      id: 'recent',
      title: 'Recent thread',
      description: '',
      messages: [],
      mode: 'act',
      workspaceKind: 'projectless',
      updatedAt: new Date('2026-08-20T00:00:00.000Z'),
    };
    act(() => {
      renderer = create(<SidebarContent {...contentProps({ sessions: [recent] })} />);
    });

    const section = renderer!.root.findByProps({ 'data-sidebar-section': 'chats' });
    const controls = section.findAllByType('button');
    expect(controls.map((button) => button.props['aria-label']).filter(Boolean)).toEqual([
      'New chat',
      'Thread actions',
    ]);
    const add = controls.find((button) => button.props['aria-label'] === 'New chat')!;
    const menu = controls.find((button) => button.props['aria-label'] === 'Thread actions')!;
    expect(menu.parent!.props.className).toContain('pointer-events-none opacity-0');
    expect(menu.parent!.props.className).toContain('duration-200');
    expect(menu.parent!.props.className).toContain('group-hover:opacity-100');
    expect(menu.parent!.props.className).toContain('group-focus-within:opacity-100');
    expect(menu.parent!.props.className).toContain('group-focus-within:pointer-events-auto');
    expect(menu.props.className).toContain('focus-visible:ring-1');
    expect(add.props.className).toContain('focus-visible:ring-1');
    expect(add.parent).toBe(menu.parent);
  });

  // Production break caught: mapping the full projection directly makes large project catalogs
  // overwhelm the compact sidebar and provides no keyboard-accessible incremental reveal.
  it('reveals final ordered project groups in pages of five and removes Show more at the end', () => {
    const projects = Array.from({ length: 17 }, (_, index) => project(index + 1));
    act(() => {
      renderer = create(<SidebarContent {...contentProps({ projects })} />);
    });

    expect(projectTitles(renderer!)).toEqual(finalProjectOrder.slice(0, 5));
    let showMore = renderer!.root.findByProps({ 'data-sidebar-project-show-more': true });
    expect(showMore.type).toBe('button');
    expect(showMore.props.className).toContain('focus-visible:');

    act(() => showMore.props.onClick());
    expect(projectTitles(renderer!)).toEqual(finalProjectOrder);
    expect(renderer!.root.findAllByProps({ 'data-sidebar-project-show-more': true })).toEqual([]);
  });

  it('retains expansion for the same key set reorder and resets before showing a changed key set', () => {
    const projects = Array.from({ length: 17 }, (_, index) => project(index + 1));
    act(() => {
      renderer = create(<SidebarContent {...contentProps({ projects })} />);
    });
    act(() =>
      renderer!.root.findByProps({ 'data-sidebar-project-show-more': true }).props.onClick()
    );
    expect(projectTitles(renderer!)).toHaveLength(17);

    const reorderedProjects = projects.map((item, index) => ({
      ...item,
      updatedAt: new Date(
        `2026-09-${String(projects.length - index).padStart(2, '0')}T00:00:00.000Z`
      ),
    }));
    const reorderedFinalOrder = [...finalProjectOrder].reverse();
    act(() => {
      renderer!.update(<SidebarContent {...contentProps({ projects: reorderedProjects })} />);
    });
    expect(projectTitles(renderer!)).toHaveLength(17);
    expect(projectTitles(renderer!)).toEqual(reorderedFinalOrder);
    expect(projectTitles(renderer!)).not.toEqual(finalProjectOrder);

    const changed = [...projects.slice(0, 16), project(18)];
    act(() => {
      renderer!.update(<SidebarContent {...contentProps({ projects: changed })} />);
    });
    expect(projectTitles(renderer!)).toHaveLength(5);
  });

  it('resets the visible count when returning from Activity to the ordinary sidebar', () => {
    const projects = Array.from({ length: 17 }, (_, index) => project(index + 1));
    act(() => {
      renderer = create(<SidebarContent {...contentProps({ projects })} />);
    });
    act(() =>
      renderer!.root.findByProps({ 'data-sidebar-project-show-more': true }).props.onClick()
    );
    expect(projectTitles(renderer!)).toHaveLength(17);

    act(() => useSidebarStore.getState().openActivity('all'));
    expect(projectTitles(renderer!)).toEqual([]);
    act(() => useSidebarStore.getState().closeActivity());
    expect(projectTitles(renderer!)).toHaveLength(5);
  });

  it('counts recovered groups in the same pages and preserves their exact restore target', () => {
    const add = vi.fn();
    const projects = Array.from({ length: 8 }, (_, index) => project(index + 1));
    act(() => {
      renderer = create(
        <SidebarContent
          {...contentProps({
            sessions: [recoveredSession()],
            projects,
            onCreateProject: add,
          })}
        />
      );
    });

    expect(projectTitles(renderer!)).toHaveLength(5);
    act(() =>
      renderer!.root.findByProps({ 'data-sidebar-project-show-more': true }).props.onClick()
    );
    expect(projectTitles(renderer!)).toHaveLength(9);
    expect(projectTitles(renderer!)).toContain('recovered');

    const restore = renderer!.root.findByProps({ 'aria-label': 'Re-add project' });
    act(() =>
      restore.props.onClick({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      })
    );
    expect(add).toHaveBeenCalledWith({
      rootPath: '/repo/recovered',
      profile: 'work',
      name: 'recovered',
    });
  });
});
