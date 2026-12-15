import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { EventEmitter } from 'node:events';
import type { IpcRenderer, WebContents } from 'electron';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  companionMissionBridge,
  restoreMainWindowFromCompanion,
} from '../../electron/modules/companion-window/window';
import { createMainCompanionApi } from '../../electron/preload-api/main-companion';
import { createNotificationsApi } from '../../electron/preload-api/notifications';
import type {
  CompanionMissionOutcome,
  CompanionMissionSnapshot,
  CompanionTargetRef,
} from '../../electron/shared/companion';
import {
  useBotShellCompanion,
  type BotShellCompanionOptions,
} from '../../src/modules/bot-shell/hooks/useBotShellCompanion';
import type { useBotGroups } from '../../src/modules/bot-shell/hooks/useBotGroups';
import { useBotShellMode } from '../../src/modules/bot-shell/hooks/useBotShellMode';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import type { BotCardView, BotSession } from '../../src/modules/bot-shell/model/types';
import { useCompanionBridge } from '../../src/modules/oria-shell/hooks/useCompanionBridge';
import type { MissionControlState } from '../../src/modules/oria-shell/hooks/useMissionControlState';

const mainWindow = vi.hoisted(() => ({
  getMainWindow: vi.fn(),
  restorePrimaryWindow: vi.fn(),
}));

vi.mock('electron', () => ({}));
vi.mock('../../electron/app/main-window', () => mainWindow);
vi.mock('../../electron/app/url-validator', () => ({}));
vi.mock('../../electron/modules/memory/dream-scheduler', () => ({}));
vi.mock('../../electron/modules/sandbox/webview', () => ({}));
vi.mock('../../electron/modules/session-store/desktop-preferences', () => ({}));
vi.mock('../../electron/modules/session-store/service', () => ({
  sessionStore: { getSettings: () => ({ reduceMotion: true }) },
}));
vi.mock('../../electron/modules/companion-window/screen-lookup', () => ({}));

const botTarget = { kind: 'bot', profileId: 'research' } as const;
const groupTarget = { kind: 'group', roomId: 'research-room' } as const;
const chiefTarget = { kind: 'chief' } as const;
const researchSession = 'session-research';
const groupRoom = {
  room_id: groupTarget.roomId,
  members: [],
  name: 'Research group',
  authority_gateway_id: 'desktop',
  authority_epoch: 1,
  revision: 1,
  created_at: 1_795_800_000,
  updated_at: 1_795_800_000,
};

function card(profile: string | null): BotCardView {
  return {
    id: profile === null ? 'default' : `profile:${profile}`,
    profile,
    kind: 'direct',
    displayName: profile ?? 'Chief',
    subtitle: '',
    updatedAt: null,
    running: false,
    linkedSessionCount: 0,
    linkedRoutineCount: 0,
  };
}

function setupIpc() {
  const ipc = Object.assign(new EventEmitter(), {
    invoke: vi.fn(
      async (
        channel: string,
        snapshot?: CompanionMissionSnapshot,
        outcome?: CompanionMissionOutcome | 'claim'
      ) => {
        if (channel === 'companion:ack-mission-action' && outcome) {
          return companionMissionBridge.acknowledgeMissionAction(
            contents as unknown as WebContents,
            String(snapshot),
            outcome
          );
        }
        if (channel === 'companion:update-mission-state' && snapshot)
          companionMissionBridge.update(snapshot);
      }
    ),
    // Fire-and-forget preload sends (e.g. the Bot viewing hint) need no main-side handler here.
    send: vi.fn(),
  });
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    send: (channel: string, ...args: unknown[]) => ipc.emit(channel, {}, ...args),
  });
  const main = { isDestroyed: () => false, setOpacity: vi.fn(), webContents: contents };
  mainWindow.getMainWindow.mockReturnValue(main);
  mainWindow.restorePrimaryWindow.mockImplementation((navigation: unknown) => {
    contents.send('notifications:navigate', navigation);
    window.dispatchEvent(new Event('focus'));
    // Model the renderer publishing its focus reset before the restore message arrives.
    const snapshot = companionMissionBridge.getSnapshot();
    if (snapshot) companionMissionBridge.update({ ...snapshot, activeTargetId: 'chief' });
    return main;
  });
  const companion = createMainCompanionApi(ipc as unknown as IpcRenderer);
  const notifications = createNotificationsApi(ipc as unknown as IpcRenderer);
  const respondApproval = vi.fn(async ({ approvalId }: { approvalId: string }) => ({
    resolved: 1,
    approvalId,
  }));
  return { companion, notifications, respondApproval };
}

