import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  companionAssistantText,
  companionTargetId,
  isCompanionTurnRunning,
  type CompanionConversationMessage,
  type CompanionTargetRef,
  type CompanionTargetSummary,
} from '../../../../electron/shared/companion';
import {
  extractUserMessageDisplay,
  userMessageDisplayText,
} from '../../../shared/utils/userMessageDisplayText';
import { respondToBotApproval } from '../components/BotInteractiveCards';
import { getBotAppearance } from '../model/botAppearance';
import { readBotBackendConfig } from '../model/botBackendConfig';
import { botProfileKey, isBotGroup, selectBotThread } from '../model/botProjection';
import { botMessageIdentity, type readBotChatEdits } from '../model/botChatEdits';
import { groupMemberDisplayText, isGroupSupervisorDispatch } from '../model/groupConvergence';
import { groupStrings } from '../model/groupStrings';
import type { BotGroupPendingAction } from '../model/groupTypes';
import type { BotInteractiveRuntimeState } from '../model/botInteractiveCards';
import type { BotAttachment } from '../model/botAttachments';
import {
  desktopCompanionAppearance,
  publishChiefCompanionState,
  registerChiefCompanion,
  type ChiefCompanionState,
} from '../model/chiefCompanionBridge';
import type {
  BotOriaCoreApi,
  BotLanguage,
  BotProfile,
  BotSession,
  BotThread,
} from '../model/types';
import { CHIEF_KEY, cliThreadKey, oriaCoreRunFor } from './botShellRuntimeHelpers';
import type { BotPromptTarget, BotShellController } from './botShellTypes';
import type { useBotGroups } from './useBotGroups';

export interface BotShellCompanionOptions {
  api: BotOriaCoreApi | undefined;
  sessionsRef: RefObject<BotSession[]>;
  threadsRef: RefObject<Record<string, BotThread>>;
  activeRef: RefObject<Record<string, string>>;
  language: BotLanguage;
  profiles: BotProfile[];
  sessions: BotSession[];
  threads: Record<string, BotThread>;
  activeByProfile: Record<string, string>;
  chatEdits: ReturnType<typeof readBotChatEdits>;
  pendingProfiles: string[];
  interactiveBySession: Record<string, BotInteractiveRuntimeState>;
  chiefSessionIdRef: RefObject<string | undefined>;
  companionSessionIdRef: RefObject<string | undefined>;
  streamAvailable: RefObject<boolean>;
  submitting: RefObject<Set<string>>;
  loadHistory: (id: string, activate?: boolean) => Promise<void>;
  durableThreadKey: (id: string) => string;
  livePromptSession: (key: string) => string | undefined;
  selectBot: BotShellController['selectBot'];
  sendToBot: (
    target: BotPromptTarget,
    text: string,
    attachments: readonly BotAttachment[],
    shouldContinue?: () => boolean,
    attachmentIds?: readonly string[]
  ) => Promise<boolean>;
  stopBotTurn: (key: string, id?: string) => Promise<boolean>;
}

const chiefTarget = { kind: 'chief' } as const;
type ConversationState = Pick<ChiefCompanionState, 'sessionId' | 'conversation' | 'turnState'>;
type CompanionApprovalChoice = 'once' | 'deny';
type CompanionPendingApproval = {
  id: string;
  origin: string;
  choices: readonly CompanionApprovalChoice[];
  title: string;
  summary?: string;
  respond(choice: CompanionApprovalChoice): Promise<boolean>;
} & ({ kind: 'bot'; botId: string } | { kind: 'group'; groupId: string });

declare module '../model/chiefCompanionBridge' {
  interface ChiefCompanionState {
    pendingApprovals?: readonly CompanionPendingApproval[];
  }
}

