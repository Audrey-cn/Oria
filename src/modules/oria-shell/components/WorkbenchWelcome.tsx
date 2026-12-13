import { LocalExample } from '../../../shared/ui/LocalExample';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  ChevronRight,
  Clock3,
  CornerLeftDown,
  FolderOpen,
  ListChecks,
  PackageCheck,
  Sparkles,
} from 'lucide-react';
import { getActiveDreamMode } from '../../../../electron/shared/desktop-preferences';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';
import {
  UsageWelcomeGreeting,
  type WelcomePromptWorkspace,
} from '../../../features/usage-tracking';
import { workbenchDiscoverySessions } from '../../../shared/lib/sessionOwnership';
import { useAppStore } from '../../../stores/useAppStore';
import { WelcomeNightIdeas } from './WelcomeNightIdeas';
import {
  BotGlassModal,
  BotTaskQueuePanel,
  hasPendingApproval,
  useBotTasks,
  type useBotShellMode,
} from '../../bot-shell';
import { isOriaCoreSessionOpenable } from '../model/oriaCoreSessionOpenability';
import type { OriaCoreLogicalProject } from '../model/oriaCoreLogicalProjects';
import { resolveWelcomePromptProject } from '../model/resolveWelcomePromptProject';
import type {
  OriaCoreApprovalCollection,
  OriaCoreApprovalView,
  OriaCorePendingPrompt,
  OriaCoreSessionView,
} from '../model/types';
import { ApprovalCard } from './ApprovalCard';
import { WelcomeChiefBotHero } from './WelcomeChiefBotHero';
import { useWelcomeSparks } from './useWelcomeSparks';
import { useWelcomeRecommendations } from './useWelcomeRecommendations';
import { WelcomeRecommendations } from './WelcomeRecommendations';
import { chooseWelcomeInspiration } from '../model/welcomeInspiration';
import './workbench-welcome.css';

type Language = 'zh' | 'en';
interface Props {
  language: Language;
  profile?: string | null;
  workspacePath?: string;
  modelConfigured: boolean | null;
  hasDraft: boolean;
  sessions: readonly OriaCoreSessionView[];
  sessionsReady: boolean;
  projects: readonly OriaCoreLogicalProject[];
  approvals: OriaCoreApprovalCollection;
  prompts?: Record<string, OriaCorePendingPrompt>;
  onOpenSession: (id: string) => void;
  onRespond: React.ComponentProps<typeof ApprovalCard>['onRespond'];
  onOpenBot: ReturnType<typeof useBotShellMode>['openBotTarget'];
  onOpenModel: () => void;
  onRetryModel?: () => void;
  onOpenFolder: () => void;
  onOpenMemory: () => void;
  onFillDraft: (text: string, target?: WelcomePromptWorkspace) => void;
}
type Entry =
  | { type: 'approval'; approval: OriaCoreApprovalView; session: OriaCoreSessionView }
  | { type: 'task'; task: BotTaskRecord }
  | { type: 'prompt'; prompt: OriaCorePendingPrompt; session: OriaCoreSessionView }
  | { type: 'session'; session: OriaCoreSessionView };

const labels = {
  zh: {
    attention: '待你查看',
    last: '上次工作',
    review: '查看待确认项',
    delivery: '查看待签收结果',
    resume: '回到上次对话',
    untitled: '未命名对话',
    fill: '填入下方输入框',
    append: '追加到下方输入框',
    folder: '选择工作文件夹',
    model: '连接模型',
    setup: '连接模型即可开始第一次对话，也可以先选择工作文件夹。',
    example: '把一段笔记整理成待办',
    quickStart: '快速开始',
    step1: '第一步',
    workspace: '本地工作区',
    exampleDesc: '粘贴零散记录，自动梳理为清晰待办并标出需确认项。',
    folderDesc: '绑定一个本机项目或资料目录，让 Oria 在明确边界内协作。',
    setupCue: '前往配置',
    folderCue: '浏览本机目录',
    exampleSubtitle: '无需模型与文件权限，离线试看笔记如何整理为待办',
    examplePrompt: '请把下面的笔记整理成待办事项，并标出需要确认的问题。',
    more: (n: number) => `另有 ${n} 项`,
    keep: '保留草稿',
    discard: '放弃草稿并打开',
    discardHint: '打开原对话会清除当前未发送的草稿和附件。',
    taskError: '暂时无法读取伙伴任务',
    modelError: '暂时无法读取模型配置',
    resolved: '这项确认已结束。',
    retry: '重新读取',
  },
  en: {
    attention: 'Needs your attention',
    last: 'Recent work',
    review: 'Review decision',
    delivery: 'Review delivery',
    resume: 'Resume conversation',
    untitled: 'Untitled conversation',
    fill: 'Fill draft',
    append: 'Append to current draft',
    folder: 'Choose a work folder',
    model: 'Connect model',
    setup: 'Connect a model to start a conversation, or choose a work folder first.',
    example: 'Turn notes into a to-do list',
    quickStart: 'Quick start',
    step1: 'Step 1',
    workspace: 'Workspace',
    exampleDesc: 'Paste rough notes to build a clear checklist and flag open questions.',
    folderDesc: 'Open a local project or notes folder so Oria works within clear boundaries.',
    setupCue: 'Set up provider',
    folderCue: 'Browse folder',
    exampleSubtitle: 'Offline preview — no key or file access needed',
    examplePrompt: 'Turn the following notes into a to-do list and flag any open questions.',
    more: (n: number) => `${n} more ${n === 1 ? 'item' : 'items'}`,
    keep: 'Keep draft',
    discard: 'Discard draft and open',
    discardHint: 'Opening the conversation will clear this unsent draft and its attachments.',
    taskError: 'Could not read companion tasks',
    modelError: 'Could not read the model configuration',
    resolved: 'This decision is no longer pending.',
    retry: 'Reload',
  },
} as const;

