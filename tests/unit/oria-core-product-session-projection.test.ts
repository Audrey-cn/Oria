import { describe, expect, it } from 'vitest';

import {
  addOriaCoreOptimisticCommittedSession,
  adoptOriaCoreSessionWorkspaceCwd,
  prependOlderOriaCoreHistory,
  projectOriaCoreHistory,
  projectOriaCoreProductSessions,
  projectOriaCoreTaskStatus,
  selectOriaCoreProjectSession,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import type { OriaCoreChatProjection } from '../../src/modules/oria-shell/model/types';

const projection: OriaCoreChatProjection = {
  status: {
    state: 'ready',
    version: 'fixture-version',
    commit: 'fixture-commit',
  },
  sessions: [
    {
      sessionId: 'session-1',
      storedSessionId: 'stored-session-1',
      parentSessionId: null,
      workspaceKind: 'project',
      projectId: 'p_new_cc',
      title: 'Hermes task',
      cwd: '/workspace/new-cc',
      profile: 'default',
      updatedAt: '2026-08-11T01:00:00.000Z',
      pinned: true,
      semanticArchive: null,
      workflowId: 'workflow-1',
      handoffId: 'handoff-1',
      handoffFrom: { profile: null, storedSessionId: 'stored-source' },
      handoffOrdinal: 1,
    },
    {
      sessionId: 'session-2',
      storedSessionId: 'stored-session-2',
      parentSessionId: null,
      workspaceKind: 'projectless',
      projectId: null,
      title: null,
      cwd: null,
      profile: null,
      updatedAt: null,
      pinned: false,
      semanticArchive: null,
    },
  ],
  archivedSessions: [],
  profileHandoffCatalog: { workflows: [], handoffs: [], tombstones: [] },
  availableProfiles: [],
  activeSessionId: 'session-1',
  messages: [
    {
      id: 'u1',
      rowId: 42,
      role: 'user',
      content: 'hello',
      timestamp: '2026-08-11T01:01:00.000Z',
      reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
    },
    { id: 's1', role: 'system', content: 'hidden system state' },
    { id: 't1', role: 'tool', content: 'terminal: npm test' },
    { id: 'a1', role: 'assistant', content: 'hi' },
  ],
  streamingText: '',
  pendingPrompt: null,
  approvalsBySession: {},
  tools: [],
  activeTurnStatus: 'running',
};

describe('Hermes product session projection', () => {
  it('keeps listed branch lineage as a visible conversation instead of a hidden subagent', () => {
    const branch = projectOriaCoreProductSessions({
      ...projection,
      activeSessionId: null,
      sessions: [
        {
          ...projection.sessions[1]!,
          sessionId: 'branch-live',
          storedSessionId: 'branch-stored',
          parentSessionId: 'parent-stored',
          title: 'Visible branch',
        },
      ],
      messages: [],
    });

    expect(branch).toEqual([
      expect.objectContaining({
        id: 'branch-live',
        kind: 'root',
        parentSessionId: 'parent-stored',
      }),
    ]);
  });

  it('maps Hermes sessions into disposable New CC view models without changing ownership', () => {
    const sessions = projectOriaCoreProductSessions(
      projection,
      [],
      [
        {
          id: 'p_new_cc',
          path: '/workspace/new-cc',
          profile: 'default',
          isAuto: false,
          name: 'New CC',
          sessionCount: 1,
          lastActive: null,
        },
      ],
      // Empty titles fall back to the localized default (zh keeps 新对话).
      'zh'
    );

    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({
      id: 'session-1',
      title: 'Hermes task',
      workspaceRoot: '/workspace/new-cc',
      workspaceKind: 'project',
      projectId: 'oria-core-project:default:p_new_cc',
      mode: 'auto',
      pinned: true,
    });
    expect(sessions[0]?.messages.map((message) => [message.role, message.content])).toEqual([
      ['user', 'hello'],
      ['assistant', 'hi'],
    ]);
    expect(sessions[0]?.messages[1]?.timestamp.toISOString()).toBe('2026-08-11T01:00:00.000Z');
    expect(sessions[0]?.messages[0]).toMatchObject({
      oriaCoreRowId: 42,
      reactions: [{ emoji: '👍', author: 'agent', at: 1_786_407_600 }],
    });
    expect(sessions[0]).toMatchObject({
      storedSessionId: 'stored-session-1',
      workflowId: 'workflow-1',
      handoffId: 'handoff-1',
      handoffFrom: { profile: null, storedSessionId: 'stored-source' },
      handoffOrdinal: 1,
    });
    expect(sessions[1]).toMatchObject({
      id: 'session-2',
      title: '新对话',
      workspaceKind: 'projectless',
      messages: [],
    });
    expect(sessions[1]).not.toHaveProperty('projectId');
  });

  it('partitions hydrated tool records out of the transcript and replaces prior activity', () => {
    const first = projectOriaCoreHistory(
      [
        { role: 'user', content: 'run tests' },
        {
          role: 'tool',
          content: 'npm test',
          toolId: 't1',
          toolName: 'terminal',
          toolArgs: { command: 'npm test' },
          toolResult: 'ok',
          toolStatus: 'complete',
        },
        { role: 'assistant', content: 'done' },
      ],
      'session-1',
      '2026-08-11T01:00:00.000Z'
    );
    const second = projectOriaCoreHistory(
      [
        {
          role: 'tool',
          content: 'src/main.ts',
          toolId: 't2',
          toolName: 'read_file',
          toolArgs: { path: 'src/main.ts' },
          toolResult: { lines: 12 },
          toolStatus: 'complete',
        },
      ],
      'session-2',
      '2026-08-11T02:00:00.000Z'
    );

    expect(first.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(first.tools).toEqual([
      expect.objectContaining({ id: 't1', status: 'complete', order: 0 }),
    ]);
    expect(second.messages).toEqual([]);
    expect(second.tools).toEqual([
      expect.objectContaining({ id: 't2', status: 'complete', order: 0 }),
    ]);
  });

  it('projects only authoritative or first-prompt-committed sessions', () => {
    const sessions = projectOriaCoreProductSessions(projection);

    expect(sessions.map((session) => session.id)).toEqual(['session-1', 'session-2']);
    expect(sessions).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'renderer-draft' })])
    );
  });

  it('projects an explicit legacy-created session optimistically without draft semantics', () => {
    const created = addOriaCoreOptimisticCommittedSession(projection, {
      sessionId: 'legacy-created-session',
      storedSessionId: 'stored-legacy-created-session',
      parentSessionId: null,
      workspaceKind: 'project',
      projectId: 'p_legacy',
      title: null,
      cwd: '/workspace/legacy',
      profile: null,
      updatedAt: '2026-08-11T02:00:00.000Z',
      pinned: false,
      semanticArchive: null,
    });

    expect(created.activeSessionId).toBe('legacy-created-session');
    expect(created.sessions[0]).not.toHaveProperty('isNewConversationDraft');
    expect(projectOriaCoreProductSessions(created)[0]).toMatchObject({
      id: 'legacy-created-session',
      workspaceRoot: '/workspace/legacy',
    });
  });

  it('resolves a Project by exact profile and Hermes project identity before cwd fallback', () => {
    const projects = [
      {
        id: 'p_wrong',
        path: '/workspace/new-cc',
        profile: 'default',
        isAuto: false,
        name: 'Wrong identity',
        sessionCount: 0,
        lastActive: null,
      },
      {
        id: 'p_new_cc',
        path: '/workspace/moved-new-cc',
        profile: 'default',
        isAuto: false,
        name: 'Durable identity',
        sessionCount: 1,
        lastActive: null,
      },
    ];

    expect(projectOriaCoreProductSessions(projection, [], projects)[0]).toMatchObject({
      projectId: 'oria-core-project:default:p_new_cc',
    });
  });

  it('uses canonical cwd fallback only for legacy sessions whose project identity is null', () => {
    const project: ProjectItem = {
      id: 'oria-core-project:work:p_repo',
      oriaCoreProjectId: 'p_repo',
      name: 'Repo',
      rootPath: '/repo/work',
      profile: 'work',
      isAuto: false,
      description: '',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const base: ChatSession = {
      id: 'session',
      title: 'Session',
      description: '',
      updatedAt: new Date(0),
      messages: [],
      mode: 'auto',
      workspaceKind: 'project',
      workspaceRoot: '/repo/./work',
      oriaCoreProfile: 'work',
    };

    expect(selectOriaCoreProjectSession([{ ...base, projectId: 'another-project' }], project)).toBe(
      undefined
    );
    expect(selectOriaCoreProjectSession([base], project)).toEqual(base);
    expect(
      selectOriaCoreProjectSession([{ ...base, workspaceKind: 'projectless' }], project)
    ).toBeUndefined();
  });

  it('never derives project identity from a projectless cwd', () => {
    const projected = projectOriaCoreProductSessions(
      {
        ...projection,
        activeSessionId: null,
        sessions: [
          {
            ...projection.sessions[1]!,
            workspaceKind: 'projectless',
            projectId: null,
            cwd: '/Users/example',
          },
        ],
      },
      [],
      [
        {
          id: 'home-is-not-a-project',
          path: '/Users/example',
          profile: null,
          isAuto: false,
          name: 'Home',
          sessionCount: 0,
          lastActive: null,
        },
      ]
    );

    expect(projected[0]).toMatchObject({ workspaceKind: 'projectless' });
    expect(projected[0]).not.toHaveProperty('projectId');
    expect(projected[0]).not.toHaveProperty('workspaceRoot');
  });

  it('adopts an owner-gated workspace cwd for a cold-start durable session', () => {
    const cold = {
      ...projection,
      sessions: projection.sessions.map((session) =>
        session.sessionId === 'session-2'
          ? { ...session, workspaceKind: 'project' as const, cwd: null }
          : session
      ),
    };

    const adopted = adoptOriaCoreSessionWorkspaceCwd(cold, 'session-2', '/trusted/from-hermes');

    expect(projectOriaCoreProductSessions(adopted)[1]).toMatchObject({
      id: 'session-2',
      workspaceRoot: '/trusted/from-hermes',
      workspaceKind: 'project',
    });
  });

  it('projects Hermes terminal status into the existing sidebar task vocabulary', () => {
    expect(projectOriaCoreTaskStatus(projection)).toEqual({ 'session-1': 'running' });
    expect(
      projectOriaCoreTaskStatus({
        ...projection,
        activeTurnStatus: 'error',
        pendingPrompt: null,
      })
    ).toEqual({ 'session-1': 'failed' });
    expect(
      projectOriaCoreTaskStatus({
        ...projection,
        approvalsBySession: {
          'session-1': {
            'approval-1': {
              approvalId: 'approval-1',
              sessionId: 'session-1',
              command: 'redacted',
              description: 'dangerous',
              choices: ['once', 'deny'],
              createdAt: 1,
              expiresAt: 2,
              status: 'pending',
            },
          },
        },
      })
    ).toEqual({ 'session-1': 'needs-approval' });
  });
});

