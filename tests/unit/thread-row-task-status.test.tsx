import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { ChatSession, ProjectItem } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import type { TaskStatus } from '../../src/widgets/codex-shell/model/sidebar-types';
import { useSidebarStore } from '../../src/widgets/codex-shell/model/useSidebarStore';
import { ConnectionGroup } from '../../src/widgets/codex-shell/ui/ConnectionGroup';
import { CodexSidebar } from '../../src/widgets/codex-shell/ui/CodexSidebar';
import { SidebarContent } from '../../src/widgets/codex-shell/ui/SidebarContent';
import { ThreadRow } from '../../src/widgets/codex-shell/ui/ThreadRow';

const noOp = () => undefined;

function session(id: string, overrides: Partial<ChatSession> = {}): ChatSession {
  return {
    id,
    title: `${id} task`,
    description: '',
    updatedAt: new Date('2026-07-28T12:00:00Z'),
    messages: [],
    mode: 'act',
    workspaceKind: 'projectless',
    ...overrides,
  };
}

function renderThreadRow(taskStatus: TaskStatus, language: AppSettings['language'] = 'en') {
  return renderToStaticMarkup(
    <ThreadRow
      {...({
        session: session(taskStatus),
        currentSessionId: 'other-thread',
        taskStatus,
        language,
        onSelect: noOp,
        onContextMenu: noOp,
      } as unknown as ComponentProps<typeof ThreadRow>)}
    />
  );
}

