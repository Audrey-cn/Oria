import { act, create, type RenderedTree } from '../helpers/render-tree';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ProjectItem,
} from '../../src/entities/session';
import {
  buildSidebarProjection,
  type SidebarConversationItem,
  type SidebarProjectGroup,
  type SidebarProjection,
} from '../../src/widgets/codex-shell/model/sidebar-projection';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { ProjectGroup } from '../../src/widgets/codex-shell/ui/ProjectGroup';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';
import { CodexSidebar } from '../../src/widgets/codex-shell/ui/CodexSidebar';
import type { AppSettings } from '../../src/types';

vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>();
  const patched = { ...actual, createPortal: (node: ReactNode) => node as never };
  return { ...patched, default: patched };
});

const mountedRenderers: RenderedTree[] = [];

afterEach(() => {
  for (const renderer of mountedRenderers.splice(0)) {
    act(() => renderer.unmount());
  }
  vi.unstubAllGlobals();
  useSidebarStore.setState({ collapsedGroups: {} });
});

function session(id: string, overrides: Partial<ChatSession>): ChatSession {
  return {
    id,
    storedSessionId: `stored-${id}`,
    title: id,
    description: `${id} description`,
    updatedAt: new Date('2026-08-20T10:00:00Z'),
    messages: [],
    mode: 'act',
    oriaCoreProfile: 'primary',
    ...overrides,
  };
}

function project(id: string, rootPath: string, profile: string | null = 'primary'): ProjectItem {
  return {
    id,
    name: id,
    rootPath,
    profile,
    description: `${id} description`,
    createdAt: new Date('2026-08-01T00:00:00Z'),
    updatedAt: new Date('2026-08-20T00:00:00Z'),
  };
}

function logicalProject(
  id: string,
  rootPath: string,
  bindings: readonly { projectId: string; profile: string | null }[]
): ProjectItem & {
  bindings: readonly { projectId: string; profile: string | null }[];
} {
  return {
    ...project(id, rootPath, bindings[0]?.profile ?? null),
    bindings,
  };
}

function conversationItemIdentity(item: SidebarConversationItem): string {
  return item.kind === 'session'
    ? `session:${item.session.id}`
    : `workflow:${item.group.workflow.workflowId}`;
}

function allVisibleIdentities(projection: SidebarProjection): string[] {
  return [
    ...projection.pinnedItems,
    ...projection.projectGroups.flatMap((group) => group.items),
    ...projection.recentItems,
  ].map(conversationItemIdentity);
}

function findGroupContainingSession(
  projection: SidebarProjection,
  sessionId: string
): SidebarProjectGroup | undefined {
  return projection.projectGroups.find((group) =>
    group.sessions.some((item) => item.id === sessionId)
  );
}

const persistedProject = project('persisted-project', '/workspace/persisted');
const matchingReAddedProject = project('real-project', '/workspace/recovered');
const differentProfileSameRootProject = project(
  'different-profile-project',
  '/workspace/recovered',
  'secondary'
);

const pinnedProjectSession = session('pinned-project', {
  pinned: true,
  projectId: persistedProject.id,
  workspaceKind: 'project',
  workspaceRoot: persistedProject.rootPath,
  updatedAt: new Date('2026-08-20T18:00:00Z'),
});
const pinnedProjectlessSession = session('pinned-projectless', {
  pinned: true,
  workspaceKind: 'projectless',
  updatedAt: new Date('2026-08-20T17:00:00Z'),
});
const projectlessSession = session('projectless', {
  workspaceKind: 'projectless',
  updatedAt: new Date('2026-08-20T16:00:00Z'),
});
const persistedProjectSession = session('persisted-project-session', {
  projectId: persistedProject.id,
  workspaceKind: 'project',
  workspaceRoot: persistedProject.rootPath,
  updatedAt: new Date('2026-08-20T15:00:00Z'),
});
const orphanRootSession = session('orphan-root', {
  projectId: null,
  workspaceKind: 'project',
  workspaceRoot: '/workspace/./recovered/',
  updatedAt: new Date('2026-08-20T14:00:00Z'),
});
const orphanIdSession = session('orphan-id', {
  projectId: 'removed-id-project',
  workspaceKind: 'project',
  updatedAt: new Date('2026-08-20T13:00:00Z'),
});
const workflowRoot = session('pinned-workflow-root', {
  pinned: true,
  projectId: persistedProject.id,
  workspaceKind: 'project',
  workspaceRoot: persistedProject.rootPath,
  updatedAt: new Date('2026-08-20T12:00:00Z'),
});
const workflowMember = session('pinned-workflow-member', {
  projectId: persistedProject.id,
  workspaceKind: 'project',
  workspaceRoot: persistedProject.rootPath,
  updatedAt: new Date('2026-08-20T12:30:00Z'),
});

