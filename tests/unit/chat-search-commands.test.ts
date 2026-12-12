import { describe, expect, it, vi } from 'vitest';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import {
  buildChatSearchCommands,
  buildQueueLabel,
  RECENT_CHATS_LIMIT,
  type ChatSearchCommandOptions,
} from '../../src/widgets/codex-shell/ui/chat-search-commands';
import { requestGatewayRestartManagement } from '../../src/widgets/codex-shell/ui/GatewayStatusDot';

function session(id: string, overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    title: `${id} title`,
    description: `${id} description`,
    updatedAt: new Date('2026-08-01T00:00:00.000Z'),
    messages: [],
    mode: 'act',
    workspaceKind: 'projectless',
    ...overrides,
  };
}

function options(overrides: Partial<ChatSearchCommandOptions> = {}): ChatSearchCommandOptions {
  return {
    sessions: [],
    projects: [],
    language: 'en',
    onSelectSession: vi.fn(),
    onCreateChat: vi.fn(),
    onStopCurrentTask: vi.fn(),
    ...overrides,
  };
}

const project: ProjectItem = {
  id: 'project-1',
  name: 'Project 01',
  rootPath: '/workspace/01',
  createdAt: new Date('2026-08-01T00:00:00.000Z'),
  updatedAt: new Date('2026-08-01T00:00:00.000Z'),
};

