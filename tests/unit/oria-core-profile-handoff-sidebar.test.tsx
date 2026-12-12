import { act, create, type RenderedTree } from '../helpers/render-tree';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ProjectItem,
} from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import {
  buildSidebarProjection,
  profileHandoffCollapseKey,
} from '../../src/widgets/codex-shell/model/sidebar-projection';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { ProfileHandoffWorkflowGroup } from '../../src/widgets/codex-shell/ui/ProfileHandoffWorkflowGroup';
import { ProfileHandoffWorkflowMenu } from '../../src/widgets/codex-shell/ui/ProfileHandoffWorkflowMenu';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';

const settings = { language: 'en' } as AppSettings;

const projectA: ProjectItem = {
  id: 'project-a',
  name: 'Project A',
  rootPath: '/workspace/a',
  description: '',
  createdAt: new Date('2026-08-14T00:00:00Z'),
  updatedAt: new Date('2026-08-14T00:00:00Z'),
};

const projectB: ProjectItem = {
  ...projectA,
  id: 'project-b',
  name: 'Project B',
  rootPath: '/workspace/b',
};

function session(
  id: string,
  title: string,
  profile: string | null,
  storedSessionId: string,
  overrides: Partial<ChatSession> = {}
): ChatSession {
  return {
    id,
    storedSessionId,
    title,
    description: `${title} description`,
    updatedAt: new Date('2026-08-14T10:00:00Z'),
    messages: [],
    mode: 'act',
    oriaCoreProfile: profile,
    workspaceKind: 'projectless',
    ...overrides,
  };
}

const root = session('public-root', 'Diagnose business issue', null, 'stored-shared', {
  projectId: projectA.id,
  workspaceKind: 'project',
  updatedAt: new Date('2026-08-14T10:00:00Z'),
});
const compliance = session(
  'oria-core-profile:compliance:public-review',
  'Compliance assessment',
  'compliance',
  'stored-shared',
  {
    projectId: projectB.id,
    workspaceKind: 'project',
    pinned: true,
    updatedAt: new Date('2026-08-14T11:00:00Z'),
  }
);
const qa = session('oria-core-profile:qa:public-qa', 'Regression testing', 'qa', 'stored-qa', {
  updatedAt: new Date('2026-08-14T12:00:00Z'),
});

const workflow: ConversationProfileHandoffWorkflow = {
  workflowId: 'workflow-appointments',
  title: 'Appointment conversion debugging',
  root: { profile: null, storedSessionId: 'stored-shared' },
  archivedAt: null,
  segments: [
    {
      sessionId: root.id,
      durable: { profile: null, storedSessionId: 'stored-shared' },
      handoffId: null,
      from: null,
      ordinal: 0,
      title: root.title,
      profileAvailable: true,
      deleted: false,
    },
    {
      sessionId: compliance.id,
      durable: { profile: 'compliance', storedSessionId: 'stored-shared' },
      handoffId: 'handoff-compliance',
      from: { profile: null, storedSessionId: 'stored-shared' },
      ordinal: 1,
      title: compliance.title,
      profileAvailable: true,
      deleted: false,
    },
    {
      sessionId: qa.id,
      durable: { profile: 'qa', storedSessionId: 'stored-qa' },
      handoffId: 'handoff-qa',
      from: { profile: 'compliance', storedSessionId: 'stored-shared' },
      ordinal: 2,
      title: qa.title,
      profileAvailable: true,
      deleted: false,
    },
  ],
};

const projectlessRoot = { ...root, projectId: undefined, workspaceKind: 'projectless' as const };
const projectlessWorkflow: ConversationProfileHandoffWorkflow = {
  ...workflow,
  workflowId: 'workflow-projectless',
  root: { profile: null, storedSessionId: projectlessRoot.storedSessionId! },
  segments: workflow.segments.map((segment, index) =>
    index === 0 ? { ...segment, sessionId: projectlessRoot.id } : segment
  ),
};

function sidebarProps(overrides: Record<string, unknown> = {}) {
  return {
    sessions: [root, compliance, qa],
    profileHandoffWorkflows: [workflow],
    projects: [projectA, projectB],
    currentSessionId: qa.id,
    settings,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onContextMenu: vi.fn(),
    onProjectContextMenu: vi.fn(),
    onSelectProject: vi.fn(),
    onCreateProject: vi.fn(),
    ...overrides,
  };
}

