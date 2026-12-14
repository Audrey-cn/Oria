import { readFileSync } from 'node:fs';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import { BotMaterialHandoff } from '../../src/modules/bot-shell/components/BotMaterialHandoff';
import {
  BotRuntimeProvider,
  useOptionalBotRuntime,
} from '../../src/modules/bot-shell/context/BotRuntimeContext';
import {
  cancelChiefPrompt,
  submitChiefPrompt,
} from '../../src/modules/bot-shell/model/chiefCompanionBridge';
import { useCompanionBridge } from '../../src/modules/oria-shell/hooks/useCompanionBridge';
import type { MissionControlState } from '../../src/modules/oria-shell/hooks/useMissionControlState';
import type { CompanionTargetRef } from '../../electron/shared/companion';
import { useBotShellMode } from '../../src/modules/bot-shell/hooks/useBotShellMode';
import { botComposerDrafts } from '../../src/modules/bot-shell/components/BotConversationPane';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import {
  createGroupGoal,
  readGroupGoal,
  resetGroupGoalStorage,
  saveGroupGoal,
} from '../../src/modules/bot-shell/model/groupGoalState';
import type { BotOriaCoreApi, BotSession } from '../../src/modules/bot-shell/model/types';
import type {
  PublicOriaCoreGroupContext,
  PublicOriaCoreGroupDriverStatus,
  PublicOriaCoreGroupEvent,
  PublicOriaCoreGroupJsonObject,
  PublicOriaCoreGroupRoom,
} from '../../src/types/electron-api-oria-core';