describe('thread row task status', () => {
  it('marks a branched conversation without losing active, unread, queue, or running states', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        session={session('branch', { parentSessionId: 'parent' })}
        currentSessionId="branch"
        isUnread
        queuedTurnCount={2}
        taskStatus="running"
        language="en"
        onSelect={noOp}
        onContextMenu={noOp}
      />
    );
    expect(html).toContain('data-sidebar-branch-indicator');
    expect(html).toContain('aria-label="Branched conversation"');
    expect(html).toContain('data-sidebar-thread-active="true"');
    expect(html).toContain('data-sidebar-unread-dot');
    expect(html).toContain('data-sidebar-turn-queue-count="2"');
    expect(html).toContain('data-thread-task-status="running"');
    // Row highlight already marks selection — no redundant green dot.
    expect(html).not.toContain('data-sidebar-thread-indicator');
    expect(renderThreadRow('idle')).not.toContain('data-sidebar-branch-indicator');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useSidebarStore.setState({
      chatSearchOpen: false,
      activityFilter: 'all',
      isActivityMode: false,
      organizeMode: 'projects',
      collapsedGroups: {},
    });
  });

  it.each([
    ['queued', 'Queued'],
    ['failed', 'Failed'],
  ] as const)('shows the %s task state as visible English text', (taskStatus, label) => {
    const html = renderThreadRow(taskStatus, 'en');

    expect(html).toContain(`data-thread-task-status="${taskStatus}"`);
    expect(html).toContain(label);
    expect(html).toContain(`aria-label="Task status: ${label}"`);
  });

  it('keeps completed state quiet (accessible label without loud text pill)', () => {
    const en = renderThreadRow('completed', 'en');
    expect(en).toContain('data-thread-task-status="completed"');
    expect(en).toContain('aria-label="Task status: Completed"');
    expect(en).not.toContain('>Completed</span>');

    const zh = renderThreadRow('completed', 'zh');
    expect(zh).toContain('data-thread-task-status="completed"');
    expect(zh).toContain('aria-label="任务状态：已完成"');
    expect(zh).not.toContain('>已完成</span>');
  });

  it.each([
    ['needs-input', 'Needs input'],
    ['needs-approval', 'Needs approval'],
  ] as const)('shows %s state with accessible label and warning indicator', (taskStatus, label) => {
    const html = renderThreadRow(taskStatus, 'en');
    expect(html).toContain(`data-thread-task-status="${taskStatus}"`);
    expect(html).toContain(`aria-label="Task status: ${label}"`);
  });

  it.each([
    ['queued', '排队中'],
    ['failed', '失败'],
  ] as const)('shows the %s task state as visible Chinese text', (taskStatus, label) => {
    const html = renderThreadRow(taskStatus, 'zh');

    expect(html).toContain(`data-thread-task-status="${taskStatus}"`);
    expect(html).toContain(label);
    expect(html).toContain(`aria-label="任务状态：${label}"`);
  });

  it.each([
    ['needs-input', '需要输入'],
    ['needs-approval', '需要批准'],
  ] as const)('shows %s state with accessible label in Chinese', (taskStatus, label) => {
    const html = renderThreadRow(taskStatus, 'zh');
    expect(html).toContain(`data-thread-task-status="${taskStatus}"`);
    expect(html).toContain(`aria-label="任务状态：${label}"`);
  });

  it('renders running as a 2×2 rotating neutral dot orbit, keeping the accessible status label', () => {
    const en = renderThreadRow('running', 'en');
    expect(en).toContain('data-thread-task-status="running"');
    expect(en).toContain('aria-label="Task status: Running"');
    expect(en).toContain('ncc-dot-orbit');
    expect(en).toContain('bg-text-400');
    expect(en).not.toContain('>Running</span>');
    const zh = renderThreadRow('running', 'zh');
    expect(zh).toContain('aria-label="任务状态：进行中"');
    expect(zh).not.toContain('>进行中</span>');
  });

  it('keeps an unmistakable warning indicator while awaiting approval', () => {
    const html = renderThreadRow('needs-approval', 'zh');
    expect(html).toContain('data-thread-task-status="needs-approval"');
    expect(html).toContain('text-warning');
    expect(html).toContain('animate-pulse');
  });

  it('omits the idle indicator to keep default rows quiet', () => {
    const html = renderThreadRow('idle', 'en');

    expect(html).not.toContain('data-thread-task-status=');
    expect(html).not.toContain('Idle');
  });

  it('keeps status and last activity in a secondary metadata row', () => {
    const html = renderThreadRow('running');

    expect(html).toContain('data-sidebar-thread-title');
    expect(html).toContain('data-sidebar-thread-task-meta');
    expect(html).toContain('data-sidebar-thread-time');
    expect(html).toContain('motion-reduce:animate-none');
    expect(html).toContain('ncc-dot-orbit');
  });

  it('keeps timestamps subdued with small tabular numerals', () => {
    const html = renderThreadRow('idle');
    const timestamp = html.match(/data-sidebar-thread-time="[^"]*" class="([^"]+)"/)?.[1] ?? '';

    expect(timestamp).toContain('text-[11px]');
    expect(timestamp).toContain('tabular-nums');
    expect(timestamp).toContain('text-text-300');
    expect(timestamp).not.toContain('opacity-70');
    expect(timestamp).toContain('group-hover:opacity-0');
    expect(timestamp).not.toContain('group-focus-within:opacity-0');
  });

  it('exposes the rendered session id as stable sidebar metadata', () => {
    const renderedSessionId = 'oria-core-profile:work:durable-session-42';
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session(renderedSessionId),
          currentSessionId: 'other-thread',
          language: 'en',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );

    expect(html).toContain(`data-sidebar-session-id="${renderedSessionId}"`);
  });

  it('shows the exact queued-turn count and an accessible paused marker', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session('oria-core-profile:work:shared-public-id'),
          currentSessionId: 'other-thread',
          queuedTurnCount: 3,
          queuePaused: true,
          language: 'en',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );

    expect(html).toContain('data-sidebar-turn-queue-count="3"');
    expect(html).toContain('3 queued');
    expect(html).toContain('data-sidebar-turn-queue-paused="true"');
    expect(html).toContain('Paused');
    expect(html).toContain('aria-label="Queue: 3 queued, paused"');
  });

  it('omits sub-agent summary clutter from the row (details live in the radar)', () => {
    const html = renderToStaticMarkup(
      <ThreadRow
        {...({
          session: session('parent-task'),
          currentSessionId: 'other-thread',
          taskStatus: 'running',
          subagentSummary: {
            total: 3,
            queued: 0,
            running: 1,
            needsAttention: 1,
            finished: 1,
          },
          language: 'zh',
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ThreadRow>)}
      />
    );

    expect(html).not.toContain('data-sidebar-subagent-summary');
    expect(html).not.toContain('1 个执行中');
    expect(html).not.toContain('1 个已结束');
    expect(html).not.toContain('1 个需关注');
  });

  it('uses the supplied status map in pinned, project, and chat rows', () => {
    const pinned = session('pinned', { pinned: true });
    const projectSession = session('project', {
      workspaceKind: 'project',
      projectId: 'project-id',
    });
    const chat = session('chat');
    const project: ProjectItem = {
      id: 'project-id',
      name: 'Project',
      rootPath: '/workspace/project',
      createdAt: new Date('2026-07-28T00:00:00Z'),
      updatedAt: new Date('2026-07-28T00:00:00Z'),
    };
    const props = {
      sessions: [pinned, projectSession, chat],
      projects: [project],
      currentSessionId: 'chat',
      settings: { language: 'en' } as AppSettings,
      taskStatusBySessionId: {
        pinned: 'needs-approval',
        project: 'failed',
        chat: 'completed',
      } as const,
      onSelect: noOp,
      onNew: noOp,
      onContextMenu: noOp,
      onProjectContextMenu: noOp,
      onSelectProject: noOp,
      onCreateProject: noOp,
    };

    const standardHtml = renderToStaticMarkup(<SidebarContent {...props} />);
    expect(standardHtml).toContain('data-thread-task-status="needs-approval"');
    expect(standardHtml).toContain('data-thread-task-status="failed"');
    expect(standardHtml).toContain('data-thread-task-status="completed"');
  });

  it('forwards exact queue state to pinned, project, and chat rows', async () => {
    const pinned = session('oria-core-profile:launch:pinned', { pinned: true });
    const projectSession = session('oria-core-profile:work:project', {
      workspaceKind: 'project',
      projectId: 'project-id',
    });
    const chat = session('oria-core-profile:launch:chat');
    const project: ProjectItem = {
      id: 'project-id',
      name: 'Project',
      rootPath: '/workspace/project',
      createdAt: new Date('2026-07-28T00:00:00Z'),
      updatedAt: new Date('2026-07-28T00:00:00Z'),
    };

    const html = renderToStaticMarkup(
      <SidebarContent
        {...({
          sessions: [pinned, projectSession, chat],
          projects: [project],
          currentSessionId: chat.id,
          settings: { language: 'en' },
          queuedTurnCountBySessionId: {
            [pinned.id]: 1,
            [projectSession.id]: 2,
            [chat.id]: 3,
            pinned: 99,
          },
          pausedTurnQueueBySessionId: {
            [projectSession.id]: true,
            project: true,
          },
          onSelect: noOp,
          onNew: noOp,
          onContextMenu: noOp,
          onProjectContextMenu: noOp,
          onSelectProject: noOp,
          onCreateProject: noOp,
        } as unknown as ComponentProps<typeof SidebarContent>)}
      />
    );

    expect(html).toContain('data-sidebar-turn-queue-count="1"');
    expect(html).toContain('data-sidebar-turn-queue-count="2"');
    expect(html).toContain('data-sidebar-turn-queue-count="3"');
    expect(html).not.toContain('data-sidebar-turn-queue-count="99"');
    expect(html).toContain('aria-label="Queue: 2 queued, paused"');
  });

  it('uses the supplied status map in connection group rows', () => {
    const html = renderToStaticMarkup(
      <ConnectionGroup
        {...({
          connection: { id: 'remote', name: 'Remote', host: 'example.test', status: 'connected' },
          sessions: [session('remote-session')],
          currentSessionId: 'other-thread',
          taskStatusBySessionId: { 'remote-session': 'needs-input' },
          settings: { language: 'zh' },
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ConnectionGroup>)}
      />
    );

    expect(html).toContain('data-thread-task-status="needs-input"');
    // needs-input shows as a breathing dot now, not visible text
  });

  it('forwards exact queue state in connection rows', () => {
    const remoteSession = session('oria-core-profile:remote:shared-public-id');
    const html = renderToStaticMarkup(
      <ConnectionGroup
        {...({
          connection: { id: 'remote', name: 'Remote', host: 'example.test', status: 'connected' },
          sessions: [remoteSession],
          currentSessionId: 'other-thread',
          queuedTurnCountBySessionId: { [remoteSession.id]: 5, 'shared-public-id': 99 },
          pausedTurnQueueBySessionId: { [remoteSession.id]: true },
          settings: { language: 'en' },
          onSelect: noOp,
          onContextMenu: noOp,
        } as unknown as ComponentProps<typeof ConnectionGroup>)}
      />
    );

    expect(html).toContain('data-sidebar-turn-queue-count="5"');
    expect(html).not.toContain('data-sidebar-turn-queue-count="99"');
    expect(html).toContain('aria-label="Queue: 5 queued, paused"');
  });

  it('forwards optional queue maps through the Codex sidebar boundary', () => {
    const queuedSession = session('oria-core-profile:launch:queued');
    const html = renderToStaticMarkup(
      <CodexSidebar
        sessions={[queuedSession]}
        projects={[]}
        currentSessionId={queuedSession.id}
        settings={{ language: 'en' } as AppSettings}
        queuedTurnCountBySessionId={{ [queuedSession.id]: 2 }}
        pausedTurnQueueBySessionId={{ [queuedSession.id]: true }}
        onSelect={noOp}
        onNew={noOp}
        onOpenSettings={noOp}
        onCreateProject={noOp}
        onSelectProject={noOp}
      />
    );

    expect(html).toContain('data-sidebar-turn-queue-count="2"');
    expect(html).toContain('aria-label="Queue: 2 queued, paused"');
  });
});