it('prepends older history without replacing live messages or changing rendered row ids', () => {
  const sessionId = 'session-1';
  const timestamp = '2026-11-20T00:00:00Z';
  const history = Array.from({ length: 204 }, (_, index) => ({
    role: 'user' as const,
    content: `Earlier message ${index}`,
    rowId: index + 1,
  }));
  const recent = projectOriaCoreHistory(history.slice(104), sessionId, timestamp, 104);
  const live = { id: 'live-turn', role: 'assistant' as const, content: 'New reply', timestamp };
  const current: OriaCoreChatProjection = {
    ...projection,
    activeSessionId: sessionId,
    hiddenMessageCount: 104,
    messages: [...recent.messages, live],
    activeTurnStatus: 'running',
    streamingText: 'Next response is streaming',
  };
  expect(prependOlderOriaCoreHistory(current, history, 'another-session', timestamp)).toBe(current);
  const first = prependOlderOriaCoreHistory(current, history, sessionId, timestamp);
  const second = prependOlderOriaCoreHistory(first, history, sessionId, timestamp);
  expect(first.hiddenMessageCount).toBe(4);
  expect(second.hiddenMessageCount).toBe(0);
  expect(second.streamingText).toBe(current.streamingText);
  expect(second.activeTurnStatus).toBe('running');
  expect(second.messages.at(-1)).toBe(live);
  expect(second.messages.slice(104)).toEqual(current.messages);
  expect(new Set(second.messages.map(({ id }) => id)).size).toBe(205);
});