it('forwards the previewed message with an optional note to the selected room and records its receipt', async () => {
  const deliver = vi.fn(async () => true);
  render(
    <BotMaterialHandoff
      source={{
        kind: 'bot',
        entityId: 'chief',
        conversationId: 'bot-chat',
        messageId: 'row-17',
        title: 'Chief',
        originalText: 'Release gate confirmed.\nUnshared private line.',
        selectedExcerpt: 'Release gate confirmed.',
      }}
      targets={[{ kind: 'group', id: 'quality-room', name: 'Quality', available: true }]}
      language="en"
      onDeliver={deliver}
      onClose={vi.fn()}
    />
  );
  expect(deliver).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('option', { name: /Quality/ }));
  fireEvent.change(screen.getByLabelText('Add a note'), {
    target: { value: 'Please double-check before release.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText(/Forwarded to Quality/);
  expect(deliver).toHaveBeenCalledTimes(1);
  const [destination, packet, receipt] = deliver.mock.calls[0] as unknown as [
    { id: string },
    string,
    string,
  ];
  expect(destination.id).toBe('quality-room');
  expect(packet).toContain('Release gate confirmed.');
  expect(packet).toContain('Please double-check before release.');
  expect(packet).toContain('row-17');
  expect(packet).toContain(receipt);
  expect(packet).not.toContain('Unshared private line.');
});

const shellStyles = readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8');
const profile = (name: string, id: string | null = name.toLowerCase()) => ({
  name,
  profile: id,
  isDefault: id === null,
  path: '',
  gatewayRunning: false,
  model: null,
  provider: null,
  skillCount: 0,
  description: '',
  descriptionAuto: false,
});
const session = (id: string, p: string): BotSession => ({
  sessionId: id,
  storedSessionId: id,
  profile: p,
  title: id,
  updatedAt: '2026-11-27',
  parentSessionId: null,
  pinned: false,
  source: 'desktop',
  archived: false,
  semanticArchive: null,
  workspaceKind: 'projectless',
  projectId: null,
  cwd: null,
});
const roster = [
  { member_id: 'member-alpha', profile: 'alpha', display_name: 'Alpha', handle: 'alpha' },
  { member_id: 'member-beta', profile: 'beta', display_name: 'Beta', handle: 'beta' },
];
const makeRoom = (roomId = 'research-room', name = 'Research'): PublicOriaCoreGroupRoom => ({
  room_id: roomId,
  name,
  members: roster.map((member) => ({ ...member })),
  authority_gateway_id: 'desktop',
  authority_epoch: 3,
  revision: 1,
  created_at: 1_795_800_000,
  updated_at: 1_795_800_000,
});
const idleStatus = (): PublicOriaCoreGroupDriverStatus => ({
  running: true,
  working: false,
  blocked: false,
  counts: {},
  pending_actions: [],
  member_activity: [],
  peer_routes: [],
});
function groupEvent(
  kind: string,
  seq: number,
  payload: PublicOriaCoreGroupJsonObject,
  memberId?: string
): PublicOriaCoreGroupEvent {
  return {
    room_id: 'research-room',
    seq,
    event_id: `event-${seq}`,
    kind,
    actor: memberId
      ? { kind: 'member', id: memberId, profile: memberId.replace('member-', '') }
      : { kind: 'user', id: 'desktop-user' },
    payload,
    created_at: 1_795_800_000 + seq,
  };
}
let direct: BotOriaCoreApi;
let rooms: PublicOriaCoreGroupRoom[];
let context: PublicOriaCoreGroupContext;
let driver: PublicOriaCoreGroupDriverStatus;
let events: PublicOriaCoreGroupEvent[];
function makeRuntime() {
  return {
    listGroups: vi.fn(async () => ({ rooms: [...rooms], next_offset: null })),
    getGroupState: vi.fn(async ({ room_id }: { room_id: string }) => ({
      room: rooms.find((room) => room.room_id === room_id)!,
      context: { ...context },
      driver_status: {
        ...driver,
        pending_actions: [...driver.pending_actions],
        member_activity: [...(driver.member_activity ?? [])],
      },
    })),
    getGroupLog: vi.fn(async ({ since_seq = 0 }: { since_seq?: number }) => ({
      events: events.filter((event) => event.seq > since_seq),
      cursor: events.at(-1)?.seq ?? since_seq,
      latest_seq: events.at(-1)?.seq ?? 0,
      has_more: false,
      authority: { gateway_id: 'desktop', epoch: 3 },
    })),
    createGroup: vi.fn(
      async (input: {
        room_id: string;
        name: string;
        members: PublicOriaCoreGroupRoom['members'];
      }) => {
        const room = { ...makeRoom(input.room_id, input.name), members: input.members };
        rooms = [...rooms, room];
        return { room };
      }
    ),
    updateGroupContext: vi.fn(
      async (input: PublicOriaCoreGroupContext & { room_id: string; event_id: string }) => {
        context = {
          purpose: input.purpose,
          notes: input.notes,
          routing: input.routing,
          lead_member_id: input.lead_member_id,
        };
        return { context, event: groupEvent('room.context', events.length + 1, { ...context }) };
      }
    ),
    renameGroup: vi.fn(async ({ room_id, name }: { room_id: string; name: string }) => {
      rooms = rooms.map((room) => (room.room_id === room_id ? { ...room, name } : room));
      return { room: rooms.find((room) => room.room_id === room_id)! };
    }),
    disbandGroup: vi.fn(async ({ room_id }: { room_id: string }) => {
      rooms = rooms.filter((room) => room.room_id !== room_id);
      return { tombstone: { room_id, disbanded_at: 1_795_800_100, idempotent: false } };
    }),
    sendGroupMessage: vi.fn(async (input: { payload: { text: string; thread_id: string } }) => ({
      event: groupEvent('message.user', events.length + 1, input.payload),
      accepted: true,
      driver_started: true,
    })),
    stopGroup: vi.fn(async (_input: { room_id: string; cancel_id?: string }) => ({ cancelled: 2 })),
    retryGroupTask: vi.fn(
      async (_input: {
        room_id: string;
        member_id: string;
        task_id: string;
        execution_generation: number;
      }) => ({ retried: true })
    ),
    discardGroupTask: vi.fn(
      async (_input: {
        room_id: string;
        member_id: string;
        task_id: string;
        execution_generation: number;
      }) => ({ discarded: true })
    ),
    approveGroupTask: vi.fn(
      async (_input: {
        room_id: string;
        member_id: string;
        task_id: string;
        execution_generation: number;
        request_id: string;
        choice: 'once' | 'deny';
      }) => ({ approved: true, result: {} })
    ),
  };
}
let runtime: ReturnType<typeof makeRuntime>;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.removeItem('new-cc-bot-panels:v1');
  botComposerDrafts.clear();
  resetGroupGoalStorage();
  rooms = [makeRoom()];
  context = {
    purpose: 'Find the answer',
    notes: 'Cite sources',
    routing: 'lead',
    lead_member_id: 'member-alpha',
  };
  driver = idleStatus();
  events = [];
  direct = {
    listProfiles: vi.fn(async () => ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta']),
    getProfileCatalog: vi.fn(async () => ({
      activeProfile: null,
      profiles: [
        profile('Default', null),
        ...['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta'].map((name) =>
          profile(name)
        ),
      ],
    })),
    listSessions: vi.fn(async () => [session('a', 'alpha'), session('b', 'beta')]),
    activateSession: vi.fn(async () => {}),
    getHistory: vi.fn(async (id) => [
      { role: 'assistant' as const, content: `History ${id}`, rowId: 1 },
    ]),
    createSession: vi.fn(async (input) => ({
      sessionId: 'created',
      storedSessionId: 'created',
      profile: input.profile ?? null,
      workspaceKind: 'projectless' as const,
      projectId: null,
      cwd: null,
    })),
    submitPrompt: vi.fn(async () => ({ accepted: true as const })),
    interrupt: vi.fn(async () => ({ accepted: true as const, status: 'interrupted' as const })),
    onEvent: vi.fn(() => () => {}),
  };
  runtime = makeRuntime();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCore: direct, oriaCoreRuntime: runtime },
  });
});
afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('follows the visible Bot Studio selection and allows Companion target changes', async () => {
  events = [groupEvent('message.member', 1, { text: 'Research update' }, 'member-alpha')];
  let select!: (target: CompanionTargetRef) => void;
  const updateMissionState = vi.fn(async () => {});
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCore: direct,
      oriaCoreRuntime: runtime,
      companion: {
        surface: 'main',
        updateMissionState,
        onTargetSelected: (listener: typeof select) => {
          select = listener;
          return () => {};
        },
        onGenieCollapse: () => () => {},
        onHomeDive: () => () => {},
        onApprovalAction: () => () => {},
      },
    },
  });
  const mission = { inProgress: [], needsReview: [], delivered: [] } as MissionControlState;
  let isBotsMode = true;
  const { result, rerender } = renderHook(
    () => {
      useCompanionBridge(mission, true, false);
      return useOptionalBotRuntime()!;
    },
    {
      wrapper: ({ children }) => (
        <BotRuntimeProvider language="en" isBotsMode={isBotsMode}>
          {children}
        </BotRuntimeProvider>
      ),
    }
  );
  await waitFor(() => expect(result.current.groups.groups).toHaveLength(1));
  const expectTarget = (activeTargetId: string) =>
    expect(updateMissionState).toHaveBeenLastCalledWith(
      expect.objectContaining({ activeTargetId })
    );

  act(() => result.current.shell.selectProfile('beta'));
  await waitFor(() => expectTarget('bot:beta'));

  act(() => result.current.groups.selectGroup('research-room'));
  await waitFor(() => expectTarget('group:research-room'));
  await waitFor(() =>
    expect(updateMissionState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        activeTargetSessionId: 'research-room',
        activeTargetConversation: [expect.objectContaining({ text: 'Research update' })],
      })
    )
  );

  isBotsMode = false;
  rerender();
  await waitFor(() => expectTarget('chief'));
  act(() => select({ kind: 'bot', profileId: 'alpha' }));
  await waitFor(() => expectTarget('bot:alpha'));
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expectTarget('chief'));

  isBotsMode = true;
  rerender();
  await waitFor(() => expectTarget('group:research-room'));
  act(() => {
    result.current.groups.selectGroup(null);
    result.current.shell.selectProfile(null);
  });
  await waitFor(() => expectTarget('chief'));
});

