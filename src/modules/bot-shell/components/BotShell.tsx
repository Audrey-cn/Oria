import { readBotConnectors, warmBotCapabilities } from '../model/botCapabilityLoader';
import { useSwitchFrame } from '../../chat-shell';
import type { BotHandoffReturnRef } from '../../../shared/lib/botHandoff';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import { BotHandoffNavigationContext } from './BotHandoffNavigationContext';
import { BotWorkspacePiP } from './BotWorkspacePiP';
import { WorkspaceTakeoverProvider } from '../../../widgets/detail-panel';
import {
  type BotRuntime,
  useBotRuntime,
  useOptionalBotRuntime,
} from '../context/BotRuntimeContext';
import { botTaskAttentionCount, useBotTasks } from '../hooks/useBotTasks';
import { useBotHandoffReturns } from '../hooks/useBotHandoffReturns';
import type { BotShellTarget } from '../hooks/useBotShellMode';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type SetStateAction,
} from 'react';
import { botOrbPalette, botOrbPalettes } from '../model/botAppearance';
import { botCombinedMotionState } from '../model/botMotion';
import { botStrings } from '../model/strings';
import {
  DEFAULT_BOT_DRAWER_TAB,
  readEntityDrawerTab,
  writeBotPanelState,
  writeEntityDrawerTab,
} from '../model/botPanelState';
import type { BotLanguage } from '../model/types';
import { BotConversationPane } from './BotConversationPane';
import { BotGroupConversationPane } from './BotGroupConversationPane';
import {
  BotForwardToast,
  BotMaterialHandoff,
  materialHandoffCandidates,
  type BotMaterialDeliveryOutcome,
  type BotMaterialSource,
  type BotMaterialTarget,
} from './BotMaterialHandoff';
import { readBotBackendConfig } from '../model/botBackendConfig';
import { BotGatewayStatusProvider, BotListSidebar } from './BotListSidebar';
import { BotInteractiveCardsProvider } from './BotInteractiveCards';
import { BotCompanionStageProvider } from './BotCompanionStageContext';
import { BotTaskInboxModal } from './BotTaskInboxDrawer';
import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import { useAppStore } from '../../../stores/useAppStore';
import {
  hasLedgerTaskForThread,
  useBotDesktopNotifications,
} from '../hooks/useBotDesktopNotifications';
import './bot-shell.css';
import './bot-groups.css';
import './bot-task-inbox.css';

export interface BotShellProps {
  language: BotLanguage;
  onSwitchToWorkbench: (sessionId?: string) => void;
  onOpenSettings?: () => void;
  onInspectInWorkbench?: (sessionId: string) => void;
  userAvatar?: string;
  userName?: string;
  isVisible?: boolean;
  chiefRevealRequest?: number;
  pendingBotTarget?: BotShellTarget | null;
  consumeBotTarget?: (target: BotShellTarget) => void;
}

/** Standalone entry point; the host owns mode switching and mounting. */
export function BotShell({ isVisible = true, ...props }: BotShellProps) {
  const runtime = useOptionalBotRuntime();
  return (
    <BotSurfaceVisibleContext.Provider value={isVisible}>
      <WorkspaceTakeoverProvider>
        {runtime ? (
          <BotShellInner {...props} runtime={runtime} />
        ) : (
          <BotShellStandalone {...props} isVisible={isVisible} />
        )}
      </WorkspaceTakeoverProvider>
    </BotSurfaceVisibleContext.Provider>
  );
}

function BotShellStandalone(props: BotShellProps) {
  const runtime = useBotRuntime(props.language, props.isVisible ?? true);
  return <BotShellInner {...props} runtime={runtime} />;
}

