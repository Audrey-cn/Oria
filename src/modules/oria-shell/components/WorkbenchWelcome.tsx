import { LocalExample } from '../../../shared/ui/LocalExample';
import { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  ChevronRight,
  FolderOpen,
  ListChecks,
  MessageCircleQuestion,
  PackageCheck,
  Sparkles,
} from 'lucide-react';
import { getActiveDreamMode } from '../../../../electron/shared/desktop-preferences';
import {
  UsageWelcomeGreeting,
  type WelcomePromptWorkspace,
} from '../../../features/usage-tracking';
import { workbenchDiscoverySessions } from '../../../shared/lib/sessionOwnership';
import { useAppStore } from '../../../stores/useAppStore';
import { WelcomeNightIdeas } from './WelcomeNightIdeas';
import { useBotTasks, type useBotShellMode } from '../../bot-shell';
import { isOriaCoreSessionOpenable } from '../model/oriaCoreSessionOpenability';
import type { OriaCoreLogicalProject } from '../model/oriaCoreLogicalProjects';
import { resolveWelcomePromptProject } from '../model/resolveWelcomePromptProject';
import { buildWelcomeInbox, type WelcomeInboxItem } from '../model/welcomeInbox';
import type {
  OriaCoreApprovalCollection,
  OriaCorePendingPrompt,
  OriaCoreSessionView,
} from '../model/types';
import { ApprovalCard } from './ApprovalCard';
import { WelcomeChiefBotHero } from './WelcomeChiefBotHero';
import { useWelcomeSparks } from './useWelcomeSparks';
import { useWelcomeRecommendations } from './useWelcomeRecommendations';
import { WelcomeRecommendations } from './WelcomeRecommendations';
import { WorkbenchInboxModal } from './WorkbenchInboxModal';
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

const labels = {
  zh: {
    confirm: '待你确认',
    clarify: '待澄清',
    deliver: '待你签收',
    inboxCount: (n: number) => `待处理 · ${n} 项`,
    openInbox: '打开收件箱',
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
    exampleSubtitle: '无需模型与文件权限，离线试看笔记如何整理为待办',
    examplePrompt: '请把下面的笔记整理成待办事项，并标出需要确认的问题。',
    taskError: '暂时无法读取伙伴任务',
    modelError: '暂时无法读取模型配置',
    retry: '重新读取',
  },
  en: {
    confirm: 'Needs confirmation',
    clarify: 'Needs input',
    deliver: 'Ready to review',
    inboxCount: (n: number) => `Inbox · ${n} items`,
    openInbox: 'Open inbox',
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
    exampleSubtitle: 'Offline preview — no key or file access needed',
    examplePrompt: 'Turn the following notes into a to-do list and flag any open questions.',
    taskError: 'Could not read companion tasks',
    modelError: 'Could not read the model configuration',
    retry: 'Reload',
  },
} as const;

function entryIcon(item: WelcomeInboxItem) {
  if (item.kind === 'prompt') return MessageCircleQuestion;
  if (item.kind === 'task-delivery') return PackageCheck;
  return Bell;
}

