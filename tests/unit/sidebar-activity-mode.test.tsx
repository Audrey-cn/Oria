import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ProjectItem,
} from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import type { AutomationItem, TaskStatus } from '../../src/widgets/codex-shell/model/sidebar-types';
import { buildSidebarProjection } from '../../src/widgets/codex-shell/model/sidebar-projection';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
// renderer-public-api-boundary: tests reach the sidebar exclusively through the
// widget public entry, never deep into ui/ files.
import {
  SidebarActivityResults,
  SidebarContent,
  SidebarHeader,
} from '../../src/widgets/codex-shell';

const englishSettings = { language: 'en' } as AppSettings;
const emptyWorkflows: readonly ConversationProfileHandoffWorkflow[] = [];

function session(id: string, overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    title: id,
    description: '',
    updatedAt: new Date('2026-08-20T00:00:00.000Z'),
    messages: [],
    mode: 'act',
    workspaceKind: 'projectless',
    ...overrides,
  };
}

const runningSession = session('Running session');
const attentionSession = session('Attention session');
const idleSession = session('Idle session');
const childSession = session('Child session', {
  kind: 'subagent',
  parentSessionId: runningSession.id,
});

const activityStatuses: Readonly<Record<string, TaskStatus>> = {
  [runningSession.id]: 'running',
  [attentionSession.id]: 'needs-approval',
  [idleSession.id]: 'idle',
  [childSession.id]: 'running',
};

const activityAutomations: AutomationItem[] = [
  {
    id: 'duplicate-running-automation',
    name: 'Duplicate running automation',
    schedule: 'Every hour',
    status: 'running',
    threadId: runningSession.id,
  },
  {
    id: 'failed-automation',
    name: 'Failed automation',
    schedule: 'Every day',
    status: 'error',
    threadId: 'failed-automation-thread',
  },
];

const project: ProjectItem = {
  id: 'project-one',
  name: 'Project One',
  rootPath: '/repo/project-one',
  description: '',
  createdAt: new Date('2026-08-01T00:00:00.000Z'),
  updatedAt: new Date('2026-08-20T00:00:00.000Z'),
};

function contentProps(overrides: Partial<React.ComponentProps<typeof SidebarContent>> = {}) {
  return {
    sessions: [runningSession, attentionSession, idleSession, childSession],
    profileHandoffWorkflows: emptyWorkflows,
    projects: [],
    currentSessionId: runningSession.id,
    settings: englishSettings,
    automations: activityAutomations,
    taskStatusBySessionId: activityStatuses,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onContextMenu: vi.fn(),
    onProjectContextMenu: vi.fn(),
    onSelectProject: vi.fn(),
    onCreateProject: vi.fn(),
    ...overrides,
  } satisfies React.ComponentProps<typeof SidebarContent>;
}

function contentHtml(overrides: Partial<React.ComponentProps<typeof SidebarContent>> = {}) {
  return renderToStaticMarkup(<SidebarContent {...contentProps(overrides)} />);
}

it.each([true, false])(
  'keeps the Recent create action usable when empty (dedicated callback: %s)',
  (dedicated) => {
    const onNew = vi.fn();
    const onNewRecent = dedicated ? vi.fn() : undefined;
    let view!: RenderedTree;
    act(() => {
      view = create(<SidebarContent {...contentProps({ sessions: [], onNew, onNewRecent })} />);
    });
    try {
      const recent = view.root.findByProps({ 'data-sidebar-section': 'chats' });
      const createRecent = recent.findByProps({ 'aria-label': 'New chat' });
      expect(createRecent.parent?.props.className).toContain('group-hover:opacity-100');
      act(() => createRecent.props.onClick());
      expect(onNewRecent ?? onNew).toHaveBeenCalledOnce();
      if (dedicated) expect(onNew).not.toHaveBeenCalled();
    } finally {
      act(() => view.unmount());
    }
  }
);

function activityProjection(filter: 'all' | 'running' | 'needs-attention') {
  return buildSidebarProjection({
    sessions: [runningSession, attentionSession, idleSession, childSession],
    projects: [],
    automations: activityAutomations,
    activityFilter: filter,
    taskStatusBySessionId: activityStatuses,
  });
}