const pinnedWorkflow: ConversationProfileHandoffWorkflow = {
  workflowId: 'pinned-profile-handoff',
  title: 'Pinned profile handoff',
  root: { profile: 'primary', storedSessionId: workflowRoot.storedSessionId! },
  archivedAt: null,
  segments: [
    {
      sessionId: workflowRoot.id,
      durable: { profile: 'primary', storedSessionId: workflowRoot.storedSessionId! },
      handoffId: null,
      from: null,
      ordinal: 0,
      title: workflowRoot.title,
      profileAvailable: true,
      deleted: false,
    },
    {
      sessionId: workflowMember.id,
      durable: { profile: 'primary', storedSessionId: workflowMember.storedSessionId! },
      handoffId: 'handoff-review',
      from: { profile: 'primary', storedSessionId: workflowRoot.storedSessionId! },
      ordinal: 1,
      title: workflowMember.title,
      profileAvailable: true,
      deleted: false,
    },
  ],
};

const sessions = [
  pinnedProjectSession,
  pinnedProjectlessSession,
  projectlessSession,
  persistedProjectSession,
  orphanRootSession,
  orphanIdSession,
  workflowRoot,
  workflowMember,
];

function buildContract(projects: ProjectItem[]): SidebarProjection {
  return buildSidebarProjection({
    sessions,
    projects,
    profileHandoffWorkflows: [pinnedWorkflow],
  });
}

