import { saveBotAppearance } from '../../src/modules/bot-shell/model/botAppearance';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOriaCoreRuntimeService } from '../../electron/modules/oria-engine/service';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import { useBotShell } from '../../src/modules/bot-shell/hooks/useBotShell';
import { projectBotHistory } from '../../src/modules/bot-shell/model/botProjection';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import type {
  BotOriaCoreApi,
  BotHistoryMessage,
  BotHostEvent,
  BotSession,
} from '../../src/modules/bot-shell/model/types';

let listeners: Set<(event: BotHostEvent) => void>;

const chiefSession: BotSession = {
  sessionId: 'chief-session-1',
  storedSessionId: 'chief-session-1',
  profile: null,
  title: 'Bot Chat',
  updatedAt: '2026-11-30T10:07:00Z',
  parentSessionId: null,
  pinned: false,
  source: 'desktop',
  archived: false,
  semanticArchive: null,
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
};

const dailyBriefSession: BotSession = {
  sessionId: 'profile:daily-brief:local-e8840e4f',
  storedSessionId: 'local-e8840e4f',
  profile: 'daily-brief',
  title: 'Bot Chat',
  updatedAt: '2026-11-30T10:07:30Z',
  parentSessionId: null,
  pinned: false,
  source: 'local',
  archived: false,
  semanticArchive: null,
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
};

const dailyBriefHistory: BotHistoryMessage[] = [
  {
    id: '23',
    role: 'user',
    content: 'Message from 🤖 hermes (@hermes): Chief 测试消息，请回复确认。',
    timestamp: '2026-11-30T10:07:10Z',
    displayKind: 'internal_notification',
  },
  {
    id: '24',
    role: 'user',
    content: 'Background process completed',
    timestamp: '2026-11-30T10:07:15Z',
    displayKind: 'process_complete',
  },
  {
    id: '26',
    role: 'assistant',
    content: '我是 daily-brief，当前状态正常在线，随时待命。',
    timestamp: '2026-11-30T10:07:20Z',
  },
];