function groupCompanionApprovals(
  actions: readonly BotGroupPendingAction[] | undefined,
  groupId: string,
  title: string,
  respond: (
    task: Parameters<ReturnType<typeof useBotGroups>['approveTask']>[0],
    choice: CompanionApprovalChoice
  ) => Promise<boolean>
): CompanionPendingApproval[] {
  return (actions ?? []).flatMap((action) => {
    const { task_id, member_id, request_id, execution_generation, approval } = action;
    if (
      action.kind !== 'approval' ||
      (action.room_id !== undefined && action.room_id !== groupId) ||
      typeof task_id !== 'string' ||
      !task_id.trim() ||
      typeof member_id !== 'string' ||
      !member_id.trim() ||
      typeof request_id !== 'string' ||
      !request_id.trim() ||
      typeof execution_generation !== 'number' ||
      !Number.isSafeInteger(execution_generation) ||
      execution_generation < 1
    )
      return [];
    const details =
      approval && typeof approval === 'object' && !Array.isArray(approval) ? approval : undefined;
    const summary = [details?.command, details?.prompt, details?.description, action.reason].find(
      (value): value is string => typeof value === 'string' && !!value.trim()
    );
    const choices = details?.choices;
    return [
      {
        id: request_id,
        origin: JSON.stringify([groupId, task_id, member_id, execution_generation]),
        choices: (['once', 'deny'] as const).filter(
          (choice) => Array.isArray(choices) && choices.includes(choice)
        ),
        title: typeof details?.tool === 'string' && details.tool.trim() ? details.tool : title,
        summary,
        kind: 'group',
        groupId,
        respond: (choice) =>
          !Array.isArray(choices) || !choices.includes(choice)
            ? Promise.resolve(false)
            : respond(
                { room_id: groupId, task_id, member_id, request_id, execution_generation },
                choice
              ),
      },
    ];
  });
}

function projectBotConversation(
  sessionId: string | undefined,
  thread: BotThread | undefined,
  hidden: string[] | undefined,
  pending: boolean,
  approval: number | undefined,
  language: BotLanguage
): ConversationState {
  const conversation = (thread?.messages ?? [])
    .flatMap((message) => {
      if (
        message.role === 'system' ||
        message.kind === 'digest' ||
        message.kind === 'context-archive' ||
        hidden?.includes(botMessageIdentity(message))
      )
        return [];
      const userDisplay =
        message.role === 'user' ? extractUserMessageDisplay(message.text, '', language) : undefined;
      const attachments = userDisplay?.attachments.slice(0, 10).map((name) => name.slice(0, 240));
      const text = userDisplay
        ? userDisplay.text
          ? userMessageDisplayText(message.text, '', language)
          : ''
        : companionAssistantText(message.text, language);
      if (!text.trim() && !attachments?.length) return [];
      const timestamp = Date.parse(message.timestamp ?? '');
      return [
        {
          id: message.id,
          role: message.role,
          text: text.slice(0, 32768),
          ...(attachments?.length ? { attachments } : {}),
          ...(Number.isFinite(timestamp) ? { timestamp } : {}),
        },
      ];
    })
    .slice(-8);
  const activeTool = thread?.draftToolSteps?.findLast((step) => step.status === 'running')?.name;
  const draft = companionAssistantText(thread?.draft ?? '', language).slice(0, 32768);
  let turnState: ChiefCompanionState['turnState'] = { status: 'idle' };
  if (thread?.running || pending) {
    if (activeTool || thread?.activeToolIds?.length || approval)
      turnState = { status: 'tool', activeTool: activeTool?.slice(0, 256), streamingText: draft };
    else if (draft) turnState = { status: 'streaming', streamingText: draft };
    else turnState = { status: 'thinking' };
  } else if (thread?.error) {
    turnState = { status: 'error', error: thread.error.slice(0, 4096) };
  }
  return { sessionId: sessionId, conversation, turnState };
}

function useBotCompanionConversation(
  sessionId: string | undefined,
  input: BotShellCompanionOptions,
  key: string | undefined
) {
  const { chatEdits, durableThreadKey, interactiveBySession, language, pendingProfiles, threads } =
    input;
  const thread = sessionId ? threads[sessionId] : undefined;
  const hidden = sessionId ? chatEdits.hidden[durableThreadKey(sessionId)] : undefined;
  const pending = !!key && pendingProfiles.includes(key);
  const approval = sessionId ? interactiveBySession[sessionId]?.pendingApprovals.length : undefined;
  return useMemo(
    () => projectBotConversation(sessionId, thread, hidden, pending, approval, language),
    [sessionId, thread, hidden, pending, approval, language]
  );
}