const isNarrowBotWindow = () => window.innerWidth <= 640;
function subscribeToWindowSize(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

function useBotSidebar(initialCollapsed: boolean, chiefRevealRequest?: number) {
  const narrow = useSyncExternalStore(subscribeToWindowSize, isNarrowBotWindow, () => false);
  const [wideCollapsed, setWideCollapsed] = useState(initialCollapsed);
  const [narrowCollapsed, setNarrowCollapsed] = useState(true);
  useLayoutEffect(() => {
    if (!narrow) setNarrowCollapsed(true);
  }, [narrow]);
  // Route the action at event time, even if a resize is waiting to render.
  const setCollapsed = useCallback((next: SetStateAction<boolean>) => {
    if (isNarrowBotWindow()) setNarrowCollapsed(next);
    else setWideCollapsed(next);
  }, []);
  useLayoutEffect(() => {
    if (chiefRevealRequest) setCollapsed(false);
  }, [chiefRevealRequest, setCollapsed]);
  return { collapsed: narrow ? narrowCollapsed : wideCollapsed, setCollapsed, wideCollapsed };
}

function BotShellInner({
  language,
  onSwitchToWorkbench,
  onOpenSettings,
  onInspectInWorkbench,
  userAvatar,
  userName,
  chiefRevealRequest,
  pendingBotTarget,
  consumeBotTarget,
  runtime: { shell: c, groups, initialPanels },
}: BotShellProps & { runtime: BotRuntime }) {
  const isVisible = useContext(BotSurfaceVisibleContext);
  const { selectGroup } = groups;
  const tasks = useBotTasks(language);
  useBotHandoffReturns({
    tasks: tasks.tasks,
    cards: c.allCards,
    language,
    send: c.sendHandoff,
  });
  const [materialSource, setMaterialSource] = useState<BotMaterialSource | null>(null);
  const [forwardToast, setForwardToast] = useState<{
    id: number;
    target: BotMaterialTarget;
  } | null>(null);
  const openForwardedTarget = useCallback(
    (target: BotMaterialTarget) => {
      setMaterialSource(null);
      setForwardToast(null);
      navigationVersion.current += 1;
      if (target.kind === 'group') {
        groups.selectGroup(target.id);
        return;
      }
      groups.selectGroup(null);
      const card = c.allCards.find((entry) => entry.kind === 'direct' && entry.id === target.id);
      if (card) c.selectBot(card);
    },
    [c, groups]
  );
  const navigationVersion = useRef(0);
  const activeGroupId = useRef(groups.activeGroupId);
  activeGroupId.current = groups.activeGroupId;
  const activeEntityKey = groups.activeGroupId
    ? `group:${groups.activeGroupId}`
    : `bot:${c.selectedBot?.id ?? 'default'}`;
  const isEntitySwitching = useSwitchFrame(activeEntityKey);
  const syncedEntityKeyRef = useRef(activeEntityKey);
  const drawerRef = useRef({ tab: c.drawerTab, set: c.setDrawerTab });
  drawerRef.current = { tab: c.drawerTab, set: c.setDrawerTab };
  const { collapsed, setCollapsed, wideCollapsed } = useBotSidebar(
    initialPanels.sidebarCollapsed,
    chiefRevealRequest
  );
  // Per-character right-drawer tab persistence within the current app session:
  // switching to another Bot/Group restores that character's own tab (defaulting to Activity
  // for any newly created or unvisited character, and always starting on Activity after restart).
  useLayoutEffect(() => {
    if (syncedEntityKeyRef.current !== activeEntityKey) {
      syncedEntityKeyRef.current = activeEntityKey;
      const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
      const fallbackTab = isJsdom ? drawerRef.current.tab : DEFAULT_BOT_DRAWER_TAB;
      const nextTab = readEntityDrawerTab(activeEntityKey, fallbackTab);
      if (nextTab !== drawerRef.current.tab) {
        drawerRef.current.set(nextTab);
        return;
      }
    }
    const normalizedTab = c.drawerTab === 'inbox' ? 'tasks' : c.drawerTab;
    writeEntityDrawerTab(activeEntityKey, normalizedTab);
    writeBotPanelState({
      sidebarCollapsed: wideCollapsed,
      drawerTab: normalizedTab,
    });
  }, [activeEntityKey, wideCollapsed, c.drawerTab]);
  const [globalInboxOpen, setGlobalInboxOpen] = useState(false);
  // An OS notification click lands here (main sends `open-task-inbox`).
  useEffect(
    () => window.electronAPI?.notifications?.onOpenTaskInbox?.(() => setGlobalInboxOpen(true)),
    []
  );
  // Tell main which thread is on screen; ledger notifications skip it while focused.
  useEffect(() => {
    try {
      window.electronAPI?.notifications?.setBotTaskViewing?.(
        isVisible
          ? { sessionId: c.activeSessionId ?? null, groupId: groups.activeGroupId ?? null }
          : { sessionId: null, groupId: null }
      );
    } catch {
      // Best-effort hint for main-process notifications.
    }
  }, [isVisible, c.activeSessionId, groups.activeGroupId]);
  const pendingLaunchTask = useAppStore((state) => state.pendingLaunchTask);
  const { loading, selectBot } = c;
  const selectedCardId = c.selectedBot?.id;
  const rosterKey = c.allCards
    .flatMap((entry) => (entry.kind === 'direct' ? [entry.profile ?? 'default'] : []))
    .join('\n');
  useEffect(() => {
    // Warm connector/model facts so a Chief send never waits on them.
    if (rosterKey) void warmBotCapabilities(rosterKey.split('\n'));
  }, [rosterKey]);
  const chief = c.allCards.find((entry) => entry.kind === 'direct' && entry.profile === null);
  const targetGroupId = pendingBotTarget?.groupId;
  const targetGroupExists = groups.groups.some((room) => room.room_id === targetGroupId);
  const targetBotId = pendingBotTarget?.botId;
  const targetProfile = targetBotId?.replace(/^bot:/, '');
  const targetBot =
    targetGroupId || !targetBotId
      ? undefined
      : (c.allCards.find((card) => card.kind === 'direct' && card.id === targetBotId) ??
        c.allCards.find(
          (card) =>
            card.kind === 'direct' &&
            (card.profile === targetProfile ||
              (targetProfile === 'default' && card.profile === null))
        ));
  useLayoutEffect(() => {
    if (!isVisible || !pendingBotTarget || !consumeBotTarget) return;
    if (targetGroupId ? !targetGroupExists : targetBotId && !targetBot) return;

    const tab = pendingBotTarget.drawerTab === 'tasks' ? 'tasks' : null;
    // Selection restores an entity's saved tab, so save the requested tab before navigating.
    const entityKey = targetGroupId
      ? `group:${targetGroupId}`
      : targetBot
        ? `bot:${targetBot.id}`
        : activeEntityKey;
    writeEntityDrawerTab(entityKey, tab);
    drawerRef.current.set(tab);
    navigationVersion.current += 1;
    if (targetGroupId) selectGroup(targetGroupId);
    else if (targetBot) {
      selectGroup(null);
      selectBot(targetBot);
    }
    setGlobalInboxOpen(false);
    consumeBotTarget(pendingBotTarget);
  }, [
    activeEntityKey,
    consumeBotTarget,
    isVisible,
    pendingBotTarget,
    selectBot,
    selectGroup,
    targetBot,
    targetBotId,
    targetGroupExists,
    targetGroupId,
  ]);
  useEffect(() => {
    if (!isVisible || loading || !chief || pendingLaunchTask?.space !== 'bots') return;
    if (groups.activeGroupId) selectGroup(null);
    if (selectedCardId !== chief.id) selectBot(chief);
  }, [
    chief,
    groups.activeGroupId,
    isVisible,
    loading,
    pendingLaunchTask,
    selectBot,
    selectGroup,
    selectedCardId,
  ]);
  const [listeningCardId, setListeningCardId] = useState<string | null>(null);
  const lastAssistantMessage = [...c.thread.messages]
    .reverse()
    .find((entry) => entry.role === 'assistant');
  useBotDesktopNotifications({
    language,
    botName: c.selectedBot?.displayName ?? 'Oria',
    sessionId: c.activeSessionId,
    running: c.running || c.thread.running,
    lastAssistantText: lastAssistantMessage?.text,
    pendingApprovalCount: c.pendingApprovals?.length ?? 0,
    ledgerOwnsThread: hasLedgerTaskForThread(tasks.tasks, c.activeSessionId, groups.activeGroupId),
  });
  const onListeningChange = useCallback(
    (listening: boolean) => setListeningCardId(listening ? (selectedCardId ?? null) : null),
    [selectedCardId]
  );
  useLayoutEffect(() => {
    if (!isVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest('.bot-desktop-modal')) ||
        event.isComposing ||
        event.repeat ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'b'
      )
        return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target?.isContentEditable ||
        target?.closest(
          'input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])'
        )
      )
        return;
      event.preventDefault();
      // The host stays mounted: consume this shortcut before its global handler.
      event.stopImmediatePropagation();
      setCollapsed((value) => !value);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isVisible, setCollapsed]);
  useLayoutEffect(() => {
    if (!isVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest('.bot-desktop-modal')) ||
        event.isComposing ||
        event.repeat ||
        !(event.metaKey || event.ctrlKey) ||
        !event.shiftKey ||
        event.altKey ||
        (event.key.toLowerCase() !== 't' && event.code !== 'KeyT')
      )
        return;
      event.preventDefault();
      // The host stays mounted: consume this shortcut before its global handler.
      event.stopImmediatePropagation();
      navigationVersion.current += 1;
      if (activeGroupId.current) selectGroup(null);
      const { tab, set } = drawerRef.current;
      set(tab === 'tasks' || tab === 'inbox' ? null : 'inbox');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [selectGroup, isVisible]);
  const t = botStrings(language);
  const isMac = typeof navigator !== 'undefined' && /Mac|iP(ad|hone|od)/.test(navigator.platform);
  const sidebarCards = c.allCards.map((card) => {
    if (card.kind !== 'direct') return card;
    const base = card.motionState ?? (card.running ? 'thinking' : 'idle');
    const motionState = botCombinedMotionState(base, tasks.tasks, [card.profile, card.id]);
    return motionState === card.motionState || (!card.motionState && motionState === base)
      ? card
      : { ...card, motionState };
  });
  const palette = botOrbPalette(
    c.selectedBot?.sessionId ? c.selectedBot.id : (c.selectedBot?.profile ?? null)
  );
  const backgroundOwner = groups.activeGroupId
    ? `room:${groups.activeGroupId}`
    : (c.selectedBot?.id ?? 'empty');
  // Panes intentionally remount per conversation; carry the prior palette across
  // that boundary so their canvas backgrounds can still cross-fade.
  const [nebulaTransition, setNebulaTransition] = useState({
    owner: backgroundOwner,
    current: palette.name,
    previous: palette.name,
  });
  // Showing a display:none surface restarts CSS animations. Resume from the settled palette.
  if (
    nebulaTransition.current !== palette.name ||
    nebulaTransition.owner !== backgroundOwner ||
    (!isVisible && nebulaTransition.previous !== palette.name)
  )
    setNebulaTransition({
      owner: backgroundOwner,
      current: palette.name,
      previous: isVisible ? nebulaTransition.current : palette.name,
    });
  const background = (
    <div
      aria-hidden="true"
      className="bot-nebula pointer-events-none"
      data-bot-nebula={palette.name}
    >
      {botOrbPalettes.map((value) => (
        <div
          key={value.name}
          className="bot-nebula-layer"
          style={
            {
              '--nebula-glow': value.glow,
              '--nebula-previous-opacity': nebulaTransition.previous === value.name ? 1 : 0,
              opacity: palette.name === value.name ? 1 : 0,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
  const jumpToTask = (task: BotTaskRecord): boolean => {
    if (task.groupId) {
      navigationVersion.current += 1;
      writeEntityDrawerTab(`group:${task.groupId}`, 'tasks');
      drawerRef.current.set('tasks');
      groups.selectGroup(task.groupId);
      return true;
    }
    const card =
      task.botId === 'default'
        ? chief
        : (c.allCards.find(
            (entry) =>
              entry.kind === 'direct' &&
              // Prefer the exact original session so re-locating
              // an artifact lands in the conversation that owns it.
              (task.sessionId
                ? entry.sessionId === task.sessionId
                : entry.id === task.botId || entry.profile === task.botId)
          ) ??
          c.allCards.find(
            (entry) =>
              entry.kind === 'direct' && (entry.id === task.botId || entry.profile === task.botId)
          ));
    if (!card) return false;
    navigationVersion.current += 1;
    groups.selectGroup(null);
    c.selectBot(card);
    return true;
  };
  const openHandoffReturn = (ref: BotHandoffReturnRef) => {
    const task = tasks.tasks.find((entry) => entry.id === ref.taskId);
    if (task) {
      if (jumpToTask(task)) c.setDrawerTab('tasks');
      return;
    }
    // The ledger no longer has the task: still land in the Bot that did the work.
    const card = c.allCards.find(
      (entry) => entry.kind === 'direct' && (entry.profile ?? entry.id) === ref.targetProfileId
    );
    if (!card) return;
    navigationVersion.current += 1;
    groups.selectGroup(null);
    c.selectBot(card);
  };
  return (
    <BotHandoffNavigationContext.Provider value={openHandoffReturn}>
      <BotGatewayStatusProvider>
        <BotInteractiveCardsProvider>
          <BotCompanionStageProvider>
            <section
              data-entity-switching={isEntitySwitching}
              aria-label={t.bots}
              lang={language}
              className="bot-shell flex h-full min-h-0 w-full overflow-hidden"
            >
              <BotListSidebar
                language={language}
                cards={sidebarCards}
                collapsed={collapsed}
                onCollapsedChange={setCollapsed}
                listeningCardId={listeningCardId}
                selectedProfile={groups.activeGroupId ? undefined : c.selectedProfile}
                selectedCardId={
                  groups.activeGroupId ? `room:${groups.activeGroupId}` : c.selectedBot?.id
                }
                memberCards={c.allCards}
                groupsController={groups}
                onSelectGroup={(id) => {
                  navigationVersion.current += 1;
                  groups.selectGroup(id);
                }}
                search={c.search}
                onSearch={c.setSearch}
                onSelect={(profile) => {
                  navigationVersion.current += 1;
                  groups.selectGroup(null);
                  c.selectProfile(profile);
                }}
                onSelectBot={(card) => {
                  navigationVersion.current += 1;
                  groups.selectGroup(null);
                  c.selectBot(card);
                }}
                onDeleteBot={(card) => c.deleteBot?.(card) ?? Promise.resolve(false)}
                onDisbandGroup={(id) => groups.disbandRoom(id)}
                onCreate={async (name) => {
                  const version = navigationVersion.current;
                  const groupId = activeGroupId.current;
                  const created = await c.createBot(name, { throwOnError: true });
                  if (
                    created &&
                    version === navigationVersion.current &&
                    groupId === activeGroupId.current
                  )
                    groups.selectGroup(null);
                  return created;
                }}
                canCreate={c.canCreateBot}
                creating={c.creating}
                inboxCount={botTaskAttentionCount(tasks.tasks)}
                inboxOpen={globalInboxOpen}
                onOpenInbox={() => setGlobalInboxOpen((value) => !value)}
                modelState={c.modelState}
                loading={c.loading}
                floatingWindowHeader={isMac}
                onSwitchToWorkbench={() => onSwitchToWorkbench()}
                onOpenSettings={onOpenSettings}
                userAvatar={userAvatar}
                userName={userName}
              />
              <div className="bot-canvas">
                {c.error && !groups.activeGroupId && (
                  <div className="bot-global-error">
                    <p role="alert">
                      {/offline|network|ECONN|timeout|timed out/i.test(c.error)
                        ? language === 'zh'
                          ? '暂时无法连接助手，请检查网络后重试。'
                          : 'Could not reach the assistant. Check your connection and try again.'
                        : language === 'zh'
                          ? '助手暂时无法更新，请重试。'
                          : 'The assistant could not update. Please try again.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        void c.refresh();
                      }}
                      className="bot-retry"
                    >
                      {t.retry}
                    </button>
                  </div>
                )}
                {groups.activeGroupId ? (
                  <BotGroupConversationPane
                    onShareMaterial={
                      c.allCards.some((card) => card.kind === 'direct') ||
                      groups.groups.some((room) => room.room_id !== groups.activeGroupId)
                        ? setMaterialSource
                        : undefined
                    }
                    language={language}
                    controller={groups}
                    drawerTab={c.drawerTab}
                    onDrawerTabChange={c.setDrawerTab}
                    tasksController={tasks}
                    cards={c.allCards}
                    background={background}
                    sidebarCollapsed={collapsed}
                    onExpandSidebar={() => setCollapsed(false)}
                  />
                ) : (
                  <BotConversationPane
                    onShareMaterial={
                      c.allCards.some(
                        (card) => card.kind === 'direct' && card.id !== c.selectedBot?.id
                      ) || groups.groups.length > 0
                        ? setMaterialSource
                        : undefined
                    }
                    conversationKey={JSON.stringify([backgroundOwner, c.activeSessionId])}
                    language={language}
                    controller={c}
                    background={background}
                    groupsController={groups}
                    onOpenGroup={(id) => {
                      navigationVersion.current += 1;
                      groups.selectGroup(id);
                    }}
                    sidebarCollapsed={collapsed}
                    onExpandSidebar={() => setCollapsed(false)}
                    onListeningChange={onListeningChange}
                    onInspectInWorkbench={onInspectInWorkbench}
                    onSwitchToWorkbench={onSwitchToWorkbench}
                    tasksController={tasks}
                  />
                )}
                {materialSource && (
                  <BotMaterialHandoff
                    key={`${materialSource.conversationId}:${materialSource.messageId}`}
                    source={materialSource}
                    language={language}
                    targets={materialHandoffCandidates(
                      c.allCards,
                      groups.groups,
                      materialSource.entityId,
                      !!c.sendHandoff,
                      groups.available
                    )}
                    onClose={() => setMaterialSource(null)}
                    onAccepted={(target) => {
                      setMaterialSource(null);
                      setForwardToast({ id: Date.now(), target });
                    }}
                    onOpenConversation={openForwardedTarget}
                    loadTargetConnectors={(target) =>
                      readBotConnectors(
                        target.profile ??
                          (target.id.startsWith('profile:') ? target.id.slice(8) : 'default')
                      )
                    }
                    onDeliver={async (target, text, id): Promise<BotMaterialDeliveryOutcome> => {
                      if (target.kind === 'group') {
                        if (!groups.available)
                          return { status: 'not-accepted', reason: 'unavailable' };
                        const accepted = await groups.sendMessage(text, undefined, target.id, id);
                        return accepted ? { status: 'accepted' } : { status: 'unconfirmed' };
                      }
                      // Re-read the backend at submit time: a candidate can change after it was offered.
                      const card = c.allCards.find(
                        (entry) => entry.kind === 'direct' && entry.id === target.id
                      );
                      if (!card) return { status: 'not-accepted', reason: 'unavailable' };
                      if (readBotBackendConfig(card.profile).engine !== 'oriaCore')
                        return { status: 'not-accepted', reason: 'unsupported' };
                      if (!c.sendHandoff) return { status: 'not-accepted', reason: 'unavailable' };
                      const accepted = await c.sendHandoff(target.id, text, id);
                      return accepted ? { status: 'accepted' } : { status: 'unconfirmed' };
                    }}
                  />
                )}
                {forwardToast && (
                  <BotForwardToast
                    key={forwardToast.id}
                    target={forwardToast.target}
                    language={language}
                    onOpenConversation={openForwardedTarget}
                    onDismiss={() => setForwardToast(null)}
                  />
                )}
                <BotTaskInboxModal
                  controller={tasks}
                  language={language}
                  cards={c.allCards}
                  open={globalInboxOpen}
                  onClose={() => setGlobalInboxOpen(false)}
                  onJumpToTask={(task) => {
                    if (jumpToTask(task)) setGlobalInboxOpen(false);
                  }}
                />
              </div>
              {!c.drawerTab && (
                <BotWorkspacePiP
                  key={backgroundOwner}
                  sessionId={groups.activeGroupId ?? c.activeSessionId ?? backgroundOwner}
                  language={language}
                  openDrawer={() => c.setDrawerTab('tasks')}
                  onInterrupt={async () => {
                    if (groups.activeGroupId) return groups.stopRoom();
                    const bot = c.selectedBot;
                    const activeTasks = tasks.tasks.filter(
                      (task) =>
                        bot &&
                        task.status === 'running' &&
                        (task.botId === bot.id || task.botId === bot.profile)
                    );
                    const stops = activeTasks.map((task) => tasks.cancelTask(task.id));
                    if (c.thread.running || !activeTasks.length) stops.push(c.stopTurn());
                    return (await Promise.all(stops)).every((accepted) => accepted !== false);
                  }}
                />
              )}
            </section>
          </BotCompanionStageProvider>
        </BotInteractiveCardsProvider>
      </BotGatewayStatusProvider>
    </BotHandoffNavigationContext.Provider>
  );
}