describe('chat-search command builder', () => {
  it('orders an empty query as quick actions → pinned → recent without duplicating pinned rows', () => {
    const pinnedA = session('pinned-a', {
      pinned: true,
      updatedAt: new Date('2026-08-03T00:00:00Z'),
    });
    const pinnedB = session('pinned-b', {
      pinned: true,
      updatedAt: new Date('2026-08-01T00:00:00Z'),
    });
    const recentC = session('recent-c', { updatedAt: new Date('2026-08-04T00:00:00Z') });
    const recentD = session('recent-d', { updatedAt: new Date('2026-08-02T00:00:00Z') });

    const commands = buildChatSearchCommands(
      options({ sessions: [recentD, pinnedB, recentC, pinnedA] }),
      ''
    );

    expect(commands.map((command) => command.id)).toEqual([
      'quick:create-chat',
      'quick:restart-oria-core-gateway',
      'chat-search:pinned-a',
      'chat-search:pinned-b',
      'chat-search:recent-c',
      'chat-search:recent-d',
    ]);
    expect(commands.map((command) => command.category)).toEqual([
      'Quick actions',
      'Quick actions',
      'Conversations',
      'Conversations',
      'Conversations',
      'Conversations',
    ]);
  });

  it.each(['en', 'zh'])(
    'groups selectable projects after conversations in %s and searches paths',
    (language) => {
      const selectProject = vi.fn();
      const base = options({
        language,
        sessions: [session('one')],
        projects: [project],
        onSelectProject: selectProject,
      });
      const commands = buildChatSearchCommands(base, '');
      expect(commands.map((command) => command.category)).toEqual(
        language === 'zh'
          ? ['快捷操作', '快捷操作', '对话', '项目']
          : ['Quick actions', 'Quick actions', 'Conversations', 'Projects']
      );
      const row = commands.at(-1)!;
      expect(row).toMatchObject({
        id: 'project-search:project-1',
        label: 'Project 01',
        secondary: '/workspace/01',
      });
      row.handler();
      expect(selectProject).toHaveBeenCalledWith(project);
      expect(buildChatSearchCommands(base, '/workspace').map((command) => command.id)).toContain(
        row.id
      );
      expect(buildChatSearchCommands(base, 'absent').map((command) => command.id)).not.toContain(
        row.id
      );
    }
  );

  it('caps recent rows at RECENT_CHATS_LIMIT while pinned rows stay uncapped', () => {
    const sessions = Array.from({ length: RECENT_CHATS_LIMIT + 5 }, (_, index) =>
      session(`bulk-${index}`, {
        updatedAt: new Date(2026, 7, index + 1),
      })
    );
    const pinned = session('pinned-only', { pinned: true });

    const commands = buildChatSearchCommands(options({ sessions: [...sessions, pinned] }), '');

    expect(commands).toHaveLength(RECENT_CHATS_LIMIT + 3);
    expect(
      commands.filter(
        (command) =>
          command.id.startsWith('chat-search:') && command.id !== 'chat-search:pinned-only'
      )
    ).toHaveLength(RECENT_CHATS_LIMIT);
    expect(commands[2]?.id).toBe('chat-search:pinned-only');
  });

  it('shows the Stop quick action only while a task is responding', () => {
    const current = session('current');

    const idle = buildChatSearchCommands(
      options({ sessions: [current], currentSessionId: current.id }),
      ''
    );
    expect(idle.some((command) => command.id === 'quick:stop-task')).toBe(false);

    const respondingBase = options({
      sessions: [current],
      currentSessionId: current.id,
      isResponding: true,
    });
    const responding = buildChatSearchCommands(respondingBase, '');
    const stop = responding.find((command) => command.id === 'quick:stop-task');
    expect(stop?.label).toBe('Stop current task');
    expect(stop?.keywords).toEqual(['stop', 'cancel', '停止']);
    stop?.handler();
    expect(respondingBase.onStopCurrentTask).toHaveBeenCalledOnce();
  });

  it('routes stop-task and create-chat to their handlers', () => {
    const base = options({ isResponding: true, currentSessionId: 'current' });
    const commands = buildChatSearchCommands(base, '');
    commands.find((command) => command.id === 'quick:create-chat')?.handler();
    commands.find((command) => command.id === 'quick:stop-task')?.handler();
    expect(base.onCreateChat).toHaveBeenCalledOnce();
    expect(base.onStopCurrentTask).toHaveBeenCalledOnce();
  });

  it('marks attention statuses for inspectAttention and leaves ordinary statuses clean', () => {
    const sessions = ['needs-input', 'needs-approval', 'failed'].map((status) =>
      session(`attention-${status}`, { id: `attention-${status}` })
    );
    const attentionMap = {
      'attention-needs-input': 'needs-input',
      'attention-needs-approval': 'needs-approval',
      'attention-failed': 'failed',
    } as const;
    const select = vi.fn();
    const commands = buildChatSearchCommands(
      options({
        sessions,
        taskStatusBySessionId: attentionMap,
        onSelectSession: select,
      }),
      ''
    );

    for (const status of ['needs-input', 'needs-approval', 'failed']) {
      commands.find((command) => command.id === `chat-search:attention-${status}`)?.handler();
    }
    expect(select).toHaveBeenNthCalledWith(1, 'attention-needs-input', { inspectAttention: true });
    expect(select).toHaveBeenNthCalledWith(2, 'attention-needs-approval', {
      inspectAttention: true,
    });
    expect(select).toHaveBeenNthCalledWith(3, 'attention-failed', { inspectAttention: true });

    const idle = buildChatSearchCommands(
      options({
        sessions: [session('calm')],
        taskStatusBySessionId: { calm: 'idle' },
        onSelectSession: select,
      }),
      ''
    );
    idle.find((command) => command.id === 'chat-search:calm')?.handler();
    expect(select).toHaveBeenLastCalledWith('calm', undefined);
  });

  it('matches typed queries against title, description, and message content', () => {
    const titleHit = session('title-hit', { title: 'Alpha conversation' });
    const descriptionHit = session('description-hit', { description: 'Beta topic surface' });
    const messageHit = session('message-hit', {
      messages: [{ content: 'the gamma payload lives here' }] as ChatSession['messages'],
    });
    const miss = session('miss');

    const commands = buildChatSearchCommands(
      options({ sessions: [titleHit, descriptionHit, messageHit, miss] }),
      'gamma'
    );

    expect(commands.map((command) => command.label)).toEqual([
      'Create chat',
      'Restart Oria Core gateway',
      'message-hit title',
    ]);
    expect(commands[2]).toMatchObject({
      category: 'Conversations',
      secondary: 'the gamma payload lives here',
    });
    expect(commands[2]?.keywords).toEqual(
      expect.arrayContaining(['message-hit description', 'task', '任务'])
    );
  });

  it('wraps long message snippets with ellipses', () => {
    const long = session('long-hit', {
      messages: [
        { content: `${'a'.repeat(40)} gamma ${'b'.repeat(80)}` },
      ] as ChatSession['messages'],
    });
    const commands = buildChatSearchCommands(options({ sessions: [long] }), 'gamma');
    const secondary = commands[2]?.secondary;
    expect(secondary).toMatch(/^…[ab]/);
    expect(secondary?.endsWith('…')).toBe(true);
    expect(secondary).toContain('gamma');
    expect(secondary?.length).toBeLessThan(`${'a'.repeat(40)} gamma ${'b'.repeat(80)}`.length);
  });

  it('falls back to the untitled label when a session has no title', () => {
    const commands = buildChatSearchCommands(
      options({ sessions: [session('no-name', { title: '' })] }),
      ''
    );
    const row = commands.find((command) => command.id === 'chat-search:no-name');
    expect(row?.label).toBe('Untitled chat');

    const zh = buildChatSearchCommands(
      options({ sessions: [session('no-name', { title: '' })], language: 'zh' }),
      ''
    );
    expect(zh.find((command) => command.id === 'chat-search:no-name')?.label).toBe('未命名聊天');
  });

  it('composes secondary metadata as project · status · queue · snippet', () => {
    const running = session('busy', {
      projectId: project.id,
      workspaceKind: 'project',
      messages: [{ content: 'please attend the failure' }] as ChatSession['messages'],
    });

    const commands = buildChatSearchCommands(
      options({
        sessions: [running],
        projects: [project],
        taskStatusBySessionId: { busy: 'running' },
        queuedTurnCountBySessionId: { busy: 2 },
      }),
      'failure'
    );

    expect(commands.find((command) => command.id === 'chat-search:busy')?.secondary).toBe(
      'Project 01 · Running · Queue 2 · please attend the failure'
    );

    // Idle status is invisible in the secondary (§2.4 lean contract) — query by
    // title so no message snippet is appended.
    const idle = buildChatSearchCommands(
      options({
        sessions: [running],
        projects: [project],
        taskStatusBySessionId: { busy: 'idle' },
      }),
      'busy'
    );
    expect(idle.find((command) => command.id === 'chat-search:busy')?.secondary).toBe('Project 01');
  });

  it('localizes group labels and the queue badge', () => {
    const pinned = session('pz', { pinned: true });
    const commands = buildChatSearchCommands(options({ sessions: [pinned], language: 'zh' }), '');
    expect(commands.map((command) => command.category)).toEqual(['快捷操作', '快捷操作', '对话']);
    expect(buildQueueLabel('zh', 3)).toBe('队列 3');
    expect(buildQueueLabel('en', 3)).toBe('Queue 3');
  });

  it.each([
    { language: 'zh', label: '重启 Oria Core 网关' },
    { language: 'en', label: 'Restart Oria Core gateway' },
  ])(
    'offers the $language gateway command through the shared confirmation entry point',
    ({ language, label }) => {
      const commands = buildChatSearchCommands(options({ language }), 'restart');
      const restart = commands.find((command) => command.id === 'quick:restart-oria-core-gateway');
      expect(restart).toMatchObject({
        label,
        handler: requestGatewayRestartManagement,
        keywords: expect.arrayContaining(['gateway', 'restart', '重启网关']),
      });
      const dispatch = vi.spyOn(window, 'dispatchEvent');
      try {
        restart?.handler();
        expect(dispatch).toHaveBeenCalledOnce();
      } finally {
        dispatch.mockRestore();
      }
    }
  );
});