it('loads and routes the Companion group while Bot Studio stays on its own selection', async () => {
  events = [groupEvent('message.member', 1, { text: 'Research update' }, 'member-alpha')];
  let select!: (target: CompanionTargetRef) => void;
  const updateMissionState = vi.fn(async () => {});
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCore: direct,
      oriaCoreRuntime: runtime,
      companion: {
        surface: 'main',
        updateMissionState,
        onTargetSelected: (listener: typeof select) => {
          select = listener;
          return () => {};
        },
        onGenieCollapse: () => () => {},
        onHomeDive: () => () => {},
        onApprovalAction: () => () => {},
      },
    },
  });
  const mission = { inProgress: [], needsReview: [], delivered: [] } as MissionControlState;
  const { result } = renderHook(
    () => {
      useCompanionBridge(mission, true, false);
      return useOptionalBotRuntime()!;
    },
    {
      wrapper: ({ children }) => <BotRuntimeProvider language="en">{children}</BotRuntimeProvider>,
    }
  );
  await waitFor(() =>
    expect(updateMissionState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        activeTargetId: 'chief',
        targets: expect.arrayContaining([
          expect.objectContaining({
            id: 'group:research-room',
            memberCount: 2,
            memberTargetIds: ['bot:alpha', 'bot:beta'],
          }),
          expect.objectContaining({ id: 'bot:alpha', name: 'Alpha' }),
        ]),
      })
    )
  );
  act(() => {
    result.current.shell.selectProfile('beta');
    select({ kind: 'group', roomId: 'research-room' });
  });
  await waitFor(() =>
    expect(updateMissionState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        chiefConversation: [],
        activeTargetId: 'group:research-room',
        activeTargetSessionId: 'research-room',
        activeTargetConversation: [
          expect.objectContaining({ senderName: 'Alpha', text: 'Research update' }),
        ],
      })
    )
  );

  runtime.sendGroupMessage.mockImplementationOnce(async (input) => {
    driver.working = true;
    const event = groupEvent('message.user', 2, input.payload);
    events.push(event);
    return { event, accepted: true, driver_started: true };
  });
  await act(async () =>
    expect(await submitChiefPrompt({ text: 'Continue the research' })).toBe(true)
  );
  expect(runtime.sendGroupMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      room_id: 'research-room',
      payload: expect.objectContaining({ text: expect.stringMatching(/^Continue the research\b/) }),
    })
  );
  act(() => select({ kind: 'bot', profileId: 'alpha' }));
  await waitFor(() =>
    expect(updateMissionState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        activeTargetId: 'bot:alpha',
        activeTargetSessionId: 'a',
        activeTargetConversation: [expect.objectContaining({ text: 'History a' })],
      })
    )
  );
  await act(async () => {
    expect(await cancelChiefPrompt(undefined, { kind: 'group', roomId: 'research-room' })).toBe(
      true
    );
    expect(await submitChiefPrompt({ text: 'Ask Alpha' })).toBe(true);
  });
  expect(runtime.stopGroup).toHaveBeenCalledWith(
    expect.objectContaining({ room_id: 'research-room' })
  );
  expect(direct.submitPrompt).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'a' }));
  expect(result.current.shell.selectedProfile).toBe('beta');
  expect(result.current.groups.activeGroupId).toBeNull();
});