describe('Codex-compatible sidebar conversation partitions', () => {
  it('coalesces exact and stale project sessions under one canonical logical project', () => {
    const visibleProject = logicalProject('logical-app', '/repo/app', [
      { projectId: 'launch-id', profile: null },
      { projectId: 'work-id', profile: 'work' },
    ]);
    const launch = session('launch', {
      projectId: 'launch-id',
      workspaceKind: 'project',
      workspaceRoot: '/repo/app',
      oriaCoreProfile: null,
    });
    const stale = session('stale', {
      projectId: 'old-id',
      workspaceKind: 'project',
      workspaceRoot: '/repo/app/./',
      oriaCoreProfile: 'work',
    });

    const result = buildSidebarProjection({
      sessions: [launch, stale],
      projects: [visibleProject],
    });

    expect(result.projectGroups).toHaveLength(1);
    expect(result.projectGroups[0]).toMatchObject({
      projectId: visibleProject.id,
      source: 'persisted',
    });
    expect(result.projectGroups[0]!.sessions.map((item) => item.id)).toEqual(['launch', 'stale']);
    expect(result.projectGroups[0]!.sessions.map((item) => item.oriaCoreProfile)).toEqual([
      null,
      'work',
    ]);
  });

  it('coalesces a raw UNC session cwd under a canonical UNC logical project', () => {
    const visibleProject = logicalProject('logical-unc', '//server/share/repo', [
      { projectId: 'current-id', profile: 'work' },
    ]);
    const historical = session('historical-unc', {
      projectId: 'historical-id',
      workspaceKind: 'project',
      workspaceRoot: '\\\\server\\share\\repo',
      oriaCoreProfile: 'work',
    });

    const result = buildSidebarProjection({
      sessions: [historical],
      projects: [visibleProject],
    });

    expect(result.projectGroups).toHaveLength(1);
    expect(findGroupContainingSession(result, historical.id)).toMatchObject({
      projectId: visibleProject.id,
      source: 'persisted',
    });
  });

  it('prefers an exact Profile binding over a different logical project at the session root', () => {
    const boundProject = logicalProject('logical-bound', '/repo/bound', [
      { projectId: 'work-id', profile: 'work' },
    ]);
    const rootProject = logicalProject('logical-root', '/repo/current', [
      { projectId: 'other-id', profile: 'work' },
    ]);
    const moved = session('moved', {
      projectId: 'work-id',
      workspaceKind: 'project',
      workspaceRoot: '/repo/current',
      oriaCoreProfile: 'work',
    });

    const result = buildSidebarProjection({
      sessions: [moved],
      projects: [boundProject, rootProject],
    });

    expect(findGroupContainingSession(result, moved.id)?.projectId).toBe(boundProject.id);
    expect(
      result.projectGroups.find((group) => group.projectId === rootProject.id)?.sessions
    ).toEqual([]);
  });

  it('ignores a stale logical visible-ID collision and resolves the canonical root', () => {
    const correctProject = logicalProject('logical-correct', '/repo/correct', [
      { projectId: 'correct-current', profile: 'work' },
    ]);
    const collidingProject = logicalProject('historical-raw-id', '/repo/other', [
      { projectId: 'other-current', profile: 'work' },
    ]);
    const historical = session('historical', {
      projectId: 'historical-raw-id',
      workspaceKind: 'project',
      workspaceRoot: '/repo/correct/./',
      oriaCoreProfile: 'work',
    });

    const result = buildSidebarProjection({
      sessions: [historical],
      projects: [correctProject, collidingProject],
    });

    expect(findGroupContainingSession(result, historical.id)?.projectId).toBe(correctProject.id);
    expect(
      result.projectGroups.find((group) => group.projectId === collidingProject.id)?.sessions
    ).toEqual([]);
  });

  it('preserves visible and raw ID compatibility for a genuine non-Hermes project', () => {
    const legacyProject = project('legacy-ui-id', '/repo/legacy', 'work');
    legacyProject.oriaCoreProjectId = 'legacy-raw-id';
    const legacySession = session('legacy-session', {
      projectId: 'legacy-raw-id',
      workspaceKind: 'project',
      workspaceRoot: '/repo/moved',
      oriaCoreProfile: 'work',
    });

    const result = buildSidebarProjection({
      sessions: [legacySession],
      projects: [legacyProject],
    });

    expect(findGroupContainingSession(result, legacySession.id)?.projectId).toBe(legacyProject.id);
  });

  it('uses explicit scope before cwd and canonical root for stale or legacy project ids', () => {
    const exact = project('exact-ui-id', '/workspace/moved', 'primary');
    exact.oriaCoreProjectId = 'p_repo';
    const sameRawIdOtherProfile = project('secondary-ui-id', '/workspace/secondary', 'secondary');
    sameRawIdOtherProfile.oriaCoreProjectId = 'p_repo';
    const projectless = session('private-cwd-projectless', {
      workspaceKind: 'projectless',
      workspaceRoot: exact.rootPath,
      projectId: null,
    });
    const durable = session('durable-project-id', {
      workspaceKind: 'project',
      workspaceRoot: '/workspace/old-location',
      projectId: 'p_repo',
    });
    const legacy = session('legacy-null-id', {
      workspaceKind: 'project',
      workspaceRoot: exact.rootPath,
      projectId: null,
    });
    const malformedNew = session('wrong-non-null-id', {
      workspaceKind: 'project',
      workspaceRoot: exact.rootPath,
      projectId: 'p_other',
    });

    const result = buildSidebarProjection({
      sessions: [projectless, durable, legacy, malformedNew],
      projects: [exact, sameRawIdOtherProfile],
    });
    const exactGroup = result.projectGroups.find((group) => group.projectId === exact.id);
    const otherProfileGroup = result.projectGroups.find(
      (group) => group.projectId === sameRawIdOtherProfile.id
    );

    expect(result.recentSessions.map((item) => item.id)).toEqual(['private-cwd-projectless']);
    expect(exactGroup?.sessions.map((item) => item.id).sort()).toEqual([
      'durable-project-id',
      'legacy-null-id',
      'wrong-non-null-id',
    ]);
    expect(otherProfileGroup?.sessions).toEqual([]);
    expect(findGroupContainingSession(result, 'wrong-non-null-id')?.source).toBe('persisted');
  });

  it('keeps removed projects with different durable IDs separate even when cwd is reused', () => {
    const first = session('removed-first', {
      workspaceKind: 'project',
      projectId: 'p_removed_first',
      workspaceRoot: '/workspace/reused',
    });
    const second = session('removed-second', {
      workspaceKind: 'project',
      projectId: 'p_removed_second',
      workspaceRoot: '/workspace/reused',
    });

    const result = buildSidebarProjection({ sessions: [first, second], projects: [] });

    expect(result.projectGroups.map((group) => group.sessions.map((item) => item.id))).toEqual([
      ['removed-first'],
      ['removed-second'],
    ]);
  });

  it('keeps standalone pinned sessions out of project groups and Recent', () => {
    const projection = buildContract([persistedProject]);

    expect(projection.pinnedSessions.map((item) => item.id)).toEqual([
      'pinned-project',
      'pinned-projectless',
    ]);
    expect(projection.recentSessions.map((item) => item.id)).toEqual(['projectless']);
  });

  it('projects the complete base fixture into exact exclusive visible identities', () => {
    const projection = buildContract([persistedProject]);

    expect(allVisibleIdentities(projection).sort()).toEqual([
      'session:orphan-id',
      'session:orphan-root',
      'session:persisted-project-session',
      'session:pinned-project',
      'session:pinned-projectless',
      'session:projectless',
      'workflow:pinned-profile-handoff',
    ]);
  });

  it('places both pinned sessions and the collapsed workflow in pinned items', () => {
    const projection = buildContract([persistedProject]);

    expect(projection.pinnedItems.map(conversationItemIdentity).sort()).toEqual([
      'session:pinned-project',
      'session:pinned-projectless',
      'workflow:pinned-profile-handoff',
    ]);
  });

  it('identifies the persisted project group from production output', () => {
    const projection = buildContract([persistedProject]);
    const persistedGroup = projection.projectGroups.find(
      (group) => group.projectId === persistedProject.id
    );

    expect(persistedGroup?.source).toBe('persisted');
    expect(persistedGroup?.sessions.map((item) => item.id)).toContain(persistedProjectSession.id);
  });

  it('renders every conversation identity in exactly one visible partition', () => {
    const identities = allVisibleIdentities(buildContract([persistedProject]));

    expect(identities).toHaveLength(new Set(identities).size);
  });

  it('recovers project sessions with a root path instead of overflowing them into Recent', () => {
    const projection = buildContract([persistedProject]);
    const recovered = findGroupContainingSession(projection, orphanRootSession.id);

    expect(recovered?.source).toBe('recovered');
    expect(recovered?.rootPath).toBe(orphanRootSession.workspaceRoot);
    expect(recovered?.canRestore).toBe(true);
    expect(recovered?.profile).toBe('primary');
    expect(recovered?.sessions.map((item) => item.id)).toContain(orphanRootSession.id);
    expect(projection.recentSessions.map((item) => item.id)).not.toContain(orphanRootSession.id);
  });

  it('recovers project sessions that retain only a project id', () => {
    const projection = buildContract([persistedProject]);
    const recovered = findGroupContainingSession(projection, orphanIdSession.id);

    expect(recovered?.source).toBe('recovered');
    expect(recovered?.projectId).toBe(orphanIdSession.projectId);
    expect(recovered?.canRestore).toBe(false);
    expect(recovered?.sessions.map((item) => item.id)).toContain(orphanIdSession.id);
    expect(projection.recentSessions.map((item) => item.id)).not.toContain(orphanIdSession.id);
  });

  it('attaches an orphan root to its canonical project regardless of display Profile', () => {
    const projection = buildContract([persistedProject, differentProfileSameRootProject]);
    const differentProfileGroup = projection.projectGroups.find(
      (group) => group.projectId === differentProfileSameRootProject.id
    );

    expect(differentProfileGroup?.sessions.map((item) => item.id)).toContain(orphanRootSession.id);
    expect(findGroupContainingSession(projection, orphanRootSession.id)?.source).toBe('persisted');
  });

  it('reattaches a recovered root to a matching persisted project after re-add', () => {
    const projection = buildContract([persistedProject, matchingReAddedProject]);
    const restored = projection.projectGroups.find(
      (group) => group.projectId === matchingReAddedProject.id
    );

    expect(restored?.source).toBe('persisted');
    expect(restored?.sessions.map((item) => item.id)).toContain(orphanRootSession.id);
    expect(projection.recentSessions.map((item) => item.id)).not.toContain(orphanRootSession.id);
  });

  it('shows a pinned profile-handoff workflow only once as a pinned collapsed row', () => {
    const projection = buildContract([persistedProject]);
    const pinnedIdentity = `workflow:${pinnedWorkflow.workflowId}`;
    const nonPinnedIdentities = [
      ...projection.projectGroups.flatMap((group) => group.items),
      ...projection.recentItems,
    ].map(conversationItemIdentity);
    const standaloneVisibleSessionIds = allVisibleIdentities(projection)
      .filter((identity) => identity.startsWith('session:'))
      .map((identity) => identity.slice('session:'.length));

    expect(projection.pinnedItems.map(conversationItemIdentity)).toContain(pinnedIdentity);
    expect(nonPinnedIdentities).not.toContain(pinnedIdentity);
    expect(standaloneVisibleSessionIds).not.toContain(workflowRoot.id);
    expect(standaloneVisibleSessionIds).not.toContain(workflowMember.id);
  });

  it('offers root-backed recovered groups through the existing add-project callback only', () => {
    const recovered = findGroupContainingSession(
      buildContract([persistedProject]),
      orphanRootSession.id
    )!;
    const onRestoreProject = vi.fn();
    const onSelectProject = vi.fn();
    const onProjectContextMenu = vi.fn();
    let renderer!: RenderedTree;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    act(() => {
      renderer = create(
        createElement(ProjectGroup, {
          group: recovered,
          currentSessionId: '',
          settings: { language: 'zh' } as AppSettings,
          onSelectProject,
          onProjectContextMenu,
          onRestoreProject,
          onSelect: vi.fn(),
          onContextMenu: vi.fn(),
        })
      );
    });
    mountedRenderers.push(renderer);

    expect(
      renderer.root.findByProps({ 'data-sidebar-project-title': true }).parent?.parent?.props.title
    ).toBeUndefined();
    const restore = renderer.root.findByProps({ 'aria-label': '重新添加项目' });
    act(() =>
      restore.props.onClick({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      })
    );

    expect(JSON.stringify(renderer.toJSON())).toContain('未添加');
    expect(onRestoreProject).toHaveBeenCalledWith({
      rootPath: orphanRootSession.workspaceRoot,
      name: 'recovered',
      profile: 'primary',
    });
    expect(onSelectProject).not.toHaveBeenCalled();
    expect(onProjectContextMenu).not.toHaveBeenCalled();
  });

  it('passes the exact recovered target through the public sidebar boundary', () => {
    const onCreateProject = vi.fn();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useSidebarStore.setState({ organizeMode: 'projects' });
    let renderer!: RenderedTree;

    act(() => {
      renderer = create(
        createElement(CodexSidebar, {
          sessions: [orphanRootSession],
          profileHandoffWorkflows: [],
          projects: [],
          automations: [],
          connectionGroups: [],
          taskStatusBySessionId: {},
          subagentSummaryBySessionId: {},
          queuedTurnCountBySessionId: {},
          pausedTurnQueueBySessionId: {},
          currentSessionId: '',
          settings: { language: 'zh' } as AppSettings,
          onSelect: vi.fn(),
          onNew: vi.fn(),
          onOpenSettings: vi.fn(),
          onCreateProject,
          onSelectProject: vi.fn(),
        })
      );
    });
    mountedRenderers.push(renderer);

    act(() => {
      renderer.root.findByProps({ 'aria-label': '重新添加项目' }).props.onClick({
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      });
    });

    expect(onCreateProject).toHaveBeenCalledWith({
      rootPath: orphanRootSession.workspaceRoot,
      name: 'recovered',
      profile: 'primary',
    });
  });

  it('keeps durable root key authority separate from cross-profile restore placement', () => {
    const memberOne = session('member-one', {
      storedSessionId: 'member-one-stored',
      workspaceKind: 'project',
      workspaceRoot: '/workspace/profile-a',
      oriaCoreProfile: 'profile-a',
    });
    const memberTwo = session('member-two', {
      storedSessionId: 'member-two-stored',
      workspaceKind: 'project',
      workspaceRoot: '/workspace/profile-b',
      oriaCoreProfile: 'profile-b',
    });
    const workflow: ConversationProfileHandoffWorkflow = {
      workflowId: 'durable-root-workflow',
      title: 'Durable root workflow',
      root: { profile: 'root-profile', storedSessionId: 'missing-durable-root' },
      archivedAt: null,
      segments: [
        {
          sessionId: memberOne.id,
          durable: { profile: 'profile-a', storedSessionId: memberOne.storedSessionId! },
          handoffId: null,
          from: null,
          ordinal: 0,
          title: memberOne.title,
          profileAvailable: true,
          deleted: false,
        },
        {
          sessionId: memberTwo.id,
          durable: { profile: 'profile-b', storedSessionId: memberTwo.storedSessionId! },
          handoffId: 'handoff-two',
          from: { profile: 'profile-a', storedSessionId: memberOne.storedSessionId! },
          ordinal: 1,
          title: memberTwo.title,
          profileAvailable: true,
          deleted: false,
        },
      ],
    };

    const before = buildSidebarProjection({
      sessions: [memberOne, memberTwo],
      projects: [],
      profileHandoffWorkflows: [workflow],
    });
    const after = buildSidebarProjection({
      sessions: [memberTwo],
      projects: [],
      profileHandoffWorkflows: [workflow],
    });

    expect(before.projectGroups[0]?.key).toBe('recovered:root-profile:missing-durable-root');
    expect(after.projectGroups[0]?.key).toBe(before.projectGroups[0]?.key);
    expect(before.projectGroups[0]).toMatchObject({
      profile: 'profile-a',
      rootPath: '/workspace/profile-a',
    });
    expect(after.projectGroups[0]).toMatchObject({
      profile: 'profile-b',
      rootPath: '/workspace/profile-b',
    });
  });

  it('fails explicitly for a standalone session without authoritative workspace identity', () => {
    const malformed = session('malformed-standalone', { workspaceKind: undefined });

    expect(() => buildSidebarProjection({ sessions: [malformed], projects: [] })).toThrow(
      /malformed-standalone.*workspaceKind/i
    );
  });

  it('fails explicitly for a workflow without authoritative workspace identity', () => {
    const malformed = session('malformed-workflow-member', { workspaceKind: undefined });
    const workflow: ConversationProfileHandoffWorkflow = {
      workflowId: 'malformed-workflow',
      title: 'Malformed workflow',
      root: { profile: 'primary', storedSessionId: malformed.storedSessionId! },
      archivedAt: null,
      segments: [
        {
          sessionId: malformed.id,
          durable: { profile: 'primary', storedSessionId: malformed.storedSessionId! },
          handoffId: null,
          from: null,
          ordinal: 0,
          title: malformed.title,
          profileAvailable: true,
          deleted: false,
        },
      ],
    };

    expect(() =>
      buildSidebarProjection({
        sessions: [malformed],
        projects: [],
        profileHandoffWorkflows: [workflow],
      })
    ).toThrow(/malformed-workflow.*workspaceKind/i);
  });

  it('projects every unpinned canonical row once in chronological mode', () => {
    const projection = buildSidebarProjection({
      sessions,
      projects: [persistedProject],
      profileHandoffWorkflows: [pinnedWorkflow],
      organizeMode: 'all-chats',
    });

    expect(projection.chronologicalItems.map(conversationItemIdentity).sort()).toEqual([
      'session:orphan-id',
      'session:orphan-root',
      'session:persisted-project-session',
      'session:projectless',
    ]);
    expect(projection.chronologicalItems.map(conversationItemIdentity)).not.toContain(
      'workflow:pinned-profile-handoff'
    );

    const titleSorted = buildSidebarProjection({
      sessions,
      projects: [persistedProject],
      profileHandoffWorkflows: [pinnedWorkflow],
      organizeMode: 'all-chats',
      sortKey: 'title',
    });
    expect(titleSorted.chronologicalItems.map(conversationItemIdentity)).toEqual([
      'session:orphan-id',
      'session:orphan-root',
      'session:persisted-project-session',
      'session:projectless',
    ]);
  });

  it('switches the public sidebar between chronological and project presentations', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const props = {
      sessions: [persistedProjectSession, projectlessSession],
      profileHandoffWorkflows: [],
      projects: [persistedProject],
      automations: [],
      connectionGroups: [],
      taskStatusBySessionId: {},
      subagentSummaryBySessionId: {},
      queuedTurnCountBySessionId: {},
      pausedTurnQueueBySessionId: {},
      currentSessionId: '',
      settings: { language: 'en' } as AppSettings,
      onSelect: vi.fn(),
      onNew: vi.fn(),
      onContextMenu: vi.fn(),
      onProjectContextMenu: vi.fn(),
      onSelectProject: vi.fn(),
      onCreateProject: vi.fn(),
    };

    useSidebarStore.setState({ organizeMode: 'all-chats' });
    let renderer!: RenderedTree;
    act(() => {
      renderer = create(createElement(SidebarContent, props));
    });
    mountedRenderers.push(renderer);
    const chronological = JSON.stringify(renderer.toJSON());
    expect(chronological).toContain('All chats');
    expect(chronological).not.toContain('"data-sidebar-section":"projects"');
    expect(chronological).toContain('persisted-project-session');
    expect(chronological).toContain('projectless');

    act(() => useSidebarStore.setState({ organizeMode: 'projects' }));
    const grouped = JSON.stringify(renderer.toJSON());
    expect(grouped).toContain('"data-sidebar-section":"projects"');
    expect(grouped).toContain('Recent');
    expect(grouped).toContain('persisted-project-session');
    expect(grouped).toContain('projectless');
  });

  it('uses the real empty All chats menu to return to project organization', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const persistedValues = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => persistedValues.get(key) ?? null,
      setItem: (key: string, value: string) => persistedValues.set(key, value),
      removeItem: (key: string) => persistedValues.delete(key),
    };
    vi.stubGlobal('localStorage', localStorage);
    vi.stubGlobal('window', {
      innerWidth: 1024,
      innerHeight: 768,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      localStorage,
    });
    vi.stubGlobal('document', {
      body: {},
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const emptyProject = project('empty-project', '/workspace/empty');
    const props = {
      sessions: [],
      profileHandoffWorkflows: [],
      projects: [emptyProject],
      automations: [],
      connectionGroups: [],
      taskStatusBySessionId: {},
      subagentSummaryBySessionId: {},
      queuedTurnCountBySessionId: {},
      pausedTurnQueueBySessionId: {},
      currentSessionId: '',
      settings: { language: 'en' } as AppSettings,
      onSelect: vi.fn(),
      onNew: vi.fn(),
      onContextMenu: vi.fn(),
      onProjectContextMenu: vi.fn(),
      onSelectProject: vi.fn(),
      onCreateProject: vi.fn(),
    };
    useSidebarStore.setState({
      organizeMode: 'all-chats',
      collapsedSections: { projects: false, chats: false },
    });
    let renderer!: RenderedTree;
    act(() => {
      renderer = create(createElement(SidebarContent, props), {
        createRefValue: () => ({
          contains: () => false,
          getBoundingClientRect: () => ({
            left: 0,
            right: 100,
            top: 0,
            bottom: 24,
            width: 100,
            height: 24,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }),
        }),
      });
    });
    mountedRenderers.push(renderer);

    expect(JSON.stringify(renderer.toJSON())).toContain('All chats');
    expect(JSON.stringify(renderer.toJSON())).toContain('No threads yet');
    act(() => renderer.root.findByProps({ 'aria-label': 'Thread actions' }).props.onClick());
    expect(renderer.root.findByProps({ 'data-sidebar-group-menu': 'chats' })).toBeDefined();
    const buttonNamed = (label: string) =>
      renderer.root
        .findAllByType('button')
        .find((button) =>
          button.findAllByType('span').some((span) => span.children.includes(label))
        );
    const organizeButton = buttonNamed('Organize sidebar');
    expect(organizeButton).toBeDefined();
    act(() => organizeButton!.props.onFocus());
    const byProjectButton = buttonNamed('By project');
    expect(byProjectButton).toBeDefined();
    act(() => byProjectButton!.props.onClick());

    const grouped = JSON.stringify(renderer.toJSON());
    expect(grouped).toContain('"data-sidebar-section":"projects"');
    expect(grouped).toContain('empty-project');
  });

  it('keeps id-only recovered groups grouped without a fake restore action', () => {
    const recovered = findGroupContainingSession(
      buildContract([persistedProject]),
      orphanIdSession.id
    )!;
    let renderer!: RenderedTree;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    act(() => {
      renderer = create(
        createElement(ProjectGroup, {
          group: recovered,
          currentSessionId: '',
          settings: { language: 'zh' } as AppSettings,
          onSelectProject: vi.fn(),
          onProjectContextMenu: vi.fn(),
          onRestoreProject: vi.fn(),
          onSelect: vi.fn(),
          onContextMenu: vi.fn(),
        })
      );
    });
    mountedRenderers.push(renderer);

    const projectName = renderer.root.findByProps({ 'data-sidebar-project-title': true });
    expect(projectName.parent?.parent?.props.title).toBeUndefined();
    expect(renderer.root.findAllByProps({ 'aria-label': '重新添加项目' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'aria-label': '项目操作' })).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).toContain('未添加');
  });
});