const mountedRenderers: RenderedTree[] = [];

function mount(element: ReactElement): RenderedTree {
  let renderer!: RenderedTree;
  act(() => {
    renderer = create(element);
  });
  mountedRenderers.push(renderer);
  return renderer;
}

afterEach(() => {
  for (const renderer of mountedRenderers.splice(0)) {
    act(() => renderer.unmount());
  }
  useSidebarStore.setState({
    organizeMode: 'projects',
    activityFilter: 'all',
    isActivityMode: false,
    collapsedGroups: {},
    collapsedSections: {},
    chatSearchOpen: false,
    threadSortKey: 'updated_at',
  });
});

describe('Oria Core profile handoff sidebar projection', () => {
  it('places one workflow at the exact root project position and suppresses every member elsewhere', () => {
    const ordinary = session('ordinary', 'Ordinary conversation', null, 'ordinary', {
      projectId: projectA.id,
      workspaceKind: 'project',
      updatedAt: new Date('2026-08-14T09:00:00Z'),
    });
    const projection = buildSidebarProjection({
      sessions: [ordinary, root, compliance, qa],
      projects: [projectA, projectB],
      profileHandoffWorkflows: [workflow],
    });

    expect(projection.workflowGroups).toHaveLength(1);
    expect(projection.workflowGroups[0]?.workflow.workflowId).toBe(workflow.workflowId);
    expect(projection.workflowGroups[0]?.segments.map((item) => item.session?.id ?? null)).toEqual([
      root.id,
      compliance.id,
      qa.id,
    ]);
    expect(projection.ungroupedSessions.map((item) => item.id)).toEqual([ordinary.id]);
    expect(projection.pinnedSessions).toEqual([]);
    expect(
      projection.projectGroups.map((group) => ({
        projectId: group.projectId,
        sessions: group.sessions.map((item) => item.id),
        workflows: group.workflowGroups.map((item) => item.workflow.workflowId),
        items: group.items.map((item) =>
          item.kind === 'workflow' ? item.group.workflow.workflowId : item.session.id
        ),
      }))
    ).toEqual([
      {
        projectId: projectA.id,
        sessions: [ordinary.id],
        workflows: [workflow.workflowId],
        items: [workflow.workflowId, ordinary.id],
      },
      { projectId: projectB.id, sessions: [], workflows: [], items: [] },
    ]);
    expect(projection.recentSessions).toEqual([]);
  });

  it('uses profile-qualified durable identity when raw stored IDs collide', () => {
    const projection = buildSidebarProjection({
      sessions: [root, compliance, qa],
      projects: [projectA, projectB],
      profileHandoffWorkflows: [workflow],
    });

    expect(projection.workflowGroups[0]?.segments[0]?.session?.id).toBe(root.id);
    expect(projection.workflowGroups[0]?.segments[1]?.session?.id).toBe(compliance.id);
  });

  it('rejects a stale public segment id that points at the wrong Profile identity', () => {
    const stale = {
      ...workflow,
      segments: workflow.segments.map((segment, index) =>
        index === 1 ? { ...segment, sessionId: root.id } : segment
      ),
    };
    const projection = buildSidebarProjection({
      sessions: [root, compliance, qa],
      projects: [projectA, projectB],
      profileHandoffWorkflows: [stale],
    });

    expect(projection.workflowGroups[0]?.segments[1]?.session?.id).toBe(compliance.id);
  });

  it('keeps a projectless workflow inside the conversations placement and preserves root ordering', () => {
    const newer = session('newer', 'Newer ordinary', null, 'newer', {
      updatedAt: new Date('2026-08-14T13:00:00Z'),
    });
    const older = session('older', 'Older ordinary', null, 'older', {
      updatedAt: new Date('2026-08-14T08:00:00Z'),
    });
    const projection = buildSidebarProjection({
      sessions: [newer, projectlessRoot, compliance, qa, older],
      projects: [],
      profileHandoffWorkflows: [projectlessWorkflow],
    });

    expect(
      projection.recentItems.map((item) =>
        item.kind === 'workflow' ? item.group.workflow.workflowId : item.session.id
      )
    ).toEqual([newer.id, projectlessWorkflow.workflowId, older.id]);
    expect(projection.recentSessions.map((item) => item.id)).toEqual([newer.id, older.id]);

    const html = renderToStaticMarkup(
      <SidebarContent
        {...sidebarProps({
          sessions: [newer, projectlessRoot, compliance, qa, older],
          profileHandoffWorkflows: [projectlessWorkflow],
          projects: [],
          currentSessionId: '',
        })}
      />
    );
    expect(html.indexOf(newer.title)).toBeLessThan(html.indexOf(projectlessWorkflow.title));
    expect(html.indexOf(projectlessWorkflow.title)).toBeLessThan(html.indexOf(older.title));
    expect(html.match(/Compliance assessment/g)).toHaveLength(1);
  });

  it('keeps branch handoffs flat in global ordinal order while retaining the exact source edge', () => {
    const branch = {
      ...workflow.segments[2]!,
      sessionId: 'public-branch',
      durable: { profile: 'legal', storedSessionId: 'stored-legal' },
      handoffId: 'handoff-legal',
      from: workflow.segments[0]!.durable,
      ordinal: 3,
      title: 'Legal branch',
    };
    const branched = { ...workflow, segments: [...workflow.segments, branch] };
    const projection = buildSidebarProjection({
      sessions: [
        root,
        compliance,
        qa,
        session('public-branch', 'Legal branch', 'legal', 'stored-legal'),
      ],
      projects: [projectA, projectB],
      profileHandoffWorkflows: [branched],
    });

    expect(projection.workflowGroups[0]?.segments.map((item) => item.segment.ordinal)).toEqual([
      0, 1, 2, 3,
    ]);
    expect(projection.workflowGroups[0]?.segments[3]?.sourceOrdinal).toBe(0);
  });
});

