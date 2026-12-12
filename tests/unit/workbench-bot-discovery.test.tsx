import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession, ConversationProfileHandoffWorkflow } from '../../src/entities/session';
import type { AppSettings } from '../../src/types';
import { emptyOriaCoreChatProjection } from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import {
  projectOriaCoreArchivedSessions,
  projectOriaCoreProductSessions,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { OriaCoreSessionView } from '../../src/modules/oria-shell/model/types';
import { ChatSearchPalette } from '../../src/widgets/codex-shell/ui/ChatSearchPalette';
import { CodexSidebar } from '../../src/widgets/codex-shell/ui/CodexSidebar';
import {
  buildSidebarProjection,
  buildTaskFilterCounts,
} from '../../src/widgets/codex-shell/model/sidebar-projection';
import {
  botOwnedSessionIds,
  workbenchDiscoverySessions,
  type SessionOwnershipMetadata,
} from '../../src/shared/lib/sessionOwnership';

type DiscoverySession = ChatSession & SessionOwnershipMetadata;

function session(id: string, overrides: Partial<DiscoverySession> = {}): DiscoverySession {
  return {
    id,
    title: id,
    description: '',
    updatedAt: new Date('2026-11-29T00:00:00Z'),
    messages: [],
    mode: 'auto',
    workspaceKind: 'projectless',
    oriaCoreProfile: 'writer',
    ...overrides,
  };
}

const fixtures = () => [
  session('bot-direct', { title: 'Bot Chat', pinned: true }),
  session('bot-renamed', { title: 'Renamed personal bot', discoveryOwner: 'bot' }),
  session('workbench', { title: 'Release notes' }),
  session('project-bot-title', {
    title: 'Bot Chat',
    workspaceKind: 'project',
    projectId: 'p',
    pinned: true,
  }),
];

let renderer: RenderedTree | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

describe('Bot session ownership', () => {
  it('matches canonical durable identity after renaming without hiding neighboring profile sessions', () => {
    const rows: SessionOwnershipMetadata[] = [
      {
        sessionId: 'listed-canonical',
        storedSessionId: 'canonical',
        title: 'Renamed',
        workspaceKind: 'projectless',
        profile: 'writer',
        canonicalSessionId: 'canonical',
      },
      {
        sessionId: 'ordinary',
        storedSessionId: 'ordinary',
        title: 'Draft',
        workspaceKind: 'projectless',
        profile: 'writer',
        canonicalSessionId: 'canonical',
      },
      {
        sessionId: 'compression-tip',
        storedSessionId: 'tip',
        title: 'Compressed',
        workspaceKind: 'projectless',
        profile: 'writer',
        canonicalSessionId: 'canonical',
        canonicalSessionResolvedId: 'tip',
      },
    ];

    expect([...botOwnedSessionIds(rows)]).toEqual(['listed-canonical', 'compression-tip']);
    expect(workbenchDiscoverySessions(rows).map((row) => row.sessionId)).toEqual(['ordinary']);
    expect(rows.map((row) => row.sessionId)).toEqual([
      'listed-canonical',
      'ordinary',
      'compression-tip',
    ]);
  });

  it('keeps Bot groups and digest descendants out of discovery within the owning profile', () => {
    const rows: SessionOwnershipMetadata[] = [
      {
        sessionId: 'digest',
        parentSessionId: 'child',
        profile: 'writer',
        workspaceKind: 'projectless',
        source: 'cron',
      },
      {
        sessionId: 'child',
        parentSessionId: 'raw-bot',
        profile: 'writer',
        workspaceKind: 'projectless',
      },
      {
        sessionId: 'bot',
        storedSessionId: 'raw-bot',
        profile: 'writer',
        title: 'Bot Chat',
        workspaceKind: 'projectless',
      },
      {
        sessionId: 'unrelated',
        parentSessionId: 'raw-bot',
        profile: 'other',
        workspaceKind: 'projectless',
      },
      { sessionId: 'group', source: 'multi-bot', profile: 'writer', workspaceKind: 'projectless' },
      {
        sessionId: 'flagged-group',
        participants: ['writer', 'planner'],
        workspaceKind: 'projectless',
      },
      { sessionId: 'bot-digest', source: 'bot-digest', workspaceKind: 'projectless' },
      { sessionId: 'cron', source: 'cron', workspaceKind: 'projectless' },
      { sessionId: 'routine', source: 'routine.run', workspaceKind: 'projectless' },
      { sessionId: 'scheduled', source: 'scheduled', workspaceKind: 'projectless' },
      {
        sessionId: 'explicit-workbench-cron',
        source: 'cron',
        workspaceKind: 'projectless',
        discoveryOwner: 'workbench',
      },
      { sessionId: 'project-title', title: 'Bot Chat', workspaceKind: 'project' },
      {
        sessionId: 'explicit-workbench',
        discoveryOwner: 'workbench',
        title: 'Bot Chat',
        parentSessionId: 'raw-bot',
        profile: 'writer',
        workspaceKind: 'projectless',
      },
    ];

    expect(workbenchDiscoverySessions(rows).map((row) => row.sessionId)).toEqual([
      'unrelated',
      'explicit-workbench-cron',
      'project-title',
      'explicit-workbench',
    ]);
  });
});

describe('Workbench Bot discovery boundary', () => {
  it('removes known Bot segments from mixed sidebar workflows instead of exposing an unavailable Bot row', () => {
    const bot = session('bot', { title: 'Bot Chat', storedSessionId: 'stored-bot' });
    const ordinary = session('normal', { storedSessionId: 'stored-normal' });
    const workflow: ConversationProfileHandoffWorkflow = {
      workflowId: 'mixed',
      title: 'Release planning',
      archivedAt: null,
      root: { profile: 'writer', storedSessionId: 'stored-bot' },
      segments: [bot, ordinary].map((row, ordinal) => ({
        sessionId: row.id,
        durable: { profile: 'writer', storedSessionId: row.storedSessionId! },
        handoffId: ordinal ? 'handoff' : null,
        from: null,
        ordinal,
        title: row.title,
        profileAvailable: true,
        deleted: false,
      })),
    };

    const projection = buildSidebarProjection({
      sessions: [bot, ordinary],
      projects: [],
      profileHandoffWorkflows: [workflow],
    });

    expect(
      projection.workflowGroups.flatMap((group) =>
        group.segments.map((row) => row.segment.sessionId)
      )
    ).toEqual(['normal']);
  });

  it('retains directly active Bot history through product projection while hiding native ownership from discovery', () => {
    const projection = emptyOriaCoreChatProjection({
      state: 'ready',
      version: 'test',
      commit: 'test',
    });
    const nativeSession = (
      sessionId: string,
      overrides: Partial<OriaCoreSessionView> = {}
    ): OriaCoreSessionView => ({
      sessionId,
      storedSessionId: sessionId,
      parentSessionId: null,
      title: sessionId,
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
      profile: 'writer',
      updatedAt: null,
      pinned: false,
      source: 'desktop',
      semanticArchive: null,
      canonicalSessionId: 'stored-bot',
      ...overrides,
    });
    const explicitlyWorkbench = {
      ...nativeSession('workbench-cron', { source: 'cron', title: 'Bot Chat' }),
      discoveryOwner: 'workbench' as const,
    };
    projection.sessions = [
      nativeSession('renamed-bot', { storedSessionId: 'stored-bot', title: 'Personal companion' }),
      nativeSession('normal', { title: 'Release notes' }),
      nativeSession('group', { source: 'group' }),
      nativeSession('digest', { source: 'cron', parentSessionId: 'stored-bot' }),
      nativeSession('scheduled-root', { source: 'cron' }),
      explicitlyWorkbench,
    ];
    projection.activeSessionId = 'renamed-bot';
    projection.messages = [
      { id: 'bot-message', role: 'assistant', content: 'Direct Inspect history' },
    ];

    const sessions = projectOriaCoreProductSessions(projection);
    expect(sessions.map((item) => item.id)).toEqual([
      'renamed-bot',
      'normal',
      'group',
      'digest',
      'scheduled-root',
      'workbench-cron',
    ]);
    expect(sessions[0].messages.map((message) => message.content)).toEqual([
      'Direct Inspect history',
    ]);
    expect(
      buildSidebarProjection({ sessions, projects: [] }).recentSessions.map((item) => item.id)
    ).toEqual(['normal', 'workbench-cron']);
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      <ChatSearchPalette
        isOpen
        onClose={vi.fn()}
        sessions={sessions}
        projects={[]}
        currentSessionId="renamed-bot"
        language="en"
        onSelectSession={vi.fn()}
        onCreateChat={vi.fn()}
        onStopCurrentTask={vi.fn()}
      />
    );
    expect(
      [...container.querySelectorAll('[data-command-item^="chat-search:"]')].map((node) =>
        node.getAttribute('data-command-item')
      )
    ).toEqual(['chat-search:normal', 'chat-search:workbench-cron']);
    expect(projection.activeSessionId).toBe('renamed-bot');
    expect(projection.sessions).toHaveLength(6);
    expect(
      projectOriaCoreArchivedSessions(
        projection.sessions.map((session) => ({ ...session, archived: true }))
      ).map((item) => item.id)
    ).toEqual(['normal', 'workbench-cron']);
  });

  it('excludes Bot activity from Workbench counts and active task results', () => {
    const sessions = fixtures();
    const taskStatusBySessionId = { 'bot-direct': 'running', workbench: 'needs-input' } as const;
    const projection = buildSidebarProjection({ sessions, projects: [], taskStatusBySessionId });

    expect(
      projection.activityItems.map((item) =>
        item.kind === 'session' ? item.session.id : item.item.id
      )
    ).toEqual(['workbench']);
    expect(buildTaskFilterCounts({ sessions, taskStatusBySessionId })).toEqual({
      all: 1,
      running: 0,
      'needs-attention': 1,
    });
  });

  it('hides Bot-owned rows from sidebar discovery even while a Bot session is active', () => {
    const html = renderToStaticMarkup(
      <CodexSidebar
        sessions={fixtures()}
        projects={[]}
        currentSessionId="bot-direct"
        settings={{ language: 'en' } as AppSettings}
        onSelect={vi.fn()}
        onNew={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );

    const container = document.createElement('div');
    container.innerHTML = html;
    const ids = [...container.querySelectorAll('[data-sidebar-session-id]')].map((node) =>
      node.getAttribute('data-sidebar-session-id')
    );
    expect(ids).toEqual(['project-bot-title', 'workbench']);
  });

  it('excludes canonical and renamed Bot chats from normal chat search suggestions', () => {
    const html = renderToStaticMarkup(
      <ChatSearchPalette
        isOpen
        onClose={vi.fn()}
        sessions={fixtures()}
        projects={[]}
        currentSessionId="bot-direct"
        language="en"
        onSelectSession={vi.fn()}
        onCreateChat={vi.fn()}
        onStopCurrentTask={vi.fn()}
      />
    );

    const container = document.createElement('div');
    container.innerHTML = html;
    const ids = [...container.querySelectorAll('[data-command-item^="chat-search:"]')].map((node) =>
      node.getAttribute('data-command-item')
    );
    expect(ids).toEqual(['chat-search:project-bot-title', 'chat-search:workbench']);
  });

  it('keeps Bot message matches out of typed search while ordinary matches stay selectable', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const select = vi.fn();
    const message = {
      id: 'message',
      role: 'assistant' as const,
      content: 'sensitive needle',
      timestamp: new Date(0),
    };
    await act(async () => {
      renderer = create(
        <ChatSearchPalette
          isOpen
          onClose={vi.fn()}
          sessions={[
            session('bot', { title: 'Bot Chat', messages: [message] }),
            session('normal', { title: 'Release notes', messages: [message] }),
          ]}
          projects={[]}
          language="en"
          onSelectSession={select}
          onCreateChat={vi.fn()}
          onStopCurrentTask={vi.fn()}
        />
      );
    });
    await act(async () => {
      renderer!.root
        .findByProps({ role: 'combobox' })
        .props.onChange({ target: { value: 'needle' } });
    });

    const chatRows = renderer!.root.findAll(
      (node) =>
        typeof node.props['data-command-item'] === 'string' &&
        node.props['data-command-item'].startsWith('chat-search:')
    );
    expect(chatRows.map((node) => node.props['data-command-item'])).toEqual(['chat-search:normal']);
    await act(async () => chatRows[0].props.onClick());
    expect(select).toHaveBeenCalledWith('normal', undefined);
  });
});