function activityResults(
  filter: 'all' | 'running' | 'needs-attention',
  overrides: Partial<React.ComponentProps<typeof SidebarActivityResults>> = {}
) {
  const projection = activityProjection(filter);
  return (
    <SidebarActivityResults
      items={projection.activityItems}
      activeFilter={filter}
      currentSessionId={runningSession.id}
      settings={englishSettings}
      automationByThreadId={projection.automationByThreadId}
      onBack={useSidebarStore.getState().closeActivity}
      onSelect={vi.fn()}
      onContextMenu={vi.fn()}
      {...overrides}
    />
  );
}

function nodeText(node: HostNode): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : nodeText(child)))
    .join('');
}

function header(overrides: Partial<React.ComponentProps<typeof SidebarHeader>> = {}) {
  return <SidebarHeader settings={englishSettings} onNew={vi.fn()} {...overrides} />;
}

let renderer: RenderedTree | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useSidebarStore.setState({
    activityFilter: 'all',
    isActivityMode: false,
    organizeMode: 'projects',
    collapsedGroups: {},
    collapsedSections: {},
    chatSearchOpen: false,
  });
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  useSidebarStore.setState({
    activityFilter: 'all',
    isActivityMode: false,
    organizeMode: 'projects',
    collapsedGroups: {},
    collapsedSections: {},
    chatSearchOpen: false,
  });
  vi.unstubAllGlobals();
});

