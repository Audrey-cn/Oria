import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import { BotListSidebar } from '../../src/modules/bot-shell/components/BotListSidebar';
import { BotGroupConversationPane } from '../../src/modules/bot-shell/components/BotGroupConversationPane';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';
import type {
  BotOriaCoreApi,
  BotHostEvent,
  BotSession,
} from '../../src/modules/bot-shell/model/types';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('Bot optical motion states', () => {
  it.each([
    ['thinking', 'Thinking'],
    ['executing', 'Executing tools'],
    ['awaiting-approval', 'Awaiting approval'],
    ['collaborating', 'Collaborating'],
    ['error', 'Error'],
  ] as const)('exposes the explicit %s state with an accessible status', (motionState, label) => {
    const { container } = render(
      <BotOrb slug="alpha" running motionState={motionState} language="en" />
    );
    expect(container.querySelector('.bot-orb')?.getAttribute('data-motion-state')).toBe(
      motionState
    );
    expect(screen.getByRole('status', { name: label })).toBeTruthy();
  });

  it.each(['en', 'zh'] as const)('omits healthy idle presence in %s', (language) => {
    const { container } = render(<BotOrb slug="alpha" language={language} gatewayStatus="ready" />);
    expect(container.querySelector('.bot-orb')?.hasAttribute('title')).toBe(false);
    expect(container.querySelector('.bot-orb-presence')).toBeNull();
  });

  it('keeps the running fallback while allowing an explicit idle state', () => {
    const { container, rerender } = render(<BotOrb slug={null} language="en" />);
    const state = () => container.querySelector('.bot-orb')?.getAttribute('data-motion-state');
    expect(state()).toBe('idle');
    rerender(<BotOrb slug={null} running language="en" />);
    expect(state()).toBe('thinking');
    rerender(<BotOrb slug={null} running motionState="idle" language="en" />);
    expect(state()).toBe('idle');
  });

  it('tracks live tools and approval priority in both the conversation and sidebar', async () => {
    const listeners = new Set<(event: BotHostEvent) => void>();
    const session: BotSession = {
      sessionId: 'alpha-session',
      storedSessionId: 'alpha-session',
      profile: 'alpha',
      title: 'Alpha conversation',
      updatedAt: '2026-11-28',
      parentSessionId: null,
      pinned: false,
      source: 'desktop',
      archived: false,
      semanticArchive: null,
      workspaceKind: 'projectless',
      projectId: null,
      cwd: null,
    };
    const api: BotOriaCoreApi = {
      listProfiles: vi.fn(async () => ['alpha']),
      getProfileCatalog: vi.fn(async () => ({
        activeProfile: 'alpha',
        profiles: [
          {
            profile: 'alpha',
            name: 'Alpha',
            isDefault: false,
            path: '',
            gatewayRunning: false,
            model: null,
            provider: null,
            skillCount: 0,
            description: '',
            descriptionAuto: false,
          },
        ],
      })),
      listSessions: vi.fn(async () => [session]),
      getHistory: vi.fn(async () => []),
      activateSession: vi.fn(async () => {}),
      createSession: vi.fn(async () => session),
      submitPrompt: vi.fn(async () => ({ accepted: true as const })),
      onEvent: vi.fn((listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }),
    };
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { oriaCore: api } });
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await screen.findByRole('button', { name: 'Select Bot Alpha' });
    await waitFor(() => expect(document.querySelector('.bot-header .bot-orb')).toBeTruthy());
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const settleHeader = () =>
      act(() => {
        vi.advanceTimersByTime(420);
      });
    function emit(
      type: string,
      payload: unknown = {},
      envelope: { session_id?: string; seq?: number } = {}
    ) {
      act(() =>
        listeners.forEach((listener) =>
          listener({
            type,
            payload,
            session_id: session.sessionId,
            ...envelope,
            ownerId: 1,
            receivedAt: Date.now(),
          })
        )
      );
    }
    function expectLiveState(headerState: string, sidebarState = headerState) {
      expect(
        document.querySelector('.bot-header .bot-orb')?.getAttribute('data-motion-state')
      ).toBe(headerState);
      expect(
        screen
          .getByRole('button', { name: 'Select Bot Alpha' })
          .querySelector('.bot-orb')
          ?.getAttribute('data-motion-state')
      ).toBe(sidebarState);
    }
    expectLiveState('idle');
    emit('message.start');
    expectLiveState('thinking');
    emit('tool.start', { tool_id: 'failed-tool' });
    emit('turn.error', { message: 'Execution failed' });
    expectLiveState('error');
    emit('tool.progress', { tool_id: 'failed-tool' });
    expectLiveState('error');
    emit('message.start');
    expectLiveState('thinking');
    emit('tool.start', { tool_id: 'completed-tool' });
    emit('turn.completed');
    expectLiveState('idle');
    emit('tool.start', { tool_id: 'transport-tool' });
    emit('error', { message: 'Runtime unavailable' });
    expectLiveState('error');
    emit('message.start');
    emit('tool.start', { tool_id: 'first', name: 'terminal' });
    expectLiveState('thinking', 'executing');
    settleHeader();
    expectLiveState('executing');
    emit('tool.start', { tool_id: 'second', name: 'read_file' });
    settleHeader();
    expectLiveState('inspecting', 'executing');
    emit('tool.complete', { tool_id: 'first' });
    expectLiveState('inspecting', 'executing');
    emit('approval.request', { approval_id: 'approval-1', tool_name: 'terminal', command: 'pwd' });
    expectLiveState('awaiting-approval');
    emit('approval.resolved', { approval_id: 'approval-1' });
    expectLiveState('inspecting', 'executing');
    emit('tool.complete', { tool_id: 'second' });
    settleHeader();
    expectLiveState('thinking');
    emit('tool.start', { tool_id: 'unfinished' });
    await act(async () => emit('message.complete', { text: 'Done' }, { seq: 3 }));
    expectLiveState('idle');
    // Only the envelope sequence identifies these tool events as older than completion.
    emit('tool.complete', { tool_id: 'unfinished' }, { seq: 2 });
    emit('tool.progress', { tool_id: 'unfinished', context: 'A delayed tool update' }, { seq: 1 });
    emit('tool.start', { tool_id: 'other-session' }, { session_id: 'unrelated-session' });
    expectLiveState('idle');
    emit('message.start');
    expectLiveState('thinking');
    await act(async () => emit('message.complete', { status: 'error', error: 'Tool failed' }));
    expectLiveState('error');
    await act(async () => emit('message.start'));
    expectLiveState('thinking');
  });
});