export function useBotShellCompanion(
  {
    companion: input,
    allCards,
    selectedBot,
    activeSessionId,
  }: {
    companion: BotShellCompanionOptions;
  } & Pick<BotShellController, 'allCards' | 'selectedBot' | 'activeSessionId'>,
  groups: ReturnType<typeof useBotGroups>,
  isBotsMode: boolean
) {
  const {
    api,
    sessionsRef,
    threadsRef,
    activeRef,
    language,
    profiles,
    sessions,
    threads,
    activeByProfile,
    chatEdits,
    pendingProfiles,
    chiefSessionIdRef,
    companionSessionIdRef,
    streamAvailable,
    submitting,
    loadHistory,
    livePromptSession,
    selectBot,
    sendToBot,
    stopBotTurn,
  } = input;
  const { activeGroupId, approveTask, selectGroup, watchRoom } = groups;
  const companionMain =
    typeof window !== 'undefined' && window.electronAPI?.companion?.surface === 'main';
  const studioProfile = isBotsMode && selectedBot?.kind === 'direct' ? selectedBot.profile : null;
  const studioRoom = isBotsMode ? activeGroupId : null;
  const studioTarget: CompanionTargetRef = studioRoom
    ? { kind: 'group', roomId: studioRoom }
    : studioProfile
      ? { kind: 'bot', profileId: studioProfile }
      : chiefTarget;
  const studioTargetKey = `${isBotsMode}:${companionTargetId(studioTarget)}`;
  const [selection, setSelection] = useState<{
    studioTargetKey: string;
    override?: CompanionTargetRef;
  }>({ studioTargetKey });
  if (selection.studioTargetKey !== studioTargetKey) setSelection({ studioTargetKey });
  const selectedTarget =
    selection.studioTargetKey === studioTargetKey
      ? (selection.override ?? studioTarget)
      : studioTarget;
  useEffect(() => {
    if (!companionMain) return;
    // Start the next Companion visit from the main window's current conversation.
    const syncStudioTarget = () => setSelection({ studioTargetKey });
    window.addEventListener('focus', syncStudioTarget);
    return () => window.removeEventListener('focus', syncStudioTarget);
  }, [companionMain, studioTargetKey]);

  const directBots = allCards.filter((card) => card.kind === 'direct');
  const chiefCard = directBots.find((card) => card.profile === null);
  const activeBot =
    selectedTarget.kind === 'bot'
      ? directBots.find((card) => card.profile === selectedTarget.profileId)
      : undefined;
  const activeRoom =
    selectedTarget.kind === 'group'
      ? groups.groups.find((room) => room.room_id === selectedTarget.roomId)
      : undefined;
  const activeTarget = activeBot || activeRoom ? selectedTarget : chiefTarget;
  if (selection.override === selectedTarget && selectedTarget !== activeTarget)
    setSelection({ studioTargetKey });
  const roomId = activeRoom?.room_id;

  const engineSession = (
    profile: string | null,
    active: Record<string, string>,
    availableSessions: BotSession[]
  ) => {
    const key = botProfileKey(profile);
    const id = active[key];
    return (
      (id && !id.startsWith('cli-bot:') ? id : undefined) ??
      selectBotThread(
        availableSessions,
        profile,
        false,
        profile !== null && !!chatEdits.archives[key]?.length
      )?.sessionId
    );
  };
  const runningEngineSession = (key: string) =>
    [oriaCoreRunFor(api, key), activeByProfile[key]].find(
      (id) => id && !id.startsWith('cli-bot:') && threads[id]?.running
    );
  const chiefSessionId =
    runningEngineSession(CHIEF_KEY) ?? engineSession(null, activeByProfile, sessions);
  chiefSessionIdRef.current = chiefSessionId;
  const cliBotSessionId = activeBot ? cliThreadKey(activeBot.id) : undefined;
  const studioSessionId = isBotsMode && activeBot?.id === selectedBot?.id ? activeSessionId : null;
  const botSessionId =
    studioSessionId ??
    (activeBot && cliBotSessionId
      ? threads[cliBotSessionId]?.running
        ? cliBotSessionId
        : (runningEngineSession(activeBot.id) ??
          (readBotBackendConfig(activeBot.profile).engine === 'oriaCore'
            ? engineSession(activeBot.profile, activeByProfile, sessions)
            : cliBotSessionId))
      : undefined);
  companionSessionIdRef.current = botSessionId;
  const chief = useBotCompanionConversation(chiefSessionId, input, CHIEF_KEY);
  const bot = useBotCompanionConversation(botSessionId, input, activeBot?.id);
  const botId = activeBot?.id;
  const botApprovals = botSessionId
    ? input.interactiveBySession[botSessionId]?.pendingApprovals
    : undefined;

  const roomSummary = roomId ? groups.roomStates?.[roomId] : undefined;
  const groupEvents = roomSummary?.events;
  const groupConversation = useMemo<ConversationState['conversation']>(() => {
    return (groupEvents ?? [])
      .flatMap<CompanionConversationMessage>((event) => {
        const user = event.kind === 'message.user';
        if ((!user && event.kind !== 'message.member') || isGroupSupervisorDispatch(event))
          return [];
        const raw = event.payload.text;
        if (typeof raw !== 'string' || !raw.trim()) return [];
        const text = user
          ? userMessageDisplayText(raw, '', language)
          : companionAssistantText(groupMemberDisplayText(raw), language);
        if (!text.trim()) return [];
        const member = activeRoom?.members.find(
          (entry) => entry.member_id === (event.payload.member_id || event.actor.id)
        );
        const senderName = user
          ? undefined
          : member?.display_name || event.actor.display_name || member?.handle || event.actor.id;
        return [
          {
            id: event.event_id,
            role: user ? 'user' : 'assistant',
            text: text.slice(0, 32768),
            senderName: senderName?.slice(0, 128),
            timestamp: event.created_at < 1e12 ? event.created_at * 1000 : event.created_at,
          },
        ];
      })
      .slice(-8);
  }, [activeRoom, groupEvents, language]);
  const driver = roomSummary?.state?.driver_status;
  const groupActions = driver?.pending_actions;
  const groupTool = driver?.member_activity?.find(
    (member) => member.status === 'running' && member.tool
  )?.tool;
  const groupApproval = !!groupActions?.some((action) => action.kind === 'approval');
  const groupRunning = !!roomSummary?.running;
  const groupError = roomSummary?.error || driver?.last_error;
  const groupTurn = useMemo<ConversationState['turnState']>(() => {
    if (groupRunning)
      return groupTool || groupApproval
        ? { status: 'tool', activeTool: groupTool?.slice(0, 256) }
        : { status: 'thinking' };
    return groupError ? { status: 'error', error: groupError.slice(0, 4096) } : { status: 'idle' };
  }, [groupApproval, groupError, groupRunning, groupTool]);
  const pendingApprovals = useMemo<CompanionPendingApproval[]>(() => {
    const title = groupStrings(language).pendingApproval;
    if (roomId)
      return groupCompanionApprovals(groupActions, roomId, title, (task, choice) => {
        // The group controller only accepts approval decisions for its selected room.
        if (activeGroupId !== roomId) selectGroup(roomId);
        return approveTask(task, choice);
      });
    if (!botId) return [];
    return (botApprovals ?? [])
      .filter((approval) => approval.sessionId === botSessionId)
      .map((approval) => ({
        id: approval.id,
        origin: JSON.stringify([botId, approval.sessionId]),
        choices: (['once', 'deny'] as const).filter((choice) => approval.choices?.includes(choice)),
        title: approval.toolName || title,
        summary: approval.summary,
        kind: 'bot',
        botId,
        async respond(choice) {
          if (!approval.choices?.includes(choice)) return false;
          return (await respondToBotApproval(approval, choice, language)) === null;
        },
      }));
  }, [
    activeGroupId,
    approveTask,
    botApprovals,
    botId,
    botSessionId,
    groupActions,
    language,
    roomId,
    selectGroup,
  ]);

  useEffect(() => {
    if (companionMain && chiefSessionId && !threadsRef.current[chiefSessionId]?.loaded)
      void loadHistory(chiefSessionId, true);
  }, [companionMain, chiefSessionId, loadHistory, threadsRef]);
  useEffect(() => {
    if (companionMain && botSessionId && !botSessionId.startsWith('cli-bot:'))
      void loadHistory(botSessionId, true);
  }, [companionMain, botSessionId, loadHistory]);
  useEffect(() => {
    if (companionMain) watchRoom(roomId ?? null);
  }, [companionMain, roomId, watchRoom]);

  const chiefRelayReady =
    !!api &&
    streamAvailable.current &&
    profiles.some((profile) => profile.profile === null && !isBotGroup(profile));
  const handlers = {
    ready: chiefRelayReady,
    selectTarget(target) {
      setSelection({ studioTargetKey, override: target });
    },
    async submitChiefPrompt(prompt, signal) {
      const target = prompt.target ?? activeTarget;
      if (signal?.aborted) return false;
      if (target.kind === 'group') {
        const room = groups.groups.find((entry) => entry.room_id === target.roomId);
        if (!room || prompt.attachmentIds?.length || groups.roomStates?.[room.room_id]?.running)
          return false;
        return groups.sendMessage(prompt.text, undefined, room.room_id);
      }
      const profile = target.kind === 'bot' ? target.profileId : null;
      const key = botProfileKey(profile);
      if (
        (profile !== null && !directBots.some((card) => card.profile === profile)) ||
        livePromptSession(key) ||
        submitting.current.has(key)
      )
        return false;
      const backend =
        profile === null ? { engine: 'oriaCore' as const } : readBotBackendConfig(profile);
      if (backend.engine !== 'oriaCore' && prompt.attachmentIds?.length) return false;
      return sendToBot(
        {
          key,
          profile,
          direct: true,
          backend,
          sessionId:
            target.kind === 'bot' &&
            profile === activeBot?.profile &&
            botSessionId &&
            !botSessionId.startsWith('cli-bot:')
              ? botSessionId
              : engineSession(profile, activeRef.current, sessionsRef.current),
        },
        prompt.text,
        [],
        () => !signal?.aborted,
        prompt.attachmentIds
      );
    },
    async cancelChiefPrompt(sessionId, target = activeTarget) {
      if (target.kind === 'group')
        return groups.roomStates?.[target.roomId]?.running ? groups.stopRoom(target.roomId) : false;
      const profile = target.kind === 'bot' ? target.profileId : null;
      const key = botProfileKey(profile);
      const id =
        livePromptSession(key) ??
        (target.kind === 'chief'
          ? chiefSessionIdRef.current
          : profile === activeBot?.profile
            ? botSessionId
            : engineSession(profile, activeRef.current, sessionsRef.current));
      if (!id || (sessionId && sessionId !== id) || !threadsRef.current[id]?.running) return false;
      return stopBotTurn(key, id);
    },
    focusChiefBot() {
      const button = document.querySelector<HTMLButtonElement>('.bot-rail [data-bot-chief="true"]');
      if (button) {
        button.click();
        return;
      }
      if (chiefCard) {
        groups.selectGroup(null);
        selectBot(chiefCard);
      }
    },
  } satisfies Parameters<typeof registerChiefCompanion>[0];
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  useLayoutEffect(() => {
    if (!companionMain) return;
    return registerChiefCompanion({
      ready: chiefRelayReady,
      selectTarget: (target) => handlersRef.current.selectTarget(target),
      submitChiefPrompt: (prompt, signal) => handlersRef.current.submitChiefPrompt(prompt, signal),
      cancelChiefPrompt: (sessionId, target) =>
        handlersRef.current.cancelChiefPrompt(sessionId, target),
      focusChiefBot: () => handlersRef.current.focusChiefBot(),
    });
  }, [chiefRelayReady, companionMain]);

  const chiefAppearance = desktopCompanionAppearance(
    chiefCard?.appearance ?? getBotAppearance(null),
    chiefCard?.displayName
  );
  const targets: CompanionTargetSummary[] = [
    {
      id: 'chief',
      ref: chiefTarget,
      name: chiefAppearance.name,
      appearance: chiefAppearance,
      running: isCompanionTurnRunning(chief.turnState),
      unread: chiefCard?.unread,
    },
  ];
  for (const card of directBots) {
    if (card.profile === null) continue;
    const ref = { kind: 'bot', profileId: card.profile } as const;
    const appearance = desktopCompanionAppearance(
      card.appearance ?? getBotAppearance(card.profile),
      card.displayName
    );
    targets.push({
      id: companionTargetId(ref),
      ref,
      name: appearance.name,
      appearance,
      running: card.running || pendingProfiles.includes(card.id),
      unread: card.unread,
    });
  }
  for (const room of groups.groups) {
    const ref = { kind: 'group', roomId: room.room_id } as const;
    const profiles = room.members
      .slice(0, 3)
      .map(({ profile }) => (profile === 'default' ? null : profile));
    const memberTargetIds = profiles.map((profile) =>
      companionTargetId(profile ? { kind: 'bot', profileId: profile } : { kind: 'chief' })
    );
    const memberSilhouettes = profiles.map((profile) => getBotAppearance(profile ?? null).persona);
    targets.push({
      id: companionTargetId(ref),
      ref,
      name: room.name.slice(0, 128),
      memberCount: room.members.length,
      ...(memberSilhouettes.length ? { memberTargetIds, memberSilhouettes } : {}),
      running: groups.roomStates?.[room.room_id]?.running ?? false,
    });
  }
  const active = activeRoom
    ? {
        sessionId: roomId,
        conversation: groupConversation,
        turnState: groupTurn,
      }
    : activeBot
      ? bot
      : chief;
  const activeTurnState = useMemo(() => {
    const approval = pendingApprovals[0];
    // Keep the turn projection tied to the approval list even when its length is unchanged.
    return approval
      ? { ...active.turnState, detail: approval.title.slice(0, 4096) }
      : active.turnState;
  }, [active.turnState, pendingApprovals]);
  useLayoutEffect(() => {
    if (companionMain)
      publishChiefCompanionState({
        ...chief,
        targets,
        activeTargetId: companionTargetId(activeTarget),
        activeTargetSessionId: active.sessionId,
        activeTargetConversation: active.conversation,
        activeTargetTurnState: activeTurnState,
        pendingApprovals,
      });
  });
}