function select(target: CompanionTargetRef) {
  act(() => expect(companionMissionBridge.relaySelectTarget(target)).toBe(true));
}

function setup() {
  const { companion, notifications, respondApproval } = setupIpc();
  vi.stubGlobal('electronAPI', { companion, notifications, oriaCoreRuntime: { respondApproval } });
  const chief = card(null);
  const research = card(botTarget.profileId);
  const sessions: BotSession[] = [
    {
      sessionId: researchSession,
      storedSessionId: researchSession,
      profile: research.profile,
      title: research.displayName,
      workspaceKind: 'projectless',
    } as BotSession,
  ];
  const input: BotShellCompanionOptions = {
    api: {} as BotShellCompanionOptions['api'],
    sessionsRef: { current: sessions },
    threadsRef: { current: {} },
    activeRef: { current: {} },
    language: 'en',
    profiles: [{ profile: null, name: 'Chief' }],
    sessions,
    threads: {},
    activeByProfile: {},
    chatEdits: { hidden: {}, archives: {} } as BotShellCompanionOptions['chatEdits'],
    pendingProfiles: [],
    interactiveBySession: {},
    chiefSessionIdRef: { current: undefined },
    companionSessionIdRef: { current: undefined },
    streamAvailable: { current: true },
    submitting: { current: new Set() },
    loadHistory: vi.fn(async () => {}),
    durableThreadKey: (id) => id,
    livePromptSession: () => undefined,
    selectBot: vi.fn(),
    sendToBot: vi.fn(async () => true),
    stopBotTurn: vi.fn(async () => true),
  };
  const approveTask = vi.fn(async () => true);
  const selectGroup = vi.fn();
  const groups = {
    activeGroupId: null,
    groups: [groupRoom],
    watchRoom: vi.fn(),
    selectGroup,
    approveTask,
    roomStates: {
      [groupTarget.roomId]: {
        state: {
          driver_status: {
            pending_actions: [
              {
                kind: 'approval',
                task_id: 'task-1',
                member_id: 'member-1',
                execution_generation: 3,
                request_id: 'group-request',
                approval: { tool: 'terminal', command: 'pwd', choices: ['once', 'deny'] },
              },
            ],
          },
        },
      },
    },
  } as unknown as ReturnType<typeof useBotGroups>;
  const workbenchApprove = vi.fn().mockResolvedValue('succeeded');
  const mission = {
    inProgress: [],
    delivered: [],
    needsReview: [
      { id: 'approval:workbench', kind: 'approval', title: 'Workbench', approve: workbenchApprove },
    ],
  } as MissionControlState;
  const hook = renderHook(() => {
    const mode = useBotShellMode('en');
    useBotShellCompanion(
      {
        companion: input,
        allCards: [chief, research],
        selectedBot: chief,
        activeSessionId: null,
      },
      groups,
      mode.isBotsMode
    );
    useCompanionBridge(mission, true, true, undefined, mode.openBotTarget);
    return mode;
  });

  return { ...hook, input, respondApproval, selectGroup, approveTask, workbenchApprove };
}

afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('Companion restore and pending approvals', () => {
  it.each([
    [botTarget, 'bot:research', 'Select Bot Research'],
    [groupTarget, 'group:research-room', 'Select Group Research group'],
  ])('restores the %j selected before Main Window focus', async (target, activeTargetId, label) => {
    const { companion, notifications } = setupIpc();
    vi.stubGlobal('electronAPI', {
      companion,
      notifications,
      oriaCore: {
        listProfiles: async () => [botTarget.profileId],
        getProfileCatalog: async () => ({
          activeProfile: null,
          profiles: [{ profile: botTarget.profileId, name: 'Research' }],
        }),
        listSessions: async () => [],
      },
      oriaCoreRuntime: {
        listGroups: async () => ({ rooms: [groupRoom], next_offset: null }),
        getGroupState: async () => ({ room: groupRoom, context: { routing: 'lead' } }),
        getGroupLog: async () => ({ events: [], cursor: 0, has_more: false }),
      },
    });
    const mission = { inProgress: [], needsReview: [], delivered: [] } as MissionControlState;
    function MainWindow() {
      const { botsSurface, openBotTarget } = useBotShellMode('en');
      useCompanionBridge(mission, true, true, undefined, openBotTarget);
      return botsSurface;
    }
    render(createElement(MainWindow));
    await waitFor(() =>
      expect(companionMissionBridge.getSnapshot()?.targets?.map(({ id }) => id)).toContain(
        activeTargetId
      )
    );
    select(target);
    expect(companionMissionBridge.getSnapshot()?.activeTargetId).toBe(activeTargetId);
    act(() => restoreMainWindowFromCompanion());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: label }).getAttribute('aria-current')).toBe('true')
    );
  });

  it('falls back to Chief when there is no Bot or Group to restore', () => {
    const { input, result } = setup();
    select(chiefTarget);
    act(() => restoreMainWindowFromCompanion());
    expect(result.current.isBotsMode).toBe(true);
    expect(result.current.pendingBotTarget).toBeNull();
    expect(input.selectBot).toHaveBeenCalledExactlyOnceWith(card(null));
  });

  it('publishes and routes active Bot and Group approvals alongside Workbench', async () => {
    const { input, rerender, respondApproval, selectGroup, approveTask, workbenchApprove } =
      setup();
    select(botTarget);
    input.interactiveBySession[researchSession] = {
      pendingApprovals: [
        {
          id: 'bot-request',
          sessionId: researchSession,
          toolName: 'terminal',
          summary: 'ls',
          choices: ['once'],
        },
      ],
      pendingPrompt: null,
      tasks: [],
    };
    rerender();
    const currentApproval = (approvalId: string) => {
      const snapshot = companionMissionBridge.getSnapshot();
      expect(snapshot?.pendingApprovalCount).toBe(2);
      expect(snapshot?.items).toContainEqual(
        expect.objectContaining({ approvalId: 'workbench', restoreMode: 'workbench' })
      );
      const item = snapshot?.items.find((entry) => entry.approvalId === approvalId);
      expect(item).toMatchObject({ status: 'pending-approval', restoreMode: 'bots' });
      return item!;
    };
    const botItem = currentApproval('bot-request');
    await act(async () => {
      expect(botItem.decisions).toEqual(['approve']);
      await expect(
        companionMissionBridge.relayApprovalAction({
          action: 'approve',
          itemId: botItem.id,
          approvalId: botItem.approvalId,
          sessionId: botItem.sessionId,
        })
      ).resolves.toBe('succeeded');
    });
    await waitFor(() =>
      expect(respondApproval).toHaveBeenCalledExactlyOnceWith({
        sessionId: researchSession,
        approvalId: 'bot-request',
        choice: 'once',
      })
    );
    input.interactiveBySession[researchSession] = {
      pendingApprovals: [],
      pendingPrompt: null,
      tasks: [],
    };
    rerender();
    expect(companionMissionBridge.getSnapshot()?.pendingApprovalCount).toBe(1);

    select(groupTarget);
    const groupItem = currentApproval('group-request');
    await act(async () => {
      await expect(
        companionMissionBridge.relayApprovalAction({
          action: 'reject',
          itemId: groupItem.id,
          approvalId: groupItem.approvalId,
          sessionId: groupItem.sessionId,
        })
      ).resolves.toBe('succeeded');
      await expect(
        companionMissionBridge.relayApprovalAction({
          action: 'approve',
          itemId: 'approval:workbench',
          approvalId: 'workbench',
        })
      ).resolves.toBe('succeeded');
    });
    expect(selectGroup).toHaveBeenCalledWith(groupTarget.roomId);
    expect(approveTask).toHaveBeenCalledExactlyOnceWith(
      {
        room_id: groupTarget.roomId,
        task_id: 'task-1',
        member_id: 'member-1',
        execution_generation: 3,
        request_id: 'group-request',
      },
      'deny'
    );
    expect(workbenchApprove).toHaveBeenCalledOnce();
  });
});
