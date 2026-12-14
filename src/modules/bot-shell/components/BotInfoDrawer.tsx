import type { BotMotionState, BotStreamMotionState } from '../model/botMotion';
import { RotateCcw } from 'lucide-react';
import {
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import type { BotShellController } from '../hooks/useBotShell';
import type { BotCardView, BotInfoTab, BotLanguage } from '../model/types';
import { BotProfileSettingsPanel } from './BotProfileSettingsPanel';
import { BotEnvironmentCardView, useBotComputer } from './BotEnvironmentCard';
import { getCachedCompanionConfig, readCompanionConfig } from '../hooks/useBotEnvironment';
import { BotOrb } from './BotOrb';
import { useBotCompanionStage } from './BotCompanionStageContext';
import { BotGlassModal } from './BotGlassModal';
import { BotTaskQueuePanel } from './BotTaskInboxDrawer';
import type { BotTasksController } from '../hooks/useBotTasks';
import { CardErrorBoundary } from '@/shared/ui/CardErrorBoundary';
import { BotRecentActivitySection } from './BotRecentActivitySection';
import { BotCollaborationTopologyCard } from './BotCollaborationTopologyCard';
import { BotOutputsSection } from './BotOutputsSection';
import { BotSurfaceVisibleContext } from './BotSurfaceVisibleContext';
import './bot-task-inbox.css';

function BotDrawerHero({
  bot,
  language,
  previewState,
  onRegisterOrb,
  hiddenWhileFlying,
  interactive,
}: {
  bot: BotCardView;
  language: BotLanguage;
  previewState?: BotMotionState | BotStreamMotionState;
  onRegisterOrb: (el: HTMLElement | null) => void;
  hiddenWhileFlying: boolean;
  interactive: boolean;
}) {
  const isChief =
    bot.kind === 'direct' && (bot.profile === null || bot.profile.toLowerCase() === 'default');
  return (
    <header
      className="bot-drawer-hero"
      data-companion-reach="hero"
      data-bot-id={bot.id}
      data-bot-chief={isChief || undefined}
    >
      <div
        ref={onRegisterOrb}
        className="bot-drawer-hero-orb-stage"
        style={{ opacity: hiddenWhileFlying ? 0 : 1 }}
      >
        <BotOrb
          slug={bot.sessionId ? bot.id : bot.profile}
          language={language}
          size="hero"
          interactive={interactive && !hiddenWhileFlying}
          showOriaPlanet={isChief}
          running={bot.running}
          motionState={previewState ?? bot.motionState}
        />
      </div>
      <h2 title={bot.displayName}>{bot.displayName}</h2>
    </header>
  );
}

export function BotInfoDrawer({
  language,
  controller: c,
  onClose,
  tasksController,
  navigationRef,
  hidden = false,
  clearContextDisabled = false,
  openDeviceSettingsToken = null,
  onDeviceSettingsConsumed,
  onDeviceModalSettled,
}: {
  language: BotLanguage;
  hidden?: boolean;
  clearContextDisabled?: boolean;
  tasksController?: BotTasksController;
  navigationRef?: MutableRefObject<((tab: BotInfoTab | null) => void) | null>;
  controller: BotShellController;
  onClose: () => void;
  onOpenSettings?: () => void;
  openDeviceSettingsToken?: number | null;
  onDeviceSettingsConsumed?: (token: number) => void;
  onDeviceModalSettled?: (result: { saved: boolean; hostLabel?: string }) => void;
}) {
  const settingsLabel = language === 'zh' ? '智能体设置' : 'Bot settings';
  const activityLabel = language === 'zh' ? '动态' : 'Activity';
  const parentVisible = useContext(BotSurfaceVisibleContext);
  const [lastDrawerTab, setLastDrawerTab] = useState(c.drawerTab);
  if (c.drawerTab && c.drawerTab !== lastDrawerTab) setLastDrawerTab(c.drawerTab);
  const drawerTab = c.drawerTab ?? lastDrawerTab;
  const drawerHidden = hidden || c.drawerTab === null;
  const identity = JSON.stringify([
    c.selectedBot?.id,
    c.selectedBot?.profile,
    c.selectedBot?.sessionId,
  ]);

  // Map legacy tab values to effective tabs
  const effectiveTab: 'tasks' | 'settings' | null =
    drawerTab === 'routines' || drawerTab === 'tasks' || drawerTab === 'inbox'
      ? 'tasks'
      : drawerTab === 'memory' || drawerTab === 'archives' || drawerTab === 'settings'
        ? 'settings'
        : null;
  const [preview, setPreview] = useState<{
    identity: string;
    state: BotMotionState | BotStreamMotionState;
  } | null>(null);
  const { flyingBotId, flyingDirection, startPreview, stopPreview, registerRightOrb } =
    useBotCompanionStage();
  const settingsOpen = effectiveTab === 'settings' && !drawerHidden && !!c.selectedBot;
  const requestedFlight = useRef<{ identity: string; opening: boolean } | null>(null);
  useEffect(() => {
    setPreview(null);
  }, [identity, effectiveTab, drawerHidden]);
  useLayoutEffect(() => {
    const request = requestedFlight.current;
    const animate = request?.identity === identity && request.opening === settingsOpen;
    requestedFlight.current = null;
    if (settingsOpen && c.selectedBot) startPreview(c.selectedBot, language, animate);
    else stopPreview(animate);
    // identity identifies the bot; object changes alone should not restart the flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsOpen, identity, startPreview, stopPreview, language]);
  useLayoutEffect(() => () => stopPreview(false), [stopPreview]);
  const showAppearanceHero = settingsOpen;
  const previewState =
    effectiveTab === 'settings' && !drawerHidden && preview?.identity === identity
      ? preview.state
      : undefined;
  const bot = c.selectedBot;
  const botRunning =
    !!bot &&
    (bot.running ||
      !!tasksController?.tasks.some(
        (task) => task.status === 'running' && (task.botId === bot.id || task.botId === bot.profile)
      ));
  // The tunnel owner can still publish PiP when the drawer itself is hidden.
  const computer = useBotComputer(
    { profile: bot?.profile ?? null, botName: bot?.displayName ?? '', language, botRunning },
    !!bot && (effectiveTab === 'tasks' || botRunning)
  );

  // Resolve the sidebar's visible bindings locally before the next selection. A
  // first-time switch can then retain the same canvas without assuming inheritance.
  const previewProfiles = JSON.stringify(
    !drawerHidden && effectiveTab === 'tasks'
      ? [
          ...new Set(
            (c.cards ?? []).filter((card) => card.kind === 'direct').map((card) => card.profile)
          ),
        ]
      : []
  );
  useEffect(() => {
    let active = true;
    async function warmBindings() {
      const api = window.electronAPI?.oriaCoreRuntime;
      if (!api) return;
      for (const profile of JSON.parse(previewProfiles) as Array<string | null>) {
        if (!active) return;
        if (!getCachedCompanionConfig(profile)) await readCompanionConfig(api, profile);
      }
    }
    void warmBindings();
    return () => {
      active = false;
    };
  }, [previewProfiles]);

  const dirty = useRef<{ identity: string; value: boolean; discard: () => void } | null>(null);
  const [pending, setPending] = useState<{
    identity: string;
    tab: BotInfoTab | null;
    focus?: HTMLButtonElement;
  } | null>(null);
  const [clearIdentity, setClearIdentity] = useState<string | null>(null);
  useEffect(() => setClearIdentity(null), [identity, effectiveTab, drawerHidden]);
  const [isDirty, setIsDirty] = useState(false);
  const onDirtyChange = useCallback(
    (value: boolean, discard: () => void) => {
      dirty.current = { identity, value, discard };
      setIsDirty(value);
    },
    [identity]
  );
  useEffect(() => {
    setPending(null);
  }, [identity, c.drawerTab]);

  const navigate = (tab: BotInfoTab | null, focus?: HTMLButtonElement) => {
    const opening = tab === 'settings' || tab === 'memory' || tab === 'archives';
    requestedFlight.current = opening !== settingsOpen ? { identity, opening } : null;
    if (tab === null) {
      onClose();
    } else {
      let mappedTab: 'tasks' | 'settings' = tab === 'settings' ? 'settings' : 'tasks';

      if (tab === 'routines') {
        mappedTab = 'tasks';
      } else if (tab === 'memory') {
        mappedTab = 'settings';
      } else if (tab === 'archives') {
        mappedTab = 'settings';
      } else if (tab === 'tasks') {
        mappedTab = 'tasks';
      } else if (tab === 'settings') {
        mappedTab = 'settings';
      }

      c.setDrawerTab(mappedTab);
    }
    focus?.focus();
  };

  const requestNavigation = (tab: BotInfoTab | null, focus?: HTMLButtonElement) => {
    const currentMapped = c.drawerTab === 'settings' ? 'settings' : 'tasks';
    const targetMapped =
      tab === null
        ? null
        : tab === 'settings' || tab === 'memory' || tab === 'archives'
          ? 'settings'
          : 'tasks';

    // If navigating within the same tab (not closing), just update the section
    if (targetMapped === currentMapped && tab !== null) {
      navigate(tab, focus);
      return;
    }

    // For tab switches or closing, check dirty state
    if (dirty.current?.identity === identity && dirty.current.value) {
      setPending({ identity, tab, focus });
    } else {
      navigate(tab, focus);
    }
  };

  useEffect(() => {
    if (!navigationRef) return;
    navigationRef.current = requestNavigation;
    return () => {
      navigationRef.current = null;
    };
  });

  if (!effectiveTab) return null;
  const drawer = (
    <aside
      aria-label={effectiveTab === 'tasks' ? activityLabel : settingsLabel}
      className="bot-drawer"
      hidden={drawerHidden}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          event.currentTarget.contains(event.target as Node) &&
          !pending &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          event.nativeEvent.keyCode !== 229
        ) {
          event.preventDefault();
          event.stopPropagation();
          requestNavigation(null);
        }
      }}
    >
      <div className="bot-drawer-heading bot-info-heading">
        {showAppearanceHero && c.selectedBot && (
          <BotDrawerHero
            bot={c.selectedBot}
            language={language}
            previewState={previewState}
            interactive={parentVisible && !drawerHidden}
            onRegisterOrb={registerRightOrb}
            hiddenWhileFlying={flyingBotId === c.selectedBot.id && flyingDirection === 'to-right'}
          />
        )}
        <div
          role="tablist"
          aria-label={language === 'zh' ? '智能体面板' : 'Bot panel'}
          className="bot-drawer-tabs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'tasks'}
            onClick={() => requestNavigation('tasks')}
          >
            {language === 'zh' ? '动态' : 'Activity'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'settings'}
            onClick={() => requestNavigation('settings')}
          >
            {language === 'zh' ? '设置' : 'Settings'}
          </button>
        </div>
      </div>
      {isDirty && effectiveTab === 'settings' && (
        <p role="status" className="bot-info-dirty-banner" data-bot-info-dirty>
          {language === 'zh'
            ? '有未保存改动：切换面板或关闭前请先保存。'
            : 'Unsaved changes: save before switching panels or closing.'}
        </p>
      )}
      <div
        id="bot-info-panel"
        role="region"
        tabIndex={0}
        aria-label={effectiveTab === 'tasks' ? activityLabel : settingsLabel}
        className="bot-info-content bot-drawer-scroll"
      >
        {effectiveTab === 'tasks' && (
          <>
            {c.selectedBot && !drawerHidden && (
              <section className="bot-info-section" data-bot-environment-section>
                <CardErrorBoundary language={language}>
                  <BotEnvironmentCardView
                    computer={computer}
                    language={language}
                    openSettingsToken={openDeviceSettingsToken}
                    onDeviceSettingsConsumed={onDeviceSettingsConsumed}
                    onDeviceModalSettled={onDeviceModalSettled}
                  />
                </CardErrorBoundary>
              </section>
            )}
            <Fragment key={identity}>
              {c.selectedBot && !drawerHidden && (
                <CardErrorBoundary language={language} key="topology">
                  <BotCollaborationTopologyCard
                    language={language}
                    controller={c}
                    bot={c.selectedBot}
                  />
                </CardErrorBoundary>
              )}
              <CardErrorBoundary language={language} key="activity">
                <BotRecentActivitySection
                  language={language}
                  controller={c}
                  tasksController={tasksController}
                  onInspectError={(prompt) => c.sendPrompt(prompt)}
                />
              </CardErrorBoundary>
              <CardErrorBoundary language={language} key={c.activeSessionId ?? 'outputs'}>
                <BotOutputsSection language={language} controller={c} />
              </CardErrorBoundary>
              {tasksController &&
              (drawerTab === 'inbox' ||
                tasksController.tasks.length > 0 ||
                (tasksController.unacknowledgedCount ?? 0) > 0) ? (
                <section className="bot-info-section">
                  <h3 className="bot-info-section-title">
                    {language === 'zh' ? '任务队列' : 'Task queue'}
                  </h3>
                  <BotTaskQueuePanel
                    compactApprovals
                    compactSidebar
                    controller={tasksController}
                    language={language}
                    cards={c.allCards}
                  />
                </section>
              ) : tasksController?.error ? (
                <p role="alert" className="bot-error">
                  {tasksController.error}
                </p>
              ) : null}
            </Fragment>
          </>
        )}
        {effectiveTab === 'settings' && c.selectedBot && (
          <>
            <BotProfileSettingsPanel
              previewState={previewState}
              onPreviewStateChange={(state) => setPreview({ identity, state })}
              language={language}
              controller={c}
              onDirtyChange={onDirtyChange}
            />
          </>
        )}
      </div>
      {effectiveTab === 'settings' && c.selectedBot && c.clearContext && (
        <div className="bot-clear-context-footer">
          <button
            type="button"
            className="bot-clear-context"
            disabled={clearContextDisabled}
            onClick={() => setClearIdentity(identity)}
          >
            <RotateCcw size={16} aria-hidden="true" />
            {language === 'zh' ? '清空上下文' : 'Clear active context'}
          </button>
        </div>
      )}
      {clearIdentity === identity && effectiveTab === 'settings' && !drawerHidden && (
        <BotGlassModal
          role="alertdialog"
          title={language === 'zh' ? '清空当前对话上下文？' : 'Clear current conversation context?'}
          onClose={() => setClearIdentity(null)}
        >
          <p>
            {language === 'zh'
              ? '清空后将开启一段干净的新上下文窗口，不会删除该伙伴的长期记忆（MEMORY.md）与你的个人偏好（USER.md）。'
              : "This starts a fresh context window without deleting this Bot's long-term memory (MEMORY.md) or your personal preferences (USER.md)."}
          </p>
          <div className="bot-profile-save-row">
            <button type="button" data-modal-autofocus onClick={() => setClearIdentity(null)}>
              {language === 'zh' ? '取消' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={clearContextDisabled || !c.clearContext}
              onClick={() => {
                setClearIdentity(null);
                if (!clearContextDisabled) void c.clearContext?.();
              }}
            >
              {language === 'zh' ? '确认清空' : 'Confirm clear'}
            </button>
          </div>
        </BotGlassModal>
      )}
      {pending?.identity === identity && (
        <BotGlassModal
          role="alertdialog"
          title={language === 'zh' ? '放弃未保存的修改？' : 'Discard unsaved changes?'}
          onClose={() => setPending(null)}
        >
          <p>
            {language === 'zh'
              ? '简介、人格设定或能力有未保存的修改。放弃后将丢失这些修改。'
              : 'Description, persona or capabilities have unsaved changes. Discarding will lose these edits.'}
          </p>
          <div className="bot-profile-save-row">
            <button type="button" data-modal-autofocus onClick={() => setPending(null)}>
              {language === 'zh' ? '取消' : 'Cancel'}
            </button>
            <button
              type="button"
              onClick={() => {
                if (dirty.current?.identity === identity) dirty.current.discard();
                setPending(null);
                navigate(pending.tab);
                if (pending.focus) queueMicrotask(() => pending.focus?.focus());
              }}
            >
              {language === 'zh' ? '放弃修改' : 'Discard changes'}
            </button>
          </div>
        </BotGlassModal>
      )}
    </aside>
  );
  return (
    <BotSurfaceVisibleContext.Provider value={parentVisible && !drawerHidden}>
      {drawer}
    </BotSurfaceVisibleContext.Provider>
  );
}