async function mount() {
  render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
  await screen.findByRole('button', { name: 'Select Bot Alpha' });
  fireEvent.click(screen.getByRole('button', { name: 'Select Bot Alpha' }));
  await within(screen.getByRole('log')).findByText('History a');
}
async function chooseGroup() {
  fireEvent.click(await screen.findByRole('button', { name: 'Select Group Research' }));
  await waitFor(() =>
    expect(runtime.getGroupState).toHaveBeenCalledWith(
      expect.objectContaining({ room_id: 'research-room' })
    )
  );
  await screen.findByRole('button', { name: 'Group activity' });
}
async function openCreate() {
  fireEvent.click(await screen.findByRole('button', { name: 'New Bot / Group', exact: true }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'New Group' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Group name' }), {
    target: { value: 'Project team' },
  });
}
function selectMember(name: string) {
  fireEvent.click(
    screen.getByRole('checkbox', { name: new RegExp(`^(?:Member )?${name}(?:\\b|$)`, 'i') })
  );
}
function send(text: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

function GroupModeHarness() {
  const { botsSurface, isBotsMode, modeToggle } = useBotShellMode('en');
  return (
    <>
      <main aria-label="Workbench" aria-hidden={isBotsMode} inert={isBotsMode}>
        {modeToggle}
      </main>
      {botsSurface}
    </>
  );
}

describe('hosted groups in the real Bot Shell', () => {
  it('retains the group settings drawer when returning from Activity', async () => {
    render(<GroupModeHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
    await chooseGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    const panel = screen.getByRole('complementary', { name: 'Group settings' });
    fireEvent.keyDown(panel, { key: 'Escape' });

    expect(panel.isConnected).toBe(true);
    expect(panel.hidden).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    expect(screen.getByRole('complementary', { name: 'Group settings' })).toBe(panel);
  });

  it.each(['settings', 'tasks'] as const)(
    'keeps the %s panel when returning to a group after a mode switch and reload',
    async (kind) => {
      const view = render(<GroupModeHarness />);
      const enterBots = () =>
        fireEvent.click(screen.getByRole('button', { name: 'Switch to Bots' }));
      enterBots();
      await chooseGroup();
      fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
      const label = kind === 'settings' ? 'Group settings' : 'Activity';
      fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
      if (kind === 'settings') fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
      const panel = screen.getByRole('complementary', { name: label });
      if (kind === 'settings') expect(within(panel).queryByText('Group settings')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Back to Workbench' }));
      enterBots();
      expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
      expect(screen.getByRole('complementary', { name: label })).toBe(panel);
      view.unmount();
      render(<GroupModeHarness />);
      enterBots();
      expect(await screen.findByRole('log', { name: 'Research' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
      expect(screen.getByRole('complementary', { name: label })).toBeTruthy();
      expect(document.querySelector('.bot-conversation')?.getAttribute('data-drawer-open')).toBe(
        'true'
      );
    }
  );

  it('keeps the chat stage free of goal controls and offers a conversational hint when empty', async () => {
    await mount();
    await chooseGroup();
    const timeline = screen.getByRole('log', { name: 'Research' });
    expect(
      await within(timeline).findByText('Tell the group what you’d like to accomplish together.')
    ).toBeTruthy();
    expect(timeline.closest('.bot-chat-column')?.querySelector('.bot-group-task-board')).toBeNull();
    expect(
      within(timeline).queryByRole('button', { name: /set group goal|goal grill/i })
    ).toBeNull();
  });

  it('offers a jump to bottom above the group composer only past 160px', async () => {
    events = [groupEvent('message.member', 1, { text: 'Latest reply' }, 'member-alpha')];
    await mount();
    await chooseGroup();
    const timeline = screen.getByRole('log', { name: 'Research' });
    await within(timeline).findByText('Latest reply');
    const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      timeline.scrollTop = Math.min(top ?? 0, timeline.scrollHeight - timeline.clientHeight);
      fireEvent.scroll(timeline);
    });
    Object.defineProperties(timeline, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 400 },
      scrollTo: { configurable: true, value: scrollTo },
    });
    fireEvent.scroll(timeline, { target: { scrollTop: 440 } });
    expect(screen.queryByRole('button', { name: 'Jump to bottom' })).toBeNull();
    fireEvent.scroll(timeline, { target: { scrollTop: 439 } });
    const jump = screen.getByRole('button', { name: 'Jump to bottom' });
    expect(jump.classList.contains('bot-jump-to-bottom')).toBe(true);
    expect(jump.closest('form')?.querySelector('textarea')).toBe(
      screen.getByRole('textbox', { name: 'Message' })
    );
    fireEvent.click(jump);
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' });
    expect(screen.queryByRole('button', { name: 'Jump to bottom' })).toBeNull();
  });

  it('shows two drawer tabs and creates a group goal inline', async () => {
    const getWorkspaceConfig = vi.fn(async ({ profile }: { profile: string | null }) => ({
      profile,
      values: { sshHost: null },
    }));
    Object.assign(runtime, { getWorkspaceConfig });
    await mount();
    await chooseGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
    const drawer = screen.getByRole('complementary', { name: 'Activity' });
    expect(
      within(drawer)
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    ).toEqual(['Activity', 'Settings']);
    expect(within(drawer).getByRole('tab', { name: 'Activity', selected: true })).toBeTruthy();
    expect(within(drawer).queryByRole('heading', { name: 'Research' })).toBeNull();
    await waitFor(() => expect(getWorkspaceConfig).toHaveBeenCalledWith({ profile: 'beta' }));
    expect(within(drawer).queryByRole('region', { name: 'Environments' })).toBeNull();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Set group goal' }));
    fireEvent.change(within(drawer).getByRole('textbox', { name: 'Group goal' }), {
      target: { value: 'Map the evidence' },
    });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save', exact: true }));
    expect(await within(drawer).findByRole('button', { name: 'Edit group goal' })).toHaveProperty(
      'textContent',
      'Map the evidence'
    );
    expect(readGroupGoal('research-room')?.title).toBe('Map the evidence');
    expect(
      within(screen.getByRole('log', { name: 'Research' })).queryByText(
        'Tell the group what you’d like to accomplish together.'
      )
    ).toBeNull();
    const boardDisclosure = within(drawer).getByText('Group Goal & Task Board');
    fireEvent.click(boardDisclosure);
    const board = await within(drawer).findByRole('region', {
      name: 'Group Goal & Task Board · Research',
    });
    fireEvent.click(within(board).getByRole('button', { name: 'Goal Grill' }));
    await waitFor(() =>
      expect(runtime.sendGroupMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ text: expect.stringContaining('Map the evidence') }),
        })
      )
    );
    fireEvent.click(within(drawer).getByRole('tab', { name: 'Settings' }));
    expect(screen.getByRole('complementary', { name: 'Group settings' })).toBe(drawer);
    expect(within(drawer).getByRole('tab', { name: 'Settings', selected: true })).toBeTruthy();
    expect(within(drawer).getByRole('textbox', { name: 'Group name' })).toBeTruthy();
    fireEvent.click(within(drawer).getByRole('button', { name: '2 members' }));
    const members = within(screen.getByRole('dialog', { name: 'Member Management' }));
    fireEvent.click(members.getByRole('button', { name: 'Add member' }));
    expect(members.getByRole('option', { name: 'Gamma' })).toBeTruthy();
  });

  it('reveals a paused stage inside the owning group activity without a second disclosure', async () => {
    const goal = createGroupGoal('research-room', {
      title: 'Check sources',
      stages: [{ title: 'Review the sources', ownerBot: 'alpha' }],
    });
    goal.stages[0].status = 'in_progress';
    const saved = saveGroupGoal(goal, null).goal!;
    const task = {
      id: 'original-stage',
      title: 'Review the sources',
      groupId: saved.roomId,
      botId: 'alpha',
      backend: 'oriaCore',
      status: 'paused',
      tier: 'long-running',
      approvals: [],
      prompt: 'Compare source notes',
      createdAt: 10,
      updatedAt: 20,
      eventSeq: 2,
      retryCount: 0,
      metadata: { goalId: saved.goalId, stageId: saved.stages[0].id, stageOwner: 'alpha' },
    };
    Object.assign(window.electronAPI, {
      botTaskLedger: {
        overview: async () => ({ tasks: [task], recoveryBackupPath: null }),
        onChanged: () => () => {},
      },
    });
    await mount();
    await chooseGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
    const button = await screen.findByRole('button', { name: 'Resume stage: Review the sources' });
    expect(button.closest('details')?.open).toBe(true);
    expect(button.closest('[data-task-id]')?.getAttribute('data-task-id')).toBe(task.id);
  });

  it('renames an existing goal in place and shows only the current room’s activity and outputs', async () => {
    const goal = createGroupGoal('research-room', {
      title: 'Original goal',
      stages: [{ title: 'Review the sources', ownerBot: 'alpha' }],
    });
    const saved = saveGroupGoal(goal, null).goal!;
    events = [
      groupEvent(
        'message.member',
        1,
        { text: 'Found evidence in file:///tmp/evidence.pdf' },
        'member-alpha'
      ),
      {
        ...groupEvent('message.member', 2, { text: 'Different room' }, 'member-beta'),
        room_id: 'other-room',
      },
    ];
    await mount();
    await chooseGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
    const drawer = screen.getByRole('complementary', { name: 'Activity' });
    const activity = within(drawer).getByRole('region', { name: 'Recent activity' });
    fireEvent.click(within(activity).getByRole('button', { name: 'Alpha' }));
    expect(await within(activity).findByText(/Found evidence/)).toBeTruthy();
    expect(within(activity).queryByText('Different room')).toBeNull();
    expect(await within(drawer).findByRole('region', { name: 'Outputs' })).toHaveProperty(
      'textContent',
      expect.stringContaining('evidence.pdf')
    );
    fireEvent.click(within(drawer).getByRole('button', { name: 'Edit group goal' }));
    fireEvent.change(within(drawer).getByRole('textbox', { name: 'Group goal' }), {
      target: { value: 'Updated goal' },
    });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save', exact: true }));
    expect(await within(drawer).findByText('Updated goal')).toBeTruthy();
    expect(readGroupGoal('research-room')).toMatchObject({
      goalId: saved.goalId,
      title: 'Updated goal',
      stages: saved.stages,
    });
  });

  it.each([true, false])(
    'groups configured environments by endpoint and keeps a single screen with pill switching (shared: %s)',
    async (shared) => {
      const getWorkspaceConfig = vi.fn(async ({ profile }: { profile: string | null }) => ({
        profile,
        values:
          profile === null
            ? { sshHost: '' }
            : {
                sshHost: profile === 'alpha' ? 'render-host' : 'Render-Host',
                sshPort: profile === 'alpha' || shared ? 22 : 2222,
                sshUser: shared ? 'builder' : profile,
                deviceAlias: profile === 'alpha' ? 'Render device' : 'Beta device',
              },
      }));
      Object.assign(runtime, { getWorkspaceConfig });
      await mount();
      await chooseGroup();
      fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
      const environments = await screen.findByRole('region', { name: 'Environments' });
      expect(
        await within(environments).findByRole('heading', { name: 'Render device' })
      ).toBeTruthy();
      expect(environments.querySelectorAll('.bot-env-card')).toHaveLength(1);
      if (shared) {
        expect(
          within(environments).queryByRole('tablist', { name: 'Switch group device' })
        ).toBeNull();
        expect(within(environments).queryByRole('heading', { name: 'Beta device' })).toBeNull();
      } else {
        const switcher = within(environments).getByRole('tablist', {
          name: 'Switch group device',
        });
        expect(within(switcher).getByRole('tab', { name: 'Render device' })).toBeTruthy();
        const betaTab = within(switcher).getByRole('tab', { name: 'Beta device' });
        fireEvent.click(betaTab);
        expect(
          await within(environments).findByRole('heading', { name: 'Beta device' })
        ).toBeTruthy();
        expect(environments.querySelectorAll('.bot-env-card')).toHaveLength(1);
      }
      expect(getWorkspaceConfig).toHaveBeenCalledWith({ profile: 'alpha' });
      expect(getWorkspaceConfig).toHaveBeenCalledWith({ profile: 'beta' });
    }
  );

  it('creates an in-chat group draft and opens the returned room only on explicit navigation', async () => {
    direct.listSessions = vi.fn(async () => [
      session('a', 'alpha'),
      session('b', 'beta'),
      { ...session('chief', 'default'), title: 'Bot Chat' },
    ]);
    direct.getHistory = vi.fn(async (id) => [
      {
        role: 'assistant' as const,
        rowId: 1,
        content:
          id === 'chief'
            ? 'History chief\n```newcc-group-draft\n{"name":"Inline studio","purpose":"Build together","members":["default","@beta"],"routing":"everyone"}\n```'
            : `History ${id}`,
      },
    ]);
    await mount();
    const chief = screen.getByRole('button', { name: 'Select Bot Oria' });
    fireEvent.click(screen.getByRole('button', { name: chief.getAttribute('aria-label')! }));
    const create = await within(screen.getByRole('log')).findByRole('button', {
      name: 'Create Group',
      exact: true,
    });
    fireEvent.click(create);
    const open = await screen.findByRole('button', { name: 'Open Group', exact: true });
    expect(runtime.createGroup).toHaveBeenCalledOnce();
    const input = runtime.createGroup.mock.calls[0][0];
    expect(input.members.map((member) => member.profile)).toEqual(['default', 'beta']);
    expect(runtime.updateGroupContext).toHaveBeenCalledWith(
      expect.objectContaining({
        room_id: input.room_id,
        purpose: 'Build together',
        routing: 'everyone',
        lead_member_id: '',
      })
    );
    expect(
      screen
        .getByRole('button', { name: chief.getAttribute('aria-label')! })
        .getAttribute('aria-current')
    ).toBe('true');
    fireEvent.click(open);
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Select Group Inline studio' })
          .getAttribute('aria-current')
      ).toBe('true')
    );
    expect(chief.getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: chief.getAttribute('aria-label')! }));
    expect(await screen.findByRole('button', { name: 'Open Group', exact: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create Group', exact: true })).toBeNull();
  });

  it('opens the selected Bot and group Activity from their centered identities', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Beta' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bot activity' }));
    const activity = screen.getByRole('complementary', { name: 'Activity' });
    expect(within(activity).getByRole('tab', { name: 'Activity', selected: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Select Group Research' }));
    const groupActivity = await screen.findByRole('button', { name: 'Group activity' });
    expect(groupActivity.getAttribute('aria-expanded')).toBe('true');
    expect(groupActivity.getAttribute('title')).toBeNull();
    fireEvent.click(groupActivity);
    expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
    fireEvent.click(groupActivity);
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    expect(await screen.findByRole('textbox', { name: 'Group name' })).toHaveProperty(
      'value',
      'Research'
    );
    expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Alpha' }));
    expect(await within(screen.getByRole('log')).findByText('History a')).toBeTruthy();
  });
  it.each(['missing', 'rejected'])(
    'keeps direct conversations usable when group capability is %s',
    async (capability) => {
      if (capability === 'missing')
        delete (window.electronAPI as unknown as { oriaCoreRuntime?: unknown }).oriaCoreRuntime;
      else runtime.listGroups.mockRejectedValue(new Error('Groups unavailable'));
      await mount();
      expect(screen.queryByRole('button', { name: 'New Group' })).toBeNull();
      send('Direct still works');
      await waitFor(() =>
        expect(direct.submitPrompt).toHaveBeenCalledWith({
          sessionId: 'a',
          submissionId: expect.any(String),
          text: expect.stringMatching(/^Direct still works\n\n<oria-bot-delegation-context>/),
        })
      );
    }
  );

  it('creates two distinct profiles with default Lead routing, seating Default as profile default', async () => {
    vi.mocked(direct.getProfileCatalog!).mockResolvedValue({
      activeProfile: null,
      profiles: [
        profile('Default', null),
        profile('Default duplicate', 'default'),
        profile('Alpha'),
        profile('Beta'),
      ],
    });
    await mount();
    await openCreate();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(
      (screen.getByRole('button', { name: 'Create Group' }) as HTMLButtonElement).disabled
    ).toBe(true);
    selectMember('Oria');
    expect(
      (screen.getByRole('button', { name: 'Create Group' }) as HTMLButtonElement).disabled
    ).toBe(true);
    selectMember('Beta');
    fireEvent.click(screen.getByRole('button', { name: 'Create Group' }));
    await waitFor(() => expect(runtime.createGroup).toHaveBeenCalledOnce());
    const input = runtime.createGroup.mock.calls[0][0];
    expect(input).toEqual({
      room_id: expect.any(String),
      name: 'Project team',
      members: [
        expect.objectContaining({
          profile: 'default',
          member_id: expect.any(String),
          handle: expect.any(String),
        }),
        expect.objectContaining({
          profile: 'beta',
          member_id: expect.any(String),
          handle: expect.any(String),
        }),
      ],
    });
    expect(new Set(input.members.map((member) => member.profile)).size).toBe(2);
    await waitFor(() =>
      expect(runtime.updateGroupContext).toHaveBeenCalledWith({
        room_id: input.room_id,
        event_id: expect.any(String),
        purpose: '',
        notes: '',
        routing: 'lead',
        lead_member_id: input.members[0].member_id,
      })
    );
    expect(
      (await screen.findByRole('button', { name: 'Select Group Project team' })).getAttribute(
        'aria-current'
      )
    ).toBe('true');
    expect(
      screen.getByRole('button', { name: 'Select Bot Alpha' }).getAttribute('aria-current')
    ).toBeNull();
  });

  it('enforces the six unique profile limit and uses the first selection as lead', async () => {
    await mount();
    await openCreate();
    for (const name of ['Beta', 'Alpha', 'Gamma', 'Delta', 'Epsilon', 'Zeta']) selectMember(name);
    const seventh = screen.getByRole('checkbox', {
      name: /^(?:Member )?Eta\b/i,
    }) as HTMLInputElement;
    expect(seventh.disabled).toBe(true);
    expect(
      screen.getAllByRole('checkbox').filter((checkbox) => (checkbox as HTMLInputElement).checked)
    ).toHaveLength(6);
    fireEvent.click(screen.getByRole('button', { name: 'Create Group' }));
    await waitFor(() => expect(runtime.createGroup).toHaveBeenCalledOnce());
    const members = runtime.createGroup.mock.calls[0][0].members;
    expect(members).toHaveLength(6);
    expect(new Set(members.map((member) => member.profile)).size).toBe(6);
    expect(members[0].profile).toBe('beta');
    expect(runtime.updateGroupContext).toHaveBeenCalledWith(
      expect.objectContaining({ lead_member_id: members[0].member_id })
    );
  });

  it('keeps per-Bot drafts through group navigation and a full Bots surface remount', async () => {
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Select Bot Alpha' }));
    await within(screen.getByRole('log')).findByText('History a');
    const composer = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(composer(), { target: { value: 'Alpha draft before group' } });
    await chooseGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Beta' }));
    await within(screen.getByRole('log')).findByText('History b');
    expect(composer().value).toBe('');
    fireEvent.change(composer(), { target: { value: 'Beta separate draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Alpha' }));
    await within(screen.getByRole('log')).findByText('History a');
    expect(composer().value).toBe('Alpha draft before group');
    view.unmount();
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Select Bot Alpha' }));
    await within(screen.getByRole('log')).findByText('History a');
    expect(composer().value).toBe('Alpha draft before group');
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Beta' }));
    await within(screen.getByRole('log')).findByText('History b');
    expect(composer().value).toBe('Beta separate draft');
  });

  it('keeps separate group drafts across rooms, direct Bots, and a full Bots surface remount', async () => {
    rooms.push(makeRoom('studio-room', 'Studio'));
    const view = render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await chooseGroup();
    const composer = () => screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(composer(), { target: { value: 'Research draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select Group Studio' }));
    await waitFor(() => expect(composer().disabled).toBe(false));
    expect(composer().value).toBe('');
    fireEvent.change(composer(), { target: { value: 'Studio draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Alpha' }));
    await within(screen.getByRole('log')).findByText('History a');
    expect(composer().value).toBe('');
    fireEvent.change(composer(), { target: { value: 'Direct draft' } });
    await chooseGroup();
    expect(composer().value).toBe('Research draft');
    view.unmount();
    render(<BotShell language="en" onSwitchToWorkbench={vi.fn()} />);
    await chooseGroup();
    expect(composer().value).toBe('Research draft');
    fireEvent.click(screen.getByRole('button', { name: 'Select Group Studio' }));
    await waitFor(() => expect(composer().disabled).toBe(false));
    expect(composer().value).toBe('Studio draft');
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Alpha' }));
    await within(screen.getByRole('log')).findByText('History a');
    expect(composer().value).toBe('Direct draft');
  });

  it.each([false, true])(
    'clears only an accepted source-room draft after navigation (newer edit: %s)',
    async (editSource) => {
      rooms.push(makeRoom('studio-room', 'Studio'));
      let finish!: (result: Awaited<ReturnType<typeof runtime.sendGroupMessage>>) => void;
      runtime.sendGroupMessage.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      await mount();
      await chooseGroup();
      const composer = () =>
        screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
      send('Submitted Research draft');
      await waitFor(() => expect(runtime.sendGroupMessage).toHaveBeenCalledOnce());
      fireEvent.click(screen.getByRole('button', { name: 'Select Group Studio' }));
      await waitFor(() => expect(composer().disabled).toBe(false));
      fireEvent.change(composer(), { target: { value: 'Unsent Studio draft' } });
      expect(
        screen
          .getByRole('button', { name: 'Select Group Research' })
          .querySelector('[data-motion-state]')
          ?.getAttribute('data-motion-state')
      ).toBe('thinking');
      if (editSource) {
        await chooseGroup();
        fireEvent.change(composer(), { target: { value: 'Newer Research edit' } });
        fireEvent.click(screen.getByRole('button', { name: 'Select Group Studio' }));
        await waitFor(() => expect(composer().disabled).toBe(false));
      }
      await act(async () =>
        finish({
          event: groupEvent('message.user', 1, {
            text: 'Submitted Research draft',
            thread_id: 'accepted-thread',
          }),
          accepted: true,
          driver_started: true,
        })
      );
      expect(composer().value).toBe('Unsent Studio draft');
      await chooseGroup();
      expect(composer().value).toBe(editSource ? 'Newer Research edit' : '');
    }
  );

  it('keeps a rejected source-room draft when the send fails after navigation', async () => {
    let reject!: (reason: Error) => void;
    runtime.sendGroupMessage.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        })
    );
    await mount();
    await chooseGroup();
    send('Retry this Research draft');
    await waitFor(() => expect(runtime.sendGroupMessage).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Alpha' }));
    await within(screen.getByRole('log')).findByText('History a');
    await act(async () => reject(new Error('Delayed group send failure')));
    await chooseGroup();
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(
      'Retry this Research draft'
    );
    expect(await screen.findByText('Delayed group send failure')).toBeTruthy();
  });

  it.each(['executing', 'awaiting-approval', 'error'] as const)(
    'keeps a background group orb in its %s state while a direct Bot is selected',
    async (motion) => {
      if (motion === 'executing')
        driver = {
          ...idleStatus(),
          working: true,
          member_activity: [{ member_id: 'member-beta', status: 'running', tool: 'web_search' }],
        };
      if (motion === 'awaiting-approval')
        driver.pending_actions = [
          {
            kind: 'approval',
            member_id: 'member-beta',
            task_id: 'approval-task',
            execution_generation: 1,
            request_id: 'approval-1',
          },
        ];
      if (motion === 'error') driver.last_error = 'Background group error';
      await mount();
      await chooseGroup();
      const groupOrb = () =>
        screen
          .getByRole('button', { name: 'Select Group Research' })
          .querySelector('[data-motion-state]');
      await waitFor(() => expect(groupOrb()?.getAttribute('data-motion-state')).toBe(motion));
      fireEvent.click(screen.getByRole('button', { name: 'Select Bot Alpha' }));
      await within(screen.getByRole('log')).findByText('History a');
      expect(groupOrb()?.getAttribute('data-motion-state')).toBe(motion);
    }
  );

  it('switches group and direct panes without leaving two visible selections', async () => {
    await mount();
    await chooseGroup();
    expect(within(screen.getByRole('log')).queryByText('History a')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Select Group Research' }).getAttribute('aria-current')
    ).toBe('true');
    expect(
      screen.getByRole('button', { name: 'Select Bot Alpha' }).getAttribute('aria-current')
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Select Bot Beta' }));
    expect(await within(screen.getByRole('log')).findByText('History b')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Group activity' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Select Group Research' }).getAttribute('aria-current')
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Select Bot Beta' }).getAttribute('aria-current')
    ).toBe('true');
  });

  it('renders gateway assignment handles, member attribution, and Markdown in the group timeline', async () => {
    events = [
      groupEvent('message.user', 1, { text: 'Please investigate', thread_id: 'thread-source' }),
      groupEvent('room.assignment', 2, {
        discussion_event_id: 'event-1',
        thread_id: 'thread-source',
        task_id: 'task-lead',
        lead_member_id: 'member-alpha',
        member_ids: ['member-beta'],
        fallback: false,
      }),
      groupEvent(
        'message.member',
        3,
        {
          text: '**Verified result** with [source](https://example.com/source)',
          thread_id: 'thread-source',
          member_id: 'member-beta',
        },
        'member-beta'
      ),
    ];
    await mount();
    await chooseGroup();
    const log = within(screen.getByRole('log'));
    expect(await log.findByText('Please investigate')).toBeTruthy();
    expect((await log.findByText('Verified result')).tagName).toBe('STRONG');
    expect(log.getByRole('link', { name: 'source' }).getAttribute('href')).toBe(
      'https://example.com/source'
    );
    expect(log.getAllByText(/@beta/).length).toBeGreaterThan(0);
    expect(log.getByText(/assign|gave/i)).toBeTruthy();
    expect(log.getByRole('article', { name: 'Beta' }).textContent).toContain('@beta');
  });

  it('shows a queued member orb, a running mascot, and the active tool', async () => {
    driver = {
      ...idleStatus(),
      working: true,
      member_activity: [
        { member_id: 'member-alpha', status: 'queued', thread_id: 'thread-1' },
        { member_id: 'member-beta', status: 'running', thread_id: 'thread-1', tool: 'web_search' },
        { member_id: 'not-seated', status: 'running', tool: 'secret_tool' },
      ],
    };
    await mount();
    await chooseGroup();
    const log = screen.getByRole('log');
    expect(await within(log).findByText('web_search', { exact: false })).toBeTruthy();
    expect(within(log).getByText('Alpha', { exact: false })).toBeTruthy();
    expect(within(log).getByText('Beta', { exact: false })).toBeTruthy();
    expect(log.querySelectorAll('[data-bot-group-activity]')).toHaveLength(2);
    expect(log.querySelector('[data-bot-group-activity="queued"] .bot-orb')).toBeTruthy();
    expect(
      log.querySelector('[data-bot-group-activity="running"] [data-oria-mascot-state="tool"]')
    ).toBeTruthy();
    expect(screen.queryByText('secret_tool')).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('inserts clicked and keyboard mentions, then sends only the native group message envelope', async () => {
    await mount();
    await chooseGroup();
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '@', selectionStart: 1, selectionEnd: 1 } });
    const all = await screen.findByRole('option', { name: /all members/i });
    await act(async () => {
      fireEvent.click(all);
    });
    expect(input.value).toBe('@all ');
    fireEvent.change(input, { target: { value: '@be', selectionStart: 3, selectionEnd: 3 } });
    const beta = await screen.findByRole('option', { name: /beta/i });
    await act(async () => {
      fireEvent.click(beta);
    });
    expect(input.value).toBe('@beta ');
    fireEvent.change(input, { target: { value: '@beta @al', selectionStart: 9, selectionEnd: 9 } });
    await screen.findByRole('option', { name: /alpha/i });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(input.value).toBe('@beta @alpha ');
    expect(runtime.sendGroupMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(runtime.sendGroupMessage).toHaveBeenCalledOnce());
    expect(runtime.sendGroupMessage.mock.calls[0][0]).toEqual({
      room_id: 'research-room',
      event_id: expect.any(String),
      payload: {
        text: expect.stringMatching(/^@beta @alpha\n\n<oria-bot-delegation-context>/),
        thread_id: expect.any(String),
      },
    });
    expect(runtime.sendGroupMessage.mock.calls[0][0].payload.thread_id).not.toBe('');
    expect(direct.submitPrompt).not.toHaveBeenCalled();
    await waitFor(() => expect(input.value).toBe(''));
  });

  it('preserves failed drafts, respects IME composition, and prevents duplicate pending sends', async () => {
    runtime.sendGroupMessage.mockRejectedValueOnce(new Error('Group send failed'));
    await mount();
    await chooseGroup();
    const input = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Keep my draft' } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(runtime.sendGroupMessage).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Group send failed')).toBeTruthy();
    expect(input.value).toBe('Keep my draft');
    let finish!: (result: Awaited<ReturnType<typeof runtime.sendGroupMessage>>) => void;
    runtime.sendGroupMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const button = screen.getByRole('button', { name: 'Send' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(runtime.sendGroupMessage).toHaveBeenCalledTimes(2));
    await act(async () =>
      finish({
        event: groupEvent('message.user', 1, {
          text: 'Keep my draft',
          thread_id: 'accepted-thread',
        }),
        accepted: true,
        driver_started: true,
      })
    );
    await waitFor(() => expect(input.value).toBe(''));
  });

  it.each(['once', 'deny'] as const)(
    'forwards approval choice %s with its exact request and attempt fence',
    async (choice) => {
      driver.pending_actions = [
        {
          kind: 'approval',
          member_id: 'member-beta',
          task_id: 'task-approval',
          execution_generation: 7,
          request_id: 'approval-request-9',
          approval: {
            request_id: 'approval-request-9',
            prompt: 'Execute shell command?',
            tool: 'terminal',
            choices: ['once', 'deny'],
          },
        },
      ];
      await mount();
      await chooseGroup();
      fireEvent.click(
        await screen.findByRole('button', { name: choice === 'once' ? 'Allow once' : 'Deny' })
      );
      await waitFor(() =>
        expect(runtime.approveGroupTask).toHaveBeenCalledWith({
          room_id: 'research-room',
          member_id: 'member-beta',
          task_id: 'task-approval',
          execution_generation: 7,
          request_id: 'approval-request-9',
          choice,
        })
      );
    }
  );

  it.each(['Retry', 'Discard'] as const)(
    'forwards the offered %s action for its exact attempt and refuses incomplete actions',
    async (action) => {
      driver.pending_actions = [
        {
          kind: action === 'Retry' ? 'retry' : 'discard',
          member_id: 'member-beta',
          task_id: 'task-uncertain',
          execution_generation: 12,
        },
        { kind: 'retry', member_id: 'member-alpha', task_id: 'missing-generation' },
        {
          kind: 'approval',
          member_id: 'member-alpha',
          task_id: 'missing-request',
          execution_generation: 1,
        },
      ];
      await mount();
      await chooseGroup();
      expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
      const buttons = await screen.findAllByRole('button', { name: action });
      expect(buttons.filter((button) => !(button as HTMLButtonElement).disabled)).toHaveLength(1);
      fireEvent.click(buttons.find((button) => !(button as HTMLButtonElement).disabled)!);
      await waitFor(() =>
        expect(
          action === 'Retry' ? runtime.retryGroupTask : runtime.discardGroupTask
        ).toHaveBeenCalledWith({
          room_id: 'research-room',
          member_id: 'member-beta',
          task_id: 'task-uncertain',
          execution_generation: 12,
        })
      );
    }
  );

  it('stops the selected room through the room RPC while work is active', async () => {
    driver.working = true;
    await mount();
    await chooseGroup();
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() =>
      expect(runtime.stopGroup).toHaveBeenCalledWith(
        expect.objectContaining({ room_id: 'research-room' })
      )
    );
    const input = runtime.stopGroup.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    expect(Object.keys(input).every((key) => key === 'room_id' || key === 'cancel_id')).toBe(true);
    expect(direct.interrupt).not.toHaveBeenCalled();
  });

  it('updates drawer routing, lead, shared purpose and notes; renames and confirms disband', async () => {
    await mount();
    await chooseGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    const name = await screen.findByRole('textbox', { name: 'Group name' });
    fireEvent.change(name, { target: { value: 'Renamed room' } });
    fireEvent.blur(name);
    await waitFor(() =>
      expect(runtime.renameGroup).toHaveBeenCalledWith({
        room_id: 'research-room',
        event_id: expect.any(String),
        name: 'Renamed room',
      })
    );
    await screen.findByRole('button', { name: 'Select Group Renamed room' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Routing' }), {
      target: { value: 'everyone' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Shared purpose' }), {
      target: { value: 'Compare evidence' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save context' }));
    await waitFor(() =>
      expect(runtime.updateGroupContext).toHaveBeenCalledWith({
        room_id: 'research-room',
        event_id: expect.any(String),
        purpose: 'Compare evidence',
        notes: 'Cite sources',
        routing: 'everyone',
        lead_member_id: '',
      })
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Routing' }), {
      target: { value: 'lead' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Lead member' }), {
      target: { value: 'member-beta' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save context' }));
    await waitFor(() =>
      expect(runtime.updateGroupContext).toHaveBeenLastCalledWith(
        expect.objectContaining({ routing: 'lead', lead_member_id: 'member-beta' })
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Disband Group' }));
    expect(runtime.disbandGroup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(runtime.disbandGroup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Disband Group' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disband' }));
    await waitFor(() =>
      expect(runtime.disbandGroup).toHaveBeenCalledWith(
        expect.objectContaining({ room_id: 'research-room' })
      )
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Select Group Renamed room' })).toBeNull()
    );
  });

  it('keeps dirty drawer edits when an action refreshes room context', async () => {
    driver.pending_actions = [
      { kind: 'retry', member_id: 'member-beta', task_id: 'task-refresh', execution_generation: 2 },
    ];
    await mount();
    await chooseGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Group activity' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    const notes = (await screen.findByRole('textbox', {
      name: 'Shared purpose',
    })) as HTMLTextAreaElement;
    fireEvent.change(notes, { target: { value: 'Unsaved local edit' } });
    context = { ...context, purpose: 'Changed on server' };
    const calls = runtime.getGroupState.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(runtime.getGroupState.mock.calls.length).toBeGreaterThan(calls));
    expect(notes.value).toBe('Unsaved local edit');
  });

  it('preserves hosted group icons and hover detail in the 86px mini rail and expands from its pane', async () => {
    render(<style>{shellStyles}</style>);
    await mount();
    await chooseGroup();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    const rail = document.querySelector<HTMLElement>('.bot-rail')!;
    expect(rail.dataset.collapsed).toBe('true');
    expect(getComputedStyle(rail).width).toBe('86px');
    const group = screen.getByRole('button', { name: 'Select Group Research' });
    expect(group.querySelector('svg, .bot-orb')).toBeTruthy();
    fireEvent.mouseEnter(group);
    expect((await screen.findByRole('tooltip')).textContent).toContain('Research');
    const toggle = document.querySelector<HTMLButtonElement>('main [data-bot-sidebar-toggle]')!;
    expect(toggle).toBeTruthy();
    fireEvent.click(toggle);
    expect(rail.dataset.collapsed).toBe('false');
  });

  it('localizes the group creation and conversation entry points in Chinese', async () => {
    render(<BotShell language="zh" onSwitchToWorkbench={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /选择群[组聊] Research/ }));
    const activity = await screen.findByRole('button', { name: /^群组动态$/ });
    if (activity.getAttribute('aria-expanded') !== 'true') fireEvent.click(activity);
    const drawer = screen.getByRole('complementary', { name: '动态' });
    expect(
      within(drawer)
        .getAllByRole('tab')
        .map((tab) => tab.textContent)
    ).toEqual(['动态', '设置']);
    expect(screen.getByRole('textbox', { name: '消息' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '新建 Bot / 群聊', exact: true }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^新建群[组聊]$/ }));
    expect(screen.getByRole('textbox', { name: /^群[组聊]名称$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^创建群[组聊]$/ })).toBeTruthy();
  });
});