function key(entry: Entry) {
  if (entry.type === 'task') return 'task:' + entry.task.id;
  if (entry.type === 'session') return 'session:' + entry.session.sessionId;
  if (entry.type === 'prompt')
    return JSON.stringify(['prompt', entry.prompt.sessionId, entry.prompt.requestId]);
  return JSON.stringify(['approval', entry.approval.sessionId, entry.approval.approvalId]);
}

export function WorkbenchWelcome({
  language,
  modelConfigured,
  sessions,
  sessionsReady,
  projects,
  profile,
  workspacePath,
  approvals,
  prompts,
  hasDraft,
  onOpenSession,
  onOpenBot,
  onOpenModel,
  onRetryModel,
  onOpenFolder,
  onOpenMemory,
  onFillDraft,
  onRespond,
}: Props) {
  const t = labels[language];
  const mode = useAppStore((state) => getActiveDreamMode(state.settings));
  const dreamModel = useAppStore((state) => state.settings.dreamLightModelId?.trim());
  const source = useWelcomeSparks(mode !== 'off');
  const ledger = useBotTasks(language);
  const [requestedDialog, setDialog] = useState<Entry | null>(null);
  const visibleSessions = useMemo(
    () =>
      // Sidebar bootstrap rows are display-only until this window owns a fresh catalog.
      workbenchDiscoverySessions(sessionsReady ? sessions : [])
        .filter(
          (session) =>
            isOriaCoreSessionOpenable(session) &&
            (session.profile || 'default') === (profile || 'default')
        )
        .sort(
          (a, b) => (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0)
        ),
    [sessions, profile, sessionsReady]
  );
  // Session actions lose authority with the catalog, including an already open draft warning.
  const dialog =
    requestedDialog &&
    (requestedDialog.type === 'task' ||
      visibleSessions.some(
        (row) =>
          row.sessionId === requestedDialog.session.sessionId &&
          row.storedSessionId === requestedDialog.session.storedSessionId &&
          row.profile === requestedDialog.session.profile
      ))
      ? requestedDialog
      : null;
  useEffect(() => {
    if (requestedDialog && !dialog) setDialog(null);
  }, [requestedDialog, dialog]);
  const [now, setNow] = useState(Date.now);
  const pending = useMemo(
    () =>
      visibleSessions.flatMap((session) =>
        Object.values(approvals?.[session.sessionId] ?? {})
          .filter((a) => a.status === 'pending' && !a.submittingChoice)
          .map((approval) => ({ type: 'approval', session, approval }) as const)
      ),
    [visibleSessions, approvals]
  );
  // The approval gateway sends fractional Unix seconds. Renderer timers use milliseconds.
  const decisions = pending.filter(({ approval }) => approval.expiresAt * 1000 > now);
  const nextExpiry = decisions.reduce(
    (soonest, { approval }) => Math.min(soonest, approval.expiresAt * 1000),
    Infinity
  );
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now()))
    );
    return () => window.clearTimeout(timer);
  }, [nextExpiry]);
  const questions = visibleSessions.flatMap((session) => {
    const prompt = prompts?.[session.sessionId];
    return prompt ? [{ type: 'prompt', session, prompt } as const] : [];
  });
  const taskDecisions = ledger.tasks.filter(hasPendingApproval);
  const deliveries = ledger.tasks.filter(
    (task) => task.delivery && task.delivery.acknowledgedAt == null && !hasPendingApproval(task)
  );
  const recommendations = useWelcomeRecommendations(
    language,
    visibleSessions,
    projects,
    workspacePath
  );
  // The vault is independent of gateway ownership. Reconcile overlap atomically
  // with the recommendations that are actually visible, including on reconnect.
  const idea = chooseWelcomeInspiration(source.sparks, recommendations.items);
  const awaitingSuggestions =
    recommendations.pending || (mode !== 'off' && source.state === 'loading');
  const last = recommendations.pending ? undefined : recommendations.latest;
  const entries: Entry[] = [
    ...questions,
    ...decisions,
    ...[...taskDecisions, ...deliveries].map((task) => ({ type: 'task', task }) as const),
    ...(last &&
    !recommendations.items.length &&
    ![...questions, ...decisions].some((item) => item.session === last) &&
    ![...taskDecisions, ...deliveries].some((task) => task.sessionId === last.sessionId)
      ? [{ type: 'session', session: last } as const]
      : []),
  ];
  const openMemory = () => {
    try {
      window.sessionStorage.setItem('oria:settings-guide', 'dream');
    } catch {
      /* The guide is optional. */
    }
    onOpenMemory();
  };
  const renderEntry = (entry: Entry, primary: boolean) => {
    const task = entry.type === 'task' ? entry.task : null;
    const session = 'session' in entry ? entry.session : null;
    const approval = entry.type === 'approval' ? entry.approval : null;
    const heading = entry.type === 'session' ? t.last : t.attention;
    const tone =
      entry.type === 'session'
        ? 'session'
        : task && !hasPendingApproval(task)
          ? 'delivery'
          : 'attention';
    const Icon = tone === 'session' ? Clock3 : tone === 'delivery' ? PackageCheck : Bell;
    const title = task?.title || task?.prompt || session?.title || t.untitled;
    const detail =
      approval?.description ||
      approval?.command ||
      task?.approvals.find((a) => !a.decision)?.summary ||
      task?.delivery?.summary ||
      session?.cwd?.split(/[\\/]/).filter(Boolean).at(-1);
    const action =
      entry.type === 'session'
        ? t.resume
        : task && !hasPendingApproval(task)
          ? t.delivery
          : t.review;
    const id = key(entry);
    return (
      <article
        className={primary ? 'wb-welcome-primary' : 'wb-welcome-row'}
        key={id}
        data-welcome-entry={entry.type}
        data-welcome-tone={tone}
      >
        <div className="wb-welcome-entry-main">
          <div className="wb-welcome-source">
            <span className="wb-welcome-source-badge" aria-hidden="true">
              <Icon size={primary ? 15 : 13} strokeWidth={1.75} />
            </span>
            <span>{heading}</span>
          </div>
          <h2>{title}</h2>
          {detail && <p className="wb-welcome-detail">{detail}</p>}
        </div>
        <button
          className="wb-welcome-action"
          type="button"
          onClick={() => {
            if ((entry.type === 'session' || entry.type === 'prompt') && !hasDraft)
              onOpenSession(entry.session.sessionId);
            else setDialog(entry);
          }}
        >
          {action}
          <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </article>
    );
  };
  const [primary, ...more] = entries;
  const taskId = dialog?.type === 'task' ? dialog.task.id : undefined;
  const currentApproval =
    dialog?.type === 'approval'
      ? approvals?.[dialog.approval.sessionId]?.[dialog.approval.approvalId]
      : null;
  return (
    <div className="wb-welcome" data-workbench-welcome>
      <UsageWelcomeGreeting
        language={language}
        showDate
        heroVisual={<WelcomeChiefBotHero language={language} />}
      />
      {primary
        ? renderEntry(primary, true)
        : !recommendations.items.length &&
          !idea &&
          !awaitingSuggestions && (
            <section className="wb-welcome-start">
              <div className="wb-welcome-actions">
                {modelConfigured === true && (
                  <button
                    type="button"
                    className="wb-welcome-card wb-welcome-card--example"
                    aria-label={hasDraft ? t.append : t.fill}
                    onClick={() => onFillDraft(t.examplePrompt)}
                  >
                    <span className="wb-welcome-card-top">
                      <span className="wb-welcome-card-badge">
                        <ListChecks size={16} strokeWidth={1.75} aria-hidden="true" />
                      </span>
                      <span className="wb-welcome-card-eyebrow">{t.quickStart}</span>
                      <CornerLeftDown
                        className="wb-welcome-card-trailing"
                        size={14}
                        aria-hidden="true"
                      />
                    </span>
                    <span className="wb-welcome-card-title">{t.example}</span>
                    <span className="wb-welcome-card-desc">{t.exampleDesc}</span>
                    <span className="wb-welcome-card-cue">{hasDraft ? t.append : t.fill}</span>
                  </button>
                )}
                {modelConfigured === false && (
                  <button
                    type="button"
                    className="wb-welcome-card"
                    aria-label={t.model}
                    onClick={onOpenModel}
                  >
                    <span className="wb-welcome-card-top">
                      <span className="wb-welcome-card-badge">
                        <Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />
                      </span>
                      <span className="wb-welcome-card-eyebrow">{t.step1}</span>
                      <ArrowUpRight
                        className="wb-welcome-card-trailing"
                        size={14}
                        aria-hidden="true"
                      />
                    </span>
                    <span className="wb-welcome-card-title">{t.model}</span>
                    <span className="wb-welcome-card-desc">{t.setup}</span>
                    <span className="wb-welcome-card-cue">{t.setupCue}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="wb-welcome-card wb-welcome-card--folder"
                  aria-label={t.folder}
                  onClick={onOpenFolder}
                >
                  <span className="wb-welcome-card-top">
                    <span className="wb-welcome-card-badge">
                      <FolderOpen size={16} strokeWidth={1.75} aria-hidden="true" />
                    </span>
                    <span className="wb-welcome-card-eyebrow">{t.workspace}</span>
                    <ArrowUpRight
                      className="wb-welcome-card-trailing"
                      size={14}
                      aria-hidden="true"
                    />
                  </span>
                  <span className="wb-welcome-card-title">{t.folder}</span>
                  <span className="wb-welcome-card-desc">{t.folderDesc}</span>
                  <span className="wb-welcome-card-cue">{t.folderCue}</span>
                </button>
              </div>
              <LocalExample language={language} subtitle={t.exampleSubtitle} />
            </section>
          )}
      {more.length > 0 && (
        <details className="wb-welcome-more">
          <summary>
            <ChevronRight
              className="wb-welcome-more-chevron"
              size={14}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>{t.more(more.length)}</span>
          </summary>
          {more.map((entry) => renderEntry(entry, false))}
        </details>
      )}
      <WelcomeRecommendations
        items={recommendations.items}
        projectName={recommendations.projectName}
        language={language}
        hasDraft={hasDraft}
        insert={(text) => onFillDraft(text, recommendations.target)}
      />
      <WelcomeNightIdeas
        key={mode}
        language={language}
        enabled={mode !== 'off'}
        source={source}
        idea={idea}
        project={
          idea &&
          (resolveWelcomePromptProject(projects, idea.actionPrompt, idea, profile)?.name ??
            idea.workspaceName)
        }
        hasDraft={hasDraft}
        modelReady={dreamModel ? true : modelConfigured}
        onSettings={openMemory}
        onInsert={(spark) => onFillDraft(spark.actionPrompt, spark)}
      />
      {onRetryModel && modelConfigured === null && (
        <div className="wb-welcome-status">
          {t.modelError}
          <button type="button" onClick={onRetryModel}>
            {t.retry}
          </button>
        </div>
      )}
      {ledger.error && (
        <div className="wb-welcome-status">
          {t.taskError}
          <button type="button" onClick={() => void ledger.refresh()}>
            {t.retry}
          </button>
        </div>
      )}
      {dialog && (
        <BotGlassModal
          title={dialog.type === 'session' || dialog.type === 'prompt' ? t.resume : t.attention}
          onClose={() => setDialog(null)}
        >
          {taskId && (
            <BotTaskQueuePanel
              controller={ledger}
              language={language}
              taskId={taskId}
              onJumpToTask={(task) => {
                setDialog(null);
                onOpenBot({ botId: task.botId, groupId: task.groupId, drawerTab: 'tasks' });
              }}
            />
          )}
          {dialog.type === 'approval' && !currentApproval && <p role="status">{t.resolved}</p>}
          {currentApproval && (
            <ApprovalCard approval={currentApproval} language={language} onRespond={onRespond} />
          )}
          {(dialog.type === 'session' || dialog.type === 'prompt') && (
            <>
              <p>{t.discardHint}</p>
              <div className="wb-welcome-actions">
                <button type="button" className="wb-welcome-action" onClick={() => setDialog(null)}>
                  {t.keep}
                </button>
                <button
                  type="button"
                  className="wb-welcome-link"
                  onClick={() => onOpenSession(dialog.session.sessionId)}
                >
                  {t.discard}
                </button>
              </div>
            </>
          )}
        </BotGlassModal>
      )}
    </div>
  );
}
