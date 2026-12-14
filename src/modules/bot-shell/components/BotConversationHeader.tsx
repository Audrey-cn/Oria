import type { RefObject } from 'react';
import { PanelLeft, PanelRight, SquareArrowOutUpRight } from 'lucide-react';
import { DEFAULT_BOT_DRAWER_TAB } from '../model/botPanelState';
import { botStrings } from '../model/strings';
import type { BotShellController } from '../hooks/useBotShell';
import type { BotTasksController } from '../hooks/useBotTasks';
import type { BotTaskRecovery } from '../model/botInteractiveCards';
import type { BotStreamMotionState } from '../model/botMotion';
import type { BotInfoTab, BotLanguage } from '../model/types';
import { resolveTaskBotTarget } from '../model/groupCandidates';
import { BotOrb } from './BotOrb';
import { BotActivityPopover } from './BotActivityPopover';
import { BotProposalInbox } from './BotProposalInbox';
import { BotLineageBar } from './BotLineageBar';
import { GatewayStatusDot } from '../../../widgets/codex-shell';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';

export interface BotLineageInfo {
  parentId: string;
  parentName: string;
  childId: string;
}

export interface BotConversationHeaderProps {
  language: BotLanguage;
  controller: BotShellController;
  taskLedger: BotTasksController;
  bot: NonNullable<BotShellController['selectedBot']>;
  slug: string | null;
  stageCanvasOpen: boolean;
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
  drawerToggleRef: RefObject<HTMLButtonElement | null>;
  onNavigateDrawer: (tab: BotInfoTab | null, trigger: HTMLButtonElement) => void;
  voiceListening: boolean;
  streamMotion: BotStreamMotionState;
  effectiveGatewayStatus?: string;
  activityDelegations: BotTaskRecovery[];
  activityTasks: BotTaskRecord[];
  lineage: BotLineageInfo | null;
  setLineage: (value: BotLineageInfo | null) => void;
  inspectInWorkbench?: (sessionId: string) => void;
  activeSessionId?: string | null;
  inspectLabel: string;
  composerDisabled: boolean;
  responding: boolean;
  custodyStatus?: 'active' | 'paused' | null;
}