beforeEach(() => {
  resetBotRuntimePersistence();
  localStorage.removeItem('new-cc-bot-panels:v1');
  listeners = new Set();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('Wave 23: Teammate Private Chat DM Visibility & Multi-Profile Session Loading', () => {
  it('keeps incoming inter-Bot DMs visible in projectBotHistory while still hiding process_complete/hidden', () => {
    const projected = projectBotHistory([
      ...dailyBriefHistory,
      {
        id: '25',
        role: 'user',
        content: 'Internal hidden callback',
        timestamp: '2026-11-30T10:07:16Z',
        displayKind: 'hidden',
      },
      {
        id: '27',
        role: 'user',
        content: 'System notification without bot sender header',
        timestamp: '2026-11-30T10:07:25Z',
        displayKind: 'internal_notification',
      },
    ]);

    expect(projected).toHaveLength(2);
    expect(projected[0]?.text).toContain('Message from 🤖 hermes');
    expect(projected[1]?.text).toContain('我是 daily-brief');
  });

  it('loads teammate DM history when selecting daily-brief from aggregated multi-profile sessions', async () => {
    const listSessions = vi.fn(async () => [chiefSession, dailyBriefSession]);
    const activateSession = vi.fn(async () => undefined);
    const getHistory = vi.fn(async (sessionId: string) => {
      if (sessionId === dailyBriefSession.sessionId) return dailyBriefHistory;
      return [
        {
          id: '1',
          role: 'assistant',
          content: '已发给 daily-brief，并请它回一句确认。',
          timestamp: '2026-11-30T10:07:05Z',
        } as BotHistoryMessage,
      ];
    });

    const api: BotOriaCoreApi = {
      listProfiles: vi.fn(async () => ['daily-brief']),
      getProfileCatalog: vi.fn(async () => ({
        activeProfile: null,
        profiles: [
          {
            name: 'Default',
            profile: null,
            isDefault: true,
            path: '',
            gatewayRunning: false,
            model: null,
            provider: null,
            description: null,
            skills: [],
            preferredSessionId: null,
            preferredSessionResolvedId: null,
            kind: 'direct' as const,
            members: [],
            role: 'chief',
          },
          {
            name: 'daily-brief',
            profile: 'daily-brief',
            isDefault: false,
            path: '',
            gatewayRunning: false,
            model: null,
            provider: null,
            description: null,
            skills: [],
            preferredSessionId: null,
            preferredSessionResolvedId: null,
            kind: 'direct' as const,
            members: [],
            role: 'member',
          },
        ],
      })),
      listSessions,
      createSession: vi.fn(async () => chiefSession),
      activateSession,
      getHistory,
      sendMessage: vi.fn(async () => undefined),
      cancelRun: vi.fn(async () => undefined),
      onEvent: vi.fn((cb: (event: BotHostEvent) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      }),
      onRuntimeExit: vi.fn(() => () => undefined),
      getState: vi.fn(async () => ({ status: 'ready' as const, activeSessionId: null })),
      listCronJobs: vi.fn(async () => []),
      getSkills: vi.fn(async () => []),
    } as unknown as BotOriaCoreApi;

    (window as unknown as { electronAPI: { oriaCore: BotOriaCoreApi } }).electronAPI = {
      oriaCore: api,
    };

    const { result } = renderHook(() => useBotShell('zh'));

    await waitFor(() => {
      const card = result.current.cards.find((c) => c.profile === 'daily-brief');
      expect(card?.linkedSessionCount).toBe(1);
    });

    const dailyBriefCard = result.current.cards.find((c) => c.profile === 'daily-brief')!;
    act(() => {
      result.current.selectBot(dailyBriefCard);
    });

    await waitFor(() => {
      expect(result.current.activeSessionId).toBe(dailyBriefSession.sessionId);
      expect(result.current.thread.loaded).toBe(true);
    });

    expect(activateSession).toHaveBeenCalledWith(dailyBriefSession.sessionId);
    expect(getHistory).toHaveBeenCalledWith(dailyBriefSession.sessionId);
    expect(result.current.thread.messages).toHaveLength(2);
    expect(result.current.thread.messages[0]?.text).toContain('Message from 🤖 hermes');
    expect(result.current.thread.messages[1]?.text).toContain('我是 daily-brief');
  });

  it('aggregates non-default sessions and preserves their owners in the main-process catalog', async () => {
    const profile = 'daily-brief';
    const listSessions = vi.fn(({ profile }: { profile?: string }) => ({
      sessions: [{ id: profile ? 'teammate-dm' : 'chief-chat', workspace_kind: 'projectless' }],
    }));
    const status = { state: 'ready' as const, version: 'fixture', commit: 'fixture' };
    const supervisor: OriaCoreSupervisorPort = {
      start: async () => status,
      getStatus: () => status,
      async request<T>(method, params) {
        if (method === 'profiles.list') {
          return {
            profiles: [
              {
                name: profile,
                path: '/profiles/daily-brief',
                is_default: false,
                skill_count: 0,
                has_avatar: false,
              },
            ],
          } as T;
        }
        if (method === 'session.list') return listSessions(params) as T;
        throw new Error('Unexpected gateway request: ' + method);
      },
      stop: async () => undefined,
      authorizeManagedWorktree: async () => undefined,
      onGatewayEvent: () => () => undefined,
      onStatus: () => () => undefined,
    };

    const sessions = await createOriaCoreRuntimeService(supervisor).listSessions(1);
    expect(
      sessions.map(({ profile, storedSessionId, sessionId }) => ({
        profile,
        storedSessionId,
        sessionId,
      }))
    ).toEqual([
      { profile: null, storedSessionId: 'chief-chat', sessionId: 'chief-chat' },
      {
        profile,
        storedSessionId: 'teammate-dm',
        sessionId: 'oria-core-profile:daily-brief:teammate-dm',
      },
    ]);
    expect(listSessions.mock.calls).toEqual([[{}], [{ profile }]]);
  });
});

describe('Wave 23: Companion motion cues', () => {
  it('keeps the selected book while switching between listening, delivery and attention gestures', () => {
    saveBotAppearance('daily-brief', { persona: 'paper-book' });
    const view = (motionState: 'idle' | 'listening' | 'delivered' | 'error') => (
      <BotOrb slug="daily-brief" language="en" interactive motionState={motionState} />
    );
    const { container, rerender } = render(view('idle'));
    const book = container.querySelector('[data-object-companion="paper-book"]')!;
    for (const [state, pose] of [
      ['listening', 'observe'],
      ['delivered', 'act'],
      ['error', 'hold'],
    ] as const) {
      rerender(view(state));
      expect(container.querySelector('[data-object-companion]')).toBe(book);
      expect(book.getAttribute('data-pose')).toBe(pose);
      expect(book.querySelector('.book-leaf')).toBeTruthy();
    }
  });
});