function entrySingleEyebrow(
  item: WelcomeInboxItem,
  t: (typeof labels)['zh'] | (typeof labels)['en']
) {
  if (item.kind === 'prompt') return t.clarify;
  if (item.kind === 'task-delivery') return t.deliver;
  return t.confirm;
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
  const [inboxOpen, setInboxOpen] = useState(false);
  const [now, setNow] = useState(Date.now);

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

  const inbox = useMemo(
    () =>
      buildWelcomeInbox({
        language,
        now,
        sessions: visibleSessions,
        approvals,
        prompts,
        tasks: ledger.tasks,
      }),
    [language, now, visibleSessions, approvals, prompts, ledger.tasks]
  );

  useEffect(() => {
    if (!Number.isFinite(inbox.nextTransitionAt)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(0, inbox.nextTransitionAt - Date.now()))
    );
    return () => window.clearTimeout(timer);
  }, [inbox.nextTransitionAt]);

  // Revoke an open inbox modal when sessions lose catalog authority or items drain to zero.
  useEffect(() => {
    if (inboxOpen && inbox.items.length === 0) {
      setInboxOpen(false);
    }
  }, [inboxOpen, inbox.items.length]);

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

  const isColdStart = !workspacePath && projects.length === 0 && visibleSessions.length === 0;

  const openMemory = () => {
    try {
      window.sessionStorage.setItem('oria:settings-guide', 'dream');
    } catch {
      /* The guide is optional. */
    }
    onOpenMemory();
  };

  const primary = inbox.primary;
  const PrimaryIcon = primary ? entryIcon(primary) : null;
  const primaryEyebrow = primary
    ? inbox.homeCount > 1
      ? t.inboxCount(inbox.homeCount)
      : entrySingleEyebrow(primary, t)
    : '';

  const showStarterSection =
    !primary &&
    !recommendations.items.length &&
    !idea &&
    !awaitingSuggestions &&
    (modelConfigured === false || (modelConfigured === true && isColdStart));

  return (
    <div className="wb-welcome" data-workbench-welcome>
      <UsageWelcomeGreeting
        language={language}
        showDate
        heroVisual={<WelcomeChiefBotHero language={language} />}
      />

      {primary && PrimaryIcon ? (
        <article className="wb-welcome-primary" data-welcome-entry={primary.kind}>
          <div className="wb-welcome-entry-main">
            <div className="wb-welcome-source">
              <PrimaryIcon size={15} strokeWidth={1.75} aria-hidden="true" />
              <span>{primaryEyebrow}</span>
            </div>
            <h2>{primary.title}</h2>
            {primary.summary && <p className="wb-welcome-detail">{primary.summary}</p>}
          </div>
          <button
            className="wb-welcome-action"
            type="button"
            aria-label={t.openInbox}
            title={t.openInbox}
            onClick={() => setInboxOpen(true)}
          >
            <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </article>
      ) : (
        <>
          {showStarterSection && (
            <section className="wb-welcome-start">
              <div className="wb-welcome-actions">
                {modelConfigured === true && isColdStart && (
                  <button
                    type="button"
                    className="wb-welcome-card wb-welcome-card--example"
                    aria-label={hasDraft ? t.append : t.fill}
                    title={hasDraft ? t.append : t.fill}
                    onClick={() => onFillDraft(t.examplePrompt)}
                  >
                    <span className="wb-welcome-card-top">
                      <ListChecks size={16} strokeWidth={1.75} aria-hidden="true" />
                      <span className="wb-welcome-card-eyebrow">{t.quickStart}</span>
                    </span>
                    <span className="wb-welcome-card-title">{t.example}</span>
                    <span className="wb-welcome-card-desc">{t.exampleDesc}</span>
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
                      <Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />
                      <span className="wb-welcome-card-eyebrow">{t.step1}</span>
                    </span>
                    <span className="wb-welcome-card-title">{t.model}</span>
                    <span className="wb-welcome-card-desc">{t.setup}</span>
                  </button>
                )}
                {isColdStart && (
                  <button
                    type="button"
                    className="wb-welcome-card wb-welcome-card--folder"
                    aria-label={t.folder}
                    onClick={onOpenFolder}
                  >
                    <span className="wb-welcome-card-top">
                      <FolderOpen size={16} strokeWidth={1.75} aria-hidden="true" />
                      <span className="wb-welcome-card-eyebrow">{t.workspace}</span>
                    </span>
                    <span className="wb-welcome-card-title">{t.folder}</span>
                    <span className="wb-welcome-card-desc">{t.folderDesc}</span>
                  </button>
                )}
              </div>
              {modelConfigured === false && (
                <LocalExample language={language} subtitle={t.exampleSubtitle} />
              )}
            </section>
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
        </>
      )}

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

      {inboxOpen && inbox.items.length > 0 && (
        <WorkbenchInboxModal
          language={language}
          now={now}
          items={inbox.items}
          initialSelectedId={primary?.id ?? inbox.items[0]?.id ?? null}
          hasDraft={hasDraft}
          ledger={ledger}
          onRespond={onRespond}
          onOpenSession={onOpenSession}
          onOpenBot={onOpenBot}
          onFillDraft={onFillDraft}
          onClose={() => setInboxOpen(false)}
        />
      )}
    </div>
  );
}