export function BotConversationHeader({
  language,
  controller: c,
  taskLedger,
  bot,
  slug,
  stageCanvasOpen,
  sidebarCollapsed,
  onExpandSidebar,
  drawerToggleRef,
  onNavigateDrawer,
  voiceListening,
  streamMotion,
  effectiveGatewayStatus,
  activityDelegations,
  activityTasks,
  lineage,
  setLineage,
  inspectInWorkbench,
  activeSessionId,
  inspectLabel,
  composerDisabled,
  responding,
  custodyStatus = null,
}: BotConversationHeaderProps) {
  const t = botStrings(language);
  return (
    <>
      <header className="bot-header" hidden={stageCanvasOpen}>
        <div
          className="bot-header-expand"
          data-visible={sidebarCollapsed && !!onExpandSidebar}
          aria-hidden={!sidebarCollapsed || !onExpandSidebar}
        >
          {sidebarCollapsed && onExpandSidebar && (
            <button
              type="button"
              data-bot-sidebar-toggle
              aria-label={t.expandSidebar}
              title={t.expandSidebar}
              aria-expanded={false}
              onClick={onExpandSidebar}
              className="bot-icon-button no-drag"
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="bot-header-center">
          <button
            type="button"
            className="bot-header-identity"
            data-companion-reach="row"
            aria-label={language === 'zh' ? 'Bot 动态' : 'Bot activity'}
            aria-expanded={!stageCanvasOpen && c.drawerTab === DEFAULT_BOT_DRAWER_TAB}
            disabled={stageCanvasOpen}
            onClick={(event) => {
              const tab = c.drawerTab === DEFAULT_BOT_DRAWER_TAB ? null : DEFAULT_BOT_DRAWER_TAB;
              onNavigateDrawer(tab, event.currentTarget);
            }}
          >
            <BotOrb
              slug={slug}
              active={true}
              listening={voiceListening}
              running={c.running}
              motionState={streamMotion === 'searching' ? 'executing' : streamMotion}
              size="header"
              language={language}
              gatewayStatus={effectiveGatewayStatus}
            />
            <span className="bot-header-copy">
              <span className="bot-header-name">
                <span className="bot-header-title" role="heading" aria-level={2}>
                  {bot.displayName}
                </span>
                {custodyStatus && (
                  <span
                    className={`bot-header-custody-badge${
                      custodyStatus === 'paused' ? ' bot-header-custody-badge--paused' : ''
                    }`}
                    data-custody-header-badge={custodyStatus}
                  >
                    {custodyStatus === 'paused'
                      ? language === 'zh'
                        ? '已暂停'
                        : 'Paused'
                      : language === 'zh'
                        ? '托管中'
                        : 'In custody'}
                  </span>
                )}
                {bot.kind === 'group' && <span className="bot-group-badge">{t.group}</span>}
              </span>
            </span>
          </button>
        </div>
        <div className="bot-header-actions">
          {/* Quiet when healthy: the dot only surfaces an abnormal gateway. */}
          {effectiveGatewayStatus !== 'ready' && <GatewayStatusDot language={language} />}
          <BotActivityPopover
            key={JSON.stringify([bot.id, c.activeSessionId])}
            language={language}
            delegations={activityDelegations}
            tasks={activityTasks}
            onOpenTarget={(targetName) => {
              const target = resolveTaskBotTarget(c.allCards, targetName);
              if (target) {
                if (target.id !== bot.id) {
                  setLineage({
                    parentId: bot.id,
                    parentName: bot.displayName,
                    childId: target.id,
                  });
                }
                c.selectBot(target);
              }
            }}
            onStopTask={(taskId) => {
              const task = activityTasks.find((entry) => entry.id === taskId);
              if (task && ['dispatched', 'running', 'queued', 'retrying'].includes(task.status))
                void taskLedger.cancelTask(taskId);
            }}
          />
          {inspectInWorkbench && activeSessionId && (
            <button
              type="button"
              data-bot-topbar-inspect="true"
              aria-label={inspectLabel}
              title={inspectLabel}
              onClick={() => inspectInWorkbench(activeSessionId)}
              className="bot-icon-button no-drag"
            >
              <SquareArrowOutUpRight size={16} aria-hidden="true" />
            </button>
          )}
          <button
            ref={drawerToggleRef}
            type="button"
            data-bot-drawer-toggle
            aria-label={language === 'zh' ? 'Bot 面板' : 'Bot panel'}
            title={language === 'zh' ? 'Bot 面板' : 'Bot panel'}
            aria-expanded={!stageCanvasOpen && !!c.drawerTab}
            disabled={stageCanvasOpen}
            onClick={(event) => {
              const tab = c.drawerTab ? null : DEFAULT_BOT_DRAWER_TAB;
              onNavigateDrawer(tab, event.currentTarget);
            }}
            className="bot-icon-button no-drag"
          >
            <PanelRight size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      {bot.profile === null && bot.kind === 'direct' && (
        <details className="bot-proposal-strip" data-bot-proposal-strip hidden={stageCanvasOpen}>
          <summary>{language === 'zh' ? '待审阅提案' : 'Proposals to review'}</summary>
          <BotProposalInbox
            language={language}
            sessionId={c.activeSessionId ?? undefined}
            disabled={c.running || composerDisabled}
            inlineTexts={c.thread.messages
              .filter((message) => message.role === 'assistant')
              .map((message) => message.text)}
            onSubmitDecision={async (text) => {
              if (!(await c.sendPrompt(text)))
                throw new Error(
                  language === 'zh' ? '发送失败，请重试。' : 'Could not send. Try again.'
                );
            }}
          />
        </details>
      )}
      {!stageCanvasOpen && lineage && lineage.childId === bot.id && (
        <BotLineageBar
          parentBot={{ id: lineage.parentId, name: lineage.parentName }}
          currentBotName={bot.displayName}
          currentRunning={responding}
          language={language}
          onReturnToParent={(parentId) => {
            const parent = c.allCards.find((card) => card.id === parentId);
            setLineage(null);
            if (parent) c.selectBot(parent);
          }}
          onDismiss={() => setLineage(null)}
        />
      )}
    </>
  );
}