describe('sidebar Activity mode', () => {
  // Production break caught: active automation data appends a permanent fourth section beneath
  // ordinary conversations even when the user never opened Activity.
  it('keeps the default sidebar on ordinary partitions without a permanent live section', () => {
    const html = contentHtml();

    expect(html).not.toContain('data-sidebar-section="live"');
    expect(html).not.toContain('data-sidebar-task-filter');
    expect(html).toContain(runningSession.title);
    expect(html).toContain(idleSession.title);
  });

  it('keeps the navigation header focused without retired brand, activity, or duplicate search entries', () => {
    const html = renderToStaticMarkup(header({ needsAttention: true }));
    expect(html).not.toContain('data-sidebar-brand-row');
    expect(html).not.toContain('data-sidebar-activity-trigger');
    expect(html).not.toContain('data-sidebar-activity-dot');
    expect(html).not.toContain('data-sidebar-search-trigger');
    expect(html).toContain('New chat');
  });

  describe('filter semantics preserved inside the Activity results view', () => {
    it.each([
      { language: 'zh' as const, labels: ['全部待处理', '运行中', '需要处理'] },
      { language: 'en' as const, labels: ['All pending', 'Running', 'Needs attention'] },
    ])('exposes exactly three accessible $language filter choices', ({ language, labels }) => {
      useSidebarStore.setState({ isActivityMode: true });
      act(() => {
        renderer = create(activityResults('all', { settings: { ...englishSettings, language } }));
      });

      const filterTrigger = renderer!.root.findByProps({
        'data-sidebar-activity-filter-trigger': true,
      });
      act(() => filterTrigger.props.onClick());
      const choices = renderer!.root.findAllByProps({ role: 'menuitemradio' });

      expect(choices.map(nodeText)).toEqual(labels);
      expect(choices.map((choice) => choice.props['data-sidebar-activity-filter'])).toEqual([
        'all',
        'running',
        'needs-attention',
      ]);
    });

    it.each([
      { filter: 'all' as const, label: 'All pending' },
      { filter: 'running' as const, label: 'Running' },
      { filter: 'needs-attention' as const, label: 'Needs attention' },
    ])('switches the dedicated results to the $label filter', ({ filter }) => {
      useSidebarStore.setState({ isActivityMode: true, activityFilter: 'all' });
      act(() => {
        renderer = create(activityResults('all'));
      });

      act(() =>
        renderer!.root.findByProps({ 'data-sidebar-activity-filter-trigger': true }).props.onClick()
      );
      act(() =>
        renderer!.root.findByProps({ 'data-sidebar-activity-filter': filter }).props.onClick()
      );

      expect(useSidebarStore.getState()).toMatchObject({
        isActivityMode: true,
        activityFilter: filter,
      });
      act(() => renderer!.update(activityResults(filter)));
      expect(renderer!.root.findByProps({ 'data-sidebar-activity-results': true })).toBeDefined();
      expect(
        renderer!.root.findByProps({ 'data-sidebar-activity-active-filter': filter })
      ).toBeDefined();
    });
  });

  it.each([
    {
      filter: 'all' as const,
      visible: ['Running session', 'Attention session', 'Failed automation'],
      hidden: ['Idle session', 'Child session'],
    },
    {
      filter: 'running' as const,
      visible: ['Running session'],
      hidden: ['Attention session', 'Idle session', 'Child session', 'Failed automation'],
    },
    {
      filter: 'needs-attention' as const,
      visible: ['Attention session', 'Failed automation'],
      hidden: ['Running session', 'Idle session', 'Child session'],
    },
  ])(
    'renders only $filter candidates without duplicate or subagent rows',
    ({ filter, visible, hidden }) => {
      useSidebarStore.setState({ isActivityMode: true, activityFilter: filter });
      act(() => {
        renderer = create(activityResults(filter));
      });
      const text = nodeText(renderer!.root);

      for (const title of visible) expect(text).toContain(title);
      for (const title of hidden) expect(text).not.toContain(title);
      expect(
        renderer!.root.findAllByProps({
          'data-sidebar-activity-automation': 'duplicate-running-automation',
        })
      ).toHaveLength(0);
    }
  );

  // Production break caught: nullish coalescing treats a void automation callback as absent and
  // falls through to the unrelated conversation-selection path.
  it('routes automation selection and toggle exactly once with the automation ID', () => {
    const onSelect = vi.fn();
    const onSelectAutomation = vi.fn();
    const onToggleAutomation = vi.fn();
    act(() => {
      renderer = create(
        activityResults('all', {
          items: [
            {
              kind: 'automation',
              item: {
                id: 'cron-job-42',
                kind: 'automation',
                title: 'Cron job 42',
                description: 'Every hour',
                status: 'running',
                threadId: 'unrelated-session',
              },
            },
          ],
          onSelect,
          onSelectAutomation,
          onToggleAutomation,
        })
      );
    });

    const row = renderer!.root.findByProps({
      'data-sidebar-activity-automation': 'cron-job-42',
    });
    const [selectButton, toggleButton] = row.findAllByType('button');
    act(() => selectButton.props.onClick());
    act(() => toggleButton.props.onClick());

    expect(onSelectAutomation).toHaveBeenCalledTimes(1);
    expect(onSelectAutomation).toHaveBeenCalledWith('cron-job-42');
    expect(onSelect).not.toHaveBeenCalled();
    expect(onToggleAutomation).toHaveBeenCalledTimes(1);
    expect(onToggleAutomation).toHaveBeenCalledWith('cron-job-42');
  });

  it('does not present unsupported automation selection as an interactive conversation route', () => {
    act(() => {
      renderer = create(
        activityResults('all', {
          items: [
            {
              kind: 'automation',
              item: {
                id: 'cron-without-thread',
                kind: 'automation',
                title: 'Cron without thread',
                description: 'Every day',
                status: 'error',
                threadId: '',
              },
            },
          ],
        })
      );
    });

    const row = renderer!.root.findByProps({
      'data-sidebar-activity-automation': 'cron-without-thread',
    });
    expect(row.findAllByType('button')).toHaveLength(0);
    expect(nodeText(row)).toContain('Cron without thread');
  });

  it.each([
    { filter: 'all' as const, copy: 'No activity yet' },
    { filter: 'running' as const, copy: 'No running activity' },
    { filter: 'needs-attention' as const, copy: 'No activity needs attention' },
  ])('shows a concise empty state for $filter', ({ filter, copy }) => {
    useSidebarStore.setState({ isActivityMode: true, activityFilter: filter });
    act(() => {
      renderer = create(activityResults(filter, { items: [] }));
    });

    expect(renderer!.root.findByProps({ 'data-sidebar-activity-empty': true })).toBeDefined();
    expect(nodeText(renderer!.root)).toContain(copy);
  });

  it('focuses the retained radio selection and wraps Arrow/Home/End navigation', () => {
    const listeners = new Map<string, EventListener>();
    const documentStub: {
      activeElement: unknown;
      addEventListener: ReturnType<typeof vi.fn>;
      removeEventListener: ReturnType<typeof vi.fn>;
    } = {
      activeElement: null,
      addEventListener: vi.fn((type: string, listener: EventListener) =>
        listeners.set(type, listener)
      ),
      removeEventListener: vi.fn((type: string) => listeners.delete(type)),
    };
    const filters = ['all', 'running', 'needs-attention'] as const;
    const menuItems = filters.map((filter) => {
      const item = {
        disabled: false,
        focus: vi.fn(() => {
          documentStub.activeElement = item;
        }),
        click: vi.fn(),
        getAttribute: vi.fn((name: string) =>
          name === 'aria-checked'
            ? String(useSidebarStore.getState().activityFilter === filter)
            : null
        ),
      };
      return item;
    });
    const menuNode = {
      contains: vi.fn(() => false),
      querySelectorAll: vi.fn(() => menuItems),
    };
    const triggerNode = {
      contains: vi.fn(() => false),
      focus: vi.fn(() => {
        documentStub.activeElement = triggerNode;
      }),
    };
    vi.stubGlobal('document', documentStub);
    vi.stubGlobal('window', {
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      },
      cancelAnimationFrame: vi.fn(),
    });
    useSidebarStore.setState({ activityFilter: 'running', isActivityMode: true });

    act(() => {
      renderer = create(activityResults('running'), {
        createRefValue: (element) => {
          if (element.props['data-sidebar-activity-filter-trigger']) return triggerNode;
          if (element.props['data-sidebar-activity-menu']) return menuNode;
          return {};
        },
      });
    });
    const filterTrigger = renderer!.root.findByProps({
      'data-sidebar-activity-filter-trigger': true,
    });
    act(() => filterTrigger.props.onClick());
    const choices = renderer!.root.findAllByProps({ role: 'menuitemradio' });
    const menu = renderer!.root.findByProps({ role: 'menu' });

    expect(choices.map((choice) => choice.props['aria-checked'])).toEqual([false, true, false]);
    expect(menuItems[1].focus).toHaveBeenCalledOnce();

    const key = (value: string) => ({ key: value, preventDefault: vi.fn() });
    act(() => menu.props.onKeyDown(key('ArrowDown')));
    expect(documentStub.activeElement).toBe(menuItems[2]);
    act(() => menu.props.onKeyDown(key('ArrowDown')));
    expect(documentStub.activeElement).toBe(menuItems[0]);
    act(() => menu.props.onKeyDown(key('ArrowUp')));
    expect(documentStub.activeElement).toBe(menuItems[2]);
    act(() => menu.props.onKeyDown(key('Home')));
    expect(documentStub.activeElement).toBe(menuItems[0]);
    act(() => menu.props.onKeyDown(key('End')));
    expect(documentStub.activeElement).toBe(menuItems[2]);

    act(() =>
      listeners.get('keydown')?.({
        key: 'Escape',
        preventDefault: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      } as unknown as KeyboardEvent)
    );

    expect(renderer!.root.findAllByProps({ role: 'menu' })).toHaveLength(0);
    expect(triggerNode.focus).toHaveBeenCalledOnce();
  });

  it('selects focused menu items with Space and Enter', () => {
    const documentStub: { activeElement: unknown } & Record<string, unknown> = {
      activeElement: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const filters = ['all', 'running', 'needs-attention'] as const;
    const menuItems = filters.map((filter) => {
      const item = {
        disabled: false,
        focus: vi.fn(() => {
          documentStub.activeElement = item;
        }),
        click: vi.fn(() => {
          renderer!.root.findByProps({ 'data-sidebar-activity-filter': filter }).props.onClick();
        }),
        getAttribute: vi.fn((name: string) =>
          name === 'aria-checked'
            ? String(useSidebarStore.getState().activityFilter === filter)
            : null
        ),
      };
      return item;
    });
    vi.stubGlobal('document', documentStub);
    vi.stubGlobal('window', {
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0);
        return 1;
      },
      cancelAnimationFrame: vi.fn(),
    });
    useSidebarStore.setState({ activityFilter: 'all', isActivityMode: true });
    act(() => {
      renderer = create(activityResults('all'), {
        createRefValue: (element) => {
          if (element.props['data-sidebar-activity-filter-trigger']) {
            return { contains: vi.fn(() => false), focus: vi.fn() };
          }
          if (element.props['data-sidebar-activity-menu']) {
            return {
              contains: vi.fn(() => false),
              querySelectorAll: vi.fn(() => menuItems),
            };
          }
          return {};
        },
      });
    });
    const filterTrigger = renderer!.root.findByProps({
      'data-sidebar-activity-filter-trigger': true,
    });
    const key = (value: string) => ({ key: value, preventDefault: vi.fn() });

    act(() => filterTrigger.props.onClick());
    let menu = renderer!.root.findByProps({ role: 'menu' });
    act(() => menu.props.onKeyDown(key('ArrowDown')));
    act(() => menu.props.onKeyDown(key(' ')));
    expect(useSidebarStore.getState()).toMatchObject({
      activityFilter: 'running',
      isActivityMode: true,
    });

    act(() => filterTrigger.props.onClick());
    menu = renderer!.root.findByProps({ role: 'menu' });
    act(() => menu.props.onKeyDown(key('End')));
    act(() => menu.props.onKeyDown(key('Enter')));
    expect(useSidebarStore.getState()).toMatchObject({
      activityFilter: 'needs-attention',
      isActivityMode: true,
    });
  });

  // Production break caught: closing a filtered surface by rebuilding ordinary data can lose
  // collapsed partitions, ordering mode, or the selected conversation.
  it('Back restores pinned, project, and Recent without mutating ordinary sidebar state', () => {
    const pinned = session('Pinned conversation', { pinned: true });
    const projectSession = session('Project conversation', {
      projectId: project.id,
      workspaceKind: 'project',
      workspaceRoot: project.rootPath,
    });
    const recent = session('Recent conversation');
    const sessions = [pinned, projectSession, recent];
    const collapsedGroups = { [project.id]: false };
    const collapsedSections = { pinned: false, projects: false, recent: false };
    useSidebarStore.setState({
      activityFilter: 'running',
      isActivityMode: true,
      organizeMode: 'projects',
      collapsedGroups,
      collapsedSections,
    });

    const props = contentProps({
      sessions,
      profileHandoffWorkflows: [],
      projects: [project],
      currentSessionId: recent.id,
      automations: [],
      taskStatusBySessionId: { [pinned.id]: 'running' },
    });
    const activityProjectionForBack = buildSidebarProjection({
      sessions,
      projects: [project],
      activityFilter: 'running',
      taskStatusBySessionId: { [pinned.id]: 'running' },
    });
    act(() => {
      renderer = create(
        activityResults('running', {
          items: activityProjectionForBack.activityItems,
          onBack: useSidebarStore.getState().closeActivity,
        })
      );
    });
    expect(renderer!.root.findByProps({ 'data-sidebar-activity-back': true })).toBeDefined();

    act(() => renderer!.root.findByProps({ 'data-sidebar-activity-back': true }).props.onClick());
    const ordinaryHtml = renderToStaticMarkup(<SidebarContent {...props} />);

    expect(useSidebarStore.getState()).toMatchObject({
      isActivityMode: false,
      activityFilter: 'running',
      organizeMode: 'projects',
      collapsedGroups,
      collapsedSections,
    });
    expect(ordinaryHtml).toContain('data-sidebar-section="pinned"');
    expect(ordinaryHtml).toContain('data-sidebar-section="projects"');
    expect(ordinaryHtml).toContain(projectSession.title);
    expect(ordinaryHtml).toContain(recent.title);
    expect(sessions.map((item) => item.id)).toEqual([pinned.id, projectSession.id, recent.id]);
  });
});