describe('Oria Core profile handoff workflow rows', () => {
  it('renders A-to-B-to-C as three same-depth segments with agent and source labels only', () => {
    const projection = buildSidebarProjection({
      sessions: [root, compliance, qa],
      projects: [projectA, projectB],
      profileHandoffWorkflows: [workflow],
    });
    const renderer = mount(
      <ProfileHandoffWorkflowGroup
        group={projection.workflowGroups[0]!}
        currentSessionId={qa.id}
        language="en"
        taskStatusBySessionId={{ [qa.id]: 'running' }}
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
      />
    );

    const segments = renderer.root.findAll(
      (node) => node.props['data-testid'] === 'profile-handoff-segment'
    );
    expect(segments).toHaveLength(3);
    expect(segments.map((row) => row.props['data-depth'])).toEqual(['1', '1', '1']);
    expect(renderer.root.findAllByProps({ children: 'Compliance Agent' })).toHaveLength(1);
    expect(renderer.root.findAllByProps({ children: 'From 1' })).toHaveLength(1);
    expect(renderer.root.findAllByProps({ children: 'stored-shared' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-thread-task-status': 'running' })).toHaveLength(1);
  });

  it('uses a workflow-scoped collapse key and re-expands for exact active navigation', () => {
    const projection = buildSidebarProjection({
      sessions: [root, compliance, qa],
      projects: [projectA, projectB],
      profileHandoffWorkflows: [workflow],
    });
    const key = profileHandoffCollapseKey(workflow.workflowId);
    useSidebarStore.setState({ collapsedGroups: { [key]: true, [root.id]: true } });

    const renderer = mount(
      <ProfileHandoffWorkflowGroup
        group={projection.workflowGroups[0]!}
        currentSessionId="outside-workflow"
        language="en"
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
      />
    );

    expect(useSidebarStore.getState().collapsedGroups[key]).toBe(true);
    act(() => {
      renderer.update(
        <ProfileHandoffWorkflowGroup
          group={projection.workflowGroups[0]!}
          currentSessionId={compliance.id}
          language="en"
          onSelect={vi.fn()}
          onContextMenu={vi.fn()}
        />
      );
    });

    expect(useSidebarStore.getState().collapsedGroups[key]).toBeUndefined();
    expect(useSidebarStore.getState().collapsedGroups[root.id]).toBe(true);
  });

  it('opens the pinned segment menu and manages exact surviving segments while keeping subagent details in the radar', () => {
    const projection = buildSidebarProjection({
      sessions: [root, compliance, qa],
      projects: [projectA, projectB],
      profileHandoffWorkflows: [workflow],
    });
    const onContextMenu = vi.fn();
    const onToggleSelection = vi.fn();
    const renderer = mount(
      <ProfileHandoffWorkflowGroup
        group={projection.workflowGroups[0]!}
        currentSessionId=""
        language="en"
        subagentSummaryBySessionId={{
          [compliance.id]: {
            total: 1,
            queued: 0,
            running: 1,
            needsAttention: 0,
            finished: 0,
          },
        }}
        isManagingConversations
        selectedSessionIds={new Set([compliance.id])}
        onToggleConversationSelection={onToggleSelection}
        onSelect={vi.fn()}
        onContextMenu={onContextMenu}
      />
    );

    const selected = renderer.root.findByProps({ 'data-conversation-selection': compliance.id });
    expect(selected.props['aria-checked']).toBe(true);
    act(() => selected.props.onClick());
    expect(onToggleSelection).toHaveBeenCalledWith(compliance.id);
    expect(renderer.root.findAllByProps({ 'data-sidebar-subagent-summary': true })).toHaveLength(0);

    act(() => {
      renderer.update(
        <ProfileHandoffWorkflowGroup
          group={projection.workflowGroups[0]!}
          currentSessionId=""
          language="en"
          onSelect={vi.fn()}
          onContextMenu={onContextMenu}
        />
      );
    });
    const pinned = renderer.root.findByProps({ 'data-sidebar-session-id': compliance.id });
    expect(pinned.findByProps({ 'data-sidebar-pin-indicator': true })).toBeTruthy();
    const more = pinned.findByProps({ 'data-sidebar-thread-more': true });
    const click = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
    act(() => more.props.onClick(click));
    expect(click.preventDefault).toHaveBeenCalledOnce();
    expect(click.stopPropagation).toHaveBeenCalledOnce();
    expect(onContextMenu).toHaveBeenCalledExactlyOnceWith(click, compliance.id);
  });

  it('renders unavailable and tombstone segments explicitly and never selects them', () => {
    const unavailableWorkflow: ConversationProfileHandoffWorkflow = {
      ...workflow,
      segments: [
        workflow.segments[0]!,
        {
          ...workflow.segments[1]!,
          sessionId: null,
          profileAvailable: false,
          title: 'Compliance assessment',
        },
        {
          ...workflow.segments[2]!,
          sessionId: null,
          deleted: true,
          title: 'Source conversation deleted',
        },
      ],
    };
    const projection = buildSidebarProjection({
      sessions: [root],
      projects: [projectA],
      profileHandoffWorkflows: [unavailableWorkflow],
    });
    const onSelect = vi.fn();
    const renderer = mount(
      <ProfileHandoffWorkflowGroup
        group={projection.workflowGroups[0]!}
        currentSessionId=""
        language="en"
        onSelect={onSelect}
        onContextMenu={vi.fn()}
      />
    );

    expect(renderer.root.findAllByProps({ children: 'Profile unavailable' })).toHaveLength(1);
    expect(renderer.root.findAllByProps({ children: 'Source conversation deleted' })).toHaveLength(
      1
    );
    const disabled = renderer.root.findAll(
      (node) => node.type === 'button' && node.props['data-profile-handoff-unavailable']
    );
    expect(disabled).toHaveLength(2);
    expect(disabled.every((button) => button.props.disabled === true)).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('keeps the active workflow menu limited to rename and archive', () => {
    const renderer = mount(
      <ProfileHandoffWorkflowMenu
        workflowId={workflow.workflowId}
        title={workflow.title}
        language="en"
        onRename={vi.fn()}
        onArchive={vi.fn()}
      />
    );
    const trigger = renderer.root.findByProps({ 'aria-label': 'Workflow actions' });
    act(() => trigger.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() }));
    const labels = renderer.root
      .findAll((node) => node.type === 'button' && typeof node.props.children !== 'undefined')
      .map((node) => node.props['data-profile-handoff-workflow-action'])
      .filter(Boolean);
    expect(labels).toEqual(['rename', 'archive']);
    expect(
      renderer.root.findAllByProps({ 'data-profile-handoff-workflow-action': 'delete' })
    ).toEqual([]);
  });
});