function groupController(): BotGroupsController {
  const room = {
    room_id: 'room',
    name: 'Research',
    authority_gateway_id: 'desktop',
    authority_epoch: 1,
    revision: 1,
    created_at: 1,
    updated_at: 1,
    members: [{ member_id: 'alpha', profile: 'alpha', display_name: 'Alpha', handle: 'alpha' }],
  };
  return {
    available: true,
    groups: [room],
    activeGroupId: room.room_id,
    activeGroup: room,
    state: {
      room,
      context: { purpose: '', notes: '', routing: 'everyone', lead_member_id: 'alpha' },
      driver_status: {
        running: true,
        working: true,
        blocked: false,
        counts: {},
        pending_actions: [],
        member_activity: [{ member_id: 'alpha', status: 'running' }],
        peer_routes: [],
      },
    },
    events: [],
    loading: false,
    creating: false,
    sending: false,
    busy: false,
    error: null,
    selectGroup: vi.fn(),
    refresh: vi.fn(async () => {}),
    createGroupRoom: vi.fn(async () => true),
    sendMessage: vi.fn(async () => true),
    stopRoom: vi.fn(async () => true),
    retryTask: vi.fn(async () => true),
    discardTask: vi.fn(async () => true),
    approveTask: vi.fn(async () => true),
    renameRoom: vi.fn(async () => true),
    updateContext: vi.fn(async () => true),
    disbandRoom: vi.fn(async () => true),
  };
}

describe('group live optical state', () => {
  it('shows collaboration, current tool execution, approval and errors in the pane and sidebar', () => {
    const controller = groupController();
    const view = () => (
      <>
        <BotListSidebar
          language="en"
          cards={[]}
          selectedProfile={undefined}
          search=""
          onSearch={vi.fn()}
          onSelect={vi.fn()}
          onCreate={vi.fn(async () => true)}
          canCreate
          creating={false}
          loading={false}
          onSwitchToWorkbench={vi.fn()}
          groupsController={controller}
        />
        <BotGroupConversationPane language="en" controller={controller} />
      </>
    );
    const { rerender } = render(view());
    const expectState = (state: string) => {
      expect(
        document
          .querySelector('.bot-group-conversation .bot-header .bot-orb')
          ?.getAttribute('data-motion-state')
      ).toBe(state);
      expect(
        screen
          .getByRole('button', { name: 'Select Group Research' })
          .querySelector('.bot-orb')
          ?.getAttribute('data-motion-state')
      ).toBe(state);
    };
    expectState('collaborating');
    controller.state!.driver_status!.member_activity![0].tool = 'terminal';
    rerender(view());
    expectState('executing');
    controller.state!.driver_status!.pending_actions = [{ kind: 'approval', member_id: 'alpha' }];
    rerender(view());
    expectState('awaiting-approval');
    controller.state!.driver_status!.pending_actions = [];
    controller.state!.driver_status!.working = false;
    controller.state!.driver_status!.member_activity![0].status = 'complete';
    rerender(view());
    expectState('idle');
    controller.error = 'Disconnected';
    rerender(view());
    expectState('error');
  });
});
