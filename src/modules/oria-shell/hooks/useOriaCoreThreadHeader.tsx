import { conversationDisplayText } from '../../../shared/utils/userMessageDisplayText';
import { PrivacyMaskControl } from '../components/PrivacyMaskControl';
import {
  lazy,
  Suspense,
  useCallback,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import {
  Archive,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Folder,
  FolderGit2,
  FolderInput,
  FolderMinus,
  GitBranch,
  GitFork,
  GitMerge,
  GitPullRequest,
  MessageSquare,
  MessageSquarePlus,
  Maximize2,
  Minimize2,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from 'lucide-react';

import type { ChatSession, ProjectItem } from '../../../entities/session';
import { tLang } from '../../../shared/i18n';
import Toast from '../../../shared/ui/Toast';
import { copyText } from '../../../shared/utils';
import type { AppSettings } from '../../../types';
import {
  actionButtonClass,
  resolveThreadTitleMoveMenuState,
  type ThreadHeaderActionDef,
  type ThreadHeaderMenuGroupDef,
  type ThreadHeaderMenuItem,
} from '../../../widgets/codex-shell';
import type { CapabilityCenterPage } from '../../../widgets/settings-shell';
import { useKeyboardShortcuts } from '../../chat-shell';
import type { OriaCoreSidePanelAddKind } from '../components/NewTabPage';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';
import type { OriaCoreLogicalProject } from '../model/oriaCoreLogicalProjects';
import {
  projectOriaCoreHistory,
  type projectOriaCoreTaskStatus,
} from '../model/projectOriaCoreProductShell';
import type { useOriaCoreChat } from './useOriaCoreChat';
import type { useOriaCoreManagedWorktreeTasks } from './useOriaCoreManagedWorktreeTasks';
import type { useOriaCoreNewConversationDraft } from './useOriaCoreNewConversationDraft';
import type { useOriaCoreProjects } from './useOriaCoreProjects';

const HistoryBrowser = lazy(() =>
  import('../components/HistoryBrowser').then((m) => ({ default: m.HistoryBrowser }))
);

// R1 逐字：thread.sidePanel.toggle（zh 包 zh-CN-BQr_ouOR.js；en defaultMessage
// 取自 thread-app-shell-chrome-DqzAp4E6.js `da` 的 `toggleSidePanel`）。
const sidePanelToggleCopy = {
  zh: '显示/隐藏侧边面板',
  en: 'Toggle side panel',
} as const;

// R1 逐字：codex.rightPanel.expandFullWidth / restoreWidth（zh 包）。
const rightPanelFullWidthCopy = {
  zh: { expand: '展开面板', restore: '恢复面板宽度' },
  en: { expand: 'Expand panel', restore: 'Restore panel width' },
} as const;

interface UseOriaCoreThreadHeaderOptions {
  chat: ReturnType<typeof useOriaCoreChat>;
  projection: ReturnType<typeof useOriaCoreChat>['projection'];
  sessions: ChatSession[];
  activeSession: ChatSession | undefined;
  activeNewConversationDraft: ReturnType<typeof useOriaCoreNewConversationDraft>['draft'];
  settings: Pick<AppSettings, 'language'>;
  onViewRunLog: () => void;
  isRightPanelOpen: boolean;
  isRightPanelFullWidth: boolean;
  toggleRightPanelFullWidth: () => void;
  handleToggleWorkspace: () => void;
  setShowForkDialog: Dispatch<SetStateAction<boolean>>;
  projectsController: ReturnType<typeof useOriaCoreProjects>;
  projects: ReturnType<typeof useOriaCoreProjects>['projects'];
  taskStatusBySessionId: ReturnType<typeof projectOriaCoreTaskStatus>;
  setRenameState: Dispatch<SetStateAction<{ sessionId: string; currentTitle: string } | null>>;
  setPendingMenuDeleteSessionId: Dispatch<SetStateAction<string | null>>;
  managedWorktrees: ReturnType<typeof useOriaCoreManagedWorktreeTasks>;
  openSettingsCapability: (page: CapabilityCenterPage) => void;
  startNewConversationDraft: (
    input: Pick<
      Parameters<ReturnType<typeof useOriaCoreNewConversationDraft>['start']>[0],
      'origin' | 'project'
    >
  ) => void;
  openSidePanelTab: (kind: OriaCoreSidePanelAddKind) => void;
}

export function useOriaCoreThreadHeader({
  chat,
  projection,
  sessions,
  activeSession,
  settings,
  onViewRunLog,
  isRightPanelOpen,
  isRightPanelFullWidth,
  toggleRightPanelFullWidth,
  handleToggleWorkspace,
  projectsController,
  projects,
  taskStatusBySessionId,
  setRenameState,
  setPendingMenuDeleteSessionId,
  managedWorktrees,
  openSettingsCapability,
  openSidePanelTab,
}: UseOriaCoreThreadHeaderOptions) {
  const copyConversation = useCallback(
    () => copyText(conversationDisplayText(activeSession?.messages ?? [], settings.language)),
    [activeSession, settings.language]
  );
  const copyWorkingDirectory = useCallback(
    (id: string) => {
      const session = sessions.find((candidate) => candidate.id === id);
      if (session?.workspaceRoot) void copyText(session.workspaceRoot);
    },
    [sessions]
  );
  const [mergeNotice, setMergeNotice] = useState<{ id: number; text: string } | null>(null);
  const dismissMergeNotice = useCallback(() => setMergeNotice(null), []);
  // Worktree-backed sessions finish by merging their branch back to base or
  // handing it to a PR; both reuse existing main-process git plumbing.
  const shipWorktree = useCallback(
    async (action: 'merge' | 'create-pr') => {
      const sessionId = projection.activeSessionId;
      const bindingId = sessionId
        ? sessions.find((candidate) => candidate.id === sessionId)?.worktreeBindingId
        : undefined;
      if (!sessionId || !bindingId) return;
      chat.reportError(null);
      try {
        if (action === 'merge') {
          const merge = window.electronAPI.worktree?.oriaCore?.merge;
          const result = merge
            ? await merge({ sessionId, bindingId })
            : { ok: false, error: 'Worktree merge is unavailable.' };
          if (result.ok) {
            oriaCoreInvalidationBus.emit(['workspace']);
            setMergeNotice((previous) => ({
              id: (previous?.id ?? 0) + 1,
              text: settings.language.startsWith('zh')
                ? '已将工作树分支合并到基准分支。'
                : 'Worktree branch merged into the base branch.',
            }));
          } else {
            chat.reportError(result.error ?? 'Merge failed.');
          }
          return;
        }
        const createPr = window.electronAPI.gitPanel?.createPr;
        const result = createPr
          ? await createPr({ sessionId })
          : { ok: false, error: 'Create PR is unavailable.' };
        if (!result.ok) chat.reportError(result.error ?? 'Create PR failed.');
        else if (result.url) void window.electronAPI.openExternalUrl?.(result.url);
      } catch (cause) {
        chat.reportError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [projection.activeSessionId, sessions, chat, settings.language]
  );
  const { reportError } = chat;
  const copySessionAsMarkdown = useCallback(
    async (id: string) => {
      const session = projection.sessions.find((candidate) => candidate.sessionId === id);
      if (!session) return;
      const title = session.title ?? '';
      try {
        let messages = projection.messages;
        if (id !== projection.activeSessionId) {
          const api = window.electronAPI?.oriaCore;
          let history;
          try {
            history = await api?.getHistory?.(id);
          } catch (cause) {
            if (
              !api?.activateSession ||
              !(cause instanceof Error) ||
              !cause.message.includes(` does not own Oria session ${id}`)
            )
              throw cause;
            // Claim the runtime for history IPC without selecting the thread in the shell.
            await api.activateSession(id);
            history = await api.getHistory(id);
          }
          if (!history) {
            reportError(tLang(settings.language, 'oriaCore.historyBrowser.error'));
            return;
          }
          messages = projectOriaCoreHistory(history, id).messages;
        }
        const markdown = conversationDisplayText(messages, settings.language);
        await copyText(`# ${title}\n\n${markdown}`.trim());
      } catch (cause) {
        reportError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [
      projection.sessions,
      projection.activeSessionId,
      projection.messages,
      reportError,
      settings.language,
    ]
  );
  const activeSessionId = projection.activeSessionId ?? null;
  const activeSessionPinned = activeSessionId
    ? (sessions.find((candidate) => candidate.id === activeSessionId)?.pinned ?? false)
    : false;
  const activeSessionTitle = activeSession?.title ?? '';
  const activeWorkspaceRoot = activeSession?.workspaceRoot ?? null;
  const historyApi = typeof window === 'undefined' ? undefined : window.electronAPI?.oriaCore;
  const readTimeline = historyApi?.getHistoryTimeline;
  const readAnchor = historyApi?.getAnchoredHistory;
  const branchSession = chat.branchSession;
  const [historySessionId, setHistorySessionId] = useState<string | null>(null);
  const historyOverlay =
    historySessionId && readTimeline && readAnchor ? (
      <Suspense fallback={null}>
        <HistoryBrowser
          key={historySessionId}
          sessionId={historySessionId}
          language={settings.language}
          readTimeline={readTimeline}
          readAnchor={readAnchor}
          onBranch={branchSession}
          onClose={() => setHistorySessionId(null)}
        />
      </Suspense>
    ) : null;
  const threadHeaderActions = useMemo<ThreadHeaderActionDef[]>(() => {
    const language = settings.language === 'zh' ? 'zh' : 'en';
    return [
      {
        actionId: 'thread-privacy-mask-toggle',
        align: 'end',
        // Center is the default slot in the shared header registry.
        order: 260,
        render: () => <PrivacyMaskControl language={language} />,
      } satisfies ThreadHeaderActionDef,
      // 全宽切换（勘误 2026-08-25：仅右侧边栏展开态显示——用户裁决 + Codex 折叠态
      // 实测：折叠时窗口行无面板专属控件（无对角按钮/无 tab 行）。展开态位于窗口行
      // 右簇、贴面板开关左侧。
      // 修正 2026-08-25 批2：render-null 仍留 0×0 包裹 span（flex gap 参与 → 摘要右
      // 12px 洞）→ def 级剔除（Codex 折叠态槽内无此按钮）。）
      ...(isRightPanelOpen
        ? [
            {
              actionId: 'thread-right-panel-full-width-toggle',
              align: 'end',
              order: 290,
              slotPosition: 'right',
              render: () => {
                const copy = rightPanelFullWidthCopy[settings.language === 'zh' ? 'zh' : 'en'];
                const label = isRightPanelFullWidth ? copy.restore : copy.expand;
                return (
                  <button
                    type="button"
                    aria-label={label}
                    aria-pressed={isRightPanelFullWidth}
                    title={label}
                    onClick={toggleRightPanelFullWidth}
                    data-oria-core-right-panel-full-width-toggle
                    className={`no-drag flex h-8 w-8 items-center justify-center rounded-[10px] transition-colors ${actionButtonClass(isRightPanelFullWidth)}`}
                  >
                    {isRightPanelFullWidth ? (
                      <Minimize2 size={16} aria-hidden="true" />
                    ) : (
                      <Maximize2 size={16} aria-hidden="true" />
                    )}
                  </button>
                );
              },
            } satisfies ThreadHeaderActionDef,
          ]
        : []),
      {
        actionId: 'thread-panel-toggles',
        align: 'end',
        order: 300,
        slotPosition: 'right',
        render: () => {
          const label = sidePanelToggleCopy[settings.language === 'zh' ? 'zh' : 'en'];
          return (
            <button
              type="button"
              aria-label={label}
              aria-pressed={isRightPanelOpen}
              title={label}
              onClick={handleToggleWorkspace}
              data-shell-fixed-right-panel-toggle
              data-shell-toggle-right-panel
              data-workspace-close-button={isRightPanelOpen ? 'true' : undefined}
              className={`no-drag flex h-8 w-8 items-center justify-center rounded-[10px] transition-colors ${actionButtonClass(isRightPanelOpen)}`}
            >
              <PanelRight size={16} aria-hidden="true" />
            </button>
          );
        },
      },
    ];
  }, [
    settings.language,
    isRightPanelFullWidth,
    toggleRightPanelFullWidth,
    isRightPanelOpen,
    handleToggleWorkspace,
  ]);
  const handleReassignSessionWorkspace = useCallback(
    async (session: ChatSession, project: ProjectItem | null): Promise<boolean | void> => {
      if (!project) {
        return chat.reassignSessionWorkspace({
          sessionId: session.id,
          target: { workspaceKind: 'projectless' },
        });
      }
      const binding = await projectsController.ensureProjectForProfile(
        project as OriaCoreLogicalProject,
        session.oriaCoreProfile ?? null
      );
      if (!binding) return false;
      return chat.reassignSessionWorkspace({
        sessionId: session.id,
        target: {
          workspaceKind: 'project',
          project: {
            id: binding.projectId,
            path: binding.cwd,
            profile: binding.profile,
            isAuto: binding.isAuto,
          },
        },
      });
    },
    [chat, projectsController]
  );

  // mac 窗口行（B8 批2）：header 固定全宽（Codex p6a），行 paddingTop 46 下挂侧栏/主列。
  const isMac = useMemo(
    () => typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform),
    []
  );
  // 会话项目/移至项目门控提升（批2：窗口行文件夹图标与 ⋯ 菜单同源 sessionProject，
  // 非侧栏选中项 activeProject — 修正原误用）。
  const threadMenuProjectState = useMemo(() => {
    const sessionId = projection.activeSessionId ?? null;
    const session = sessionId
      ? sessions.find((candidate) => candidate.id === sessionId)
      : undefined;
    if (!session) {
      return {
        sessionProject: undefined,
        moveCandidates: [] as ProjectItem[],
        canRemoveFromProject: false,
      };
    }
    return resolveThreadTitleMoveMenuState(session, projects, taskStatusBySessionId);
  }, [projection.activeSessionId, sessions, projects, taskStatusBySessionId]);

  const threadTitleMenuGroups = useMemo<ThreadHeaderMenuGroupDef[]>(() => {
    const sessionId = projection.activeSessionId ?? null;
    if (!sessionId) return [];
    const lang = settings.language;
    const ti = (key: string) => tLang(lang, `shell.threadHeader.${key}`);
    const kbd = (mac: string, other: string) =>
      typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform)
        ? mac
        : other;
    const copyEntry = (
      id: string,
      label: string,
      enabled: boolean,
      onSelect: () => void,
      accelerator?: string
    ): ThreadHeaderMenuItem => ({
      id,
      label,
      icon: <Copy size={15} />,
      enabled,
      onSelect,
      accelerator,
    });

    // 会话自身的项目 + 移至项目/从项目移除门控（与侧栏同源；非侧栏选中项 — 修正原 activeProject 误用）
    // moveState 提升为 threadMenuProjectState（批2：文件夹图标复用同源解析）
    const session = sessions.find((candidate) => candidate.id === sessionId);
    const { sessionProject, moveCandidates, canRemoveFromProject } = threadMenuProjectState;
    const moveSession = session ?? null;

    const primary: ThreadHeaderMenuItem[] = [
      {
        id: 'view-run-log',
        label: lang === 'zh' ? '查看完整运行日志' : 'View full run log',
        icon: <Clock size={15} />,
        onSelect: onViewRunLog,
      },
      {
        id: 'pin-thread',
        label: ti(activeSessionPinned ? 'simplified.unpin' : 'simplified.pin'),
        icon: activeSessionPinned ? <PinOff size={15} /> : <Pin size={15} />,
        accelerator: kbd('⌥⌘P', 'Ctrl+Alt+P'),
        onSelect: () => void chat.toggleSessionPinned(sessionId),
      },
      {
        id: 'rename-thread',
        label: ti('simplified.rename'),
        icon: <Pencil size={15} />,
        accelerator: kbd('⌥⌘R', 'Ctrl+Alt+R'),
        onSelect: () => setRenameState({ sessionId, currentTitle: activeSessionTitle }),
      },
      {
        id: 'open-side-chat',
        label: ti('openSideChat'),
        icon: <MessageSquare size={15} />,
        accelerator: kbd('⌥⌘S', 'Ctrl+Alt+S'),
        onSelect: () => openSidePanelTab('side-chat'),
      },
    ];
    if (moveSession?.worktreeBindingId) {
      primary.push({
        id: 'merge-worktree-to-base',
        label: lang === 'zh' ? '合并到基线分支' : 'Merge to Base',
        icon: <GitMerge size={15} />,
        onSelect: () => void shipWorktree('merge'),
      });
      primary.push({
        id: 'create-worktree-pr',
        label: lang === 'zh' ? '创建 PR' : 'Create PR',
        icon: <GitPullRequest size={15} />,
        onSelect: () => void shipWorktree('create-pr'),
      });
    }
    if (moveSession != null && moveCandidates.length > 0) {
      primary.push({
        id: 'move-to-project',
        label: ti('moveToProject'),
        icon: <FolderInput size={15} />,
        submenu: moveCandidates.map((project) => ({
          id: `move-to-project:${project.id}`,
          label: project.name,
          icon: <Folder size={15} />,
          onSelect: () => void handleReassignSessionWorkspace(moveSession, project),
        })),
      });
    }
    if (moveSession != null && canRemoveFromProject && sessionProject) {
      primary.push({
        id: 'remove-thread-from-project',
        label: ti('removeFromProject').replace('{projectName}', sessionProject.name),
        icon: <FolderMinus size={15} />,
        onSelect: () => void handleReassignSessionWorkspace(moveSession, null),
      });
    }
    primary.push({
      id: 'archive-thread',
      label: ti('simplified.archive'),
      icon: <Archive size={15} />,
      accelerator: kbd('⇧⌘A', 'Ctrl+Shift+A'),
      onSelect: () => void chat.archiveSession(sessionId),
    });

    const copy: ThreadHeaderMenuItem[] = [];
    if (sessionProject && !session?.worktreeBindingId) {
      copy.push({
        id: 'new-chat-in-worktree',
        label: ti('newChatInWorktree'),
        icon: <MessageSquarePlus size={15} />,
        onSelect: () => void managedWorktrees.createTask(sessionProject),
      });
    }
    copy.push({
      id: 'copy-actions',
      label: ti('copyActions'),
      icon: <Copy size={15} />,
      submenu: [
        copyEntry(
          'copy-working-directory',
          ti('copyWorkingDirectory'),
          Boolean(activeWorkspaceRoot),
          () => void copyText(activeWorkspaceRoot ?? ''),
          kbd('⇧⌘C', 'Ctrl+Shift+C')
        ),
        copyEntry(
          'copy-session-id',
          ti('copySessionId'),
          true,
          () => void copyText(sessionId),
          kbd('⌥⌘C', 'Ctrl+Alt+C')
        ),
        copyEntry(
          'copy-deeplink',
          ti('copyAppLink'),
          true,
          () => void copyText(`oria://threads/${encodeURIComponent(sessionId)}`),
          kbd('⌥⌘L', 'Ctrl+Alt+L')
        ),
        copyEntry(
          'copy-conversation-markdown',
          ti('copyConversationMarkdown'),
          (activeSession?.messages.length ?? 0) > 0,
          () => void copyConversation()
        ),
        copyEntry(
          'copy-title',
          ti('copyTitle'),
          activeSessionTitle.length > 0,
          () => void copyText(activeSessionTitle)
        ),
      ],
    });

    const continuation: ThreadHeaderMenuItem[] = [];
    const forkItems: ThreadHeaderMenuItem[] = [
      {
        id: 'fork-into-local',
        label: ti(session?.worktreeBindingId ? 'forkIntoSameWorktree' : 'forkIntoLocal'),
        icon: session?.worktreeBindingId ? <FolderGit2 size={15} /> : <GitFork size={15} />,
        onSelect: () => void chat.branchSession(sessionId),
      },
    ];
    if (sessionProject && !session?.worktreeBindingId) {
      forkItems.push({
        id: 'fork-into-worktree',
        label: ti('forkIntoWorktree'),
        icon: <FolderGit2 size={15} />,
        onSelect: () => void managedWorktrees.createTask(sessionProject),
      });
    }
    continuation.push({
      id: 'continue-in',
      label: ti('forkActions'),
      icon: <GitBranch size={15} />,
      submenu: forkItems,
    });
    continuation.push({
      id: 'scheduled-task',
      label: ti('addAutomation'),
      icon: <Clock size={15} />,
      onSelect: () => openSettingsCapability('automations'),
    });

    const windowItems: ThreadHeaderMenuItem[] = [
      {
        id: 'open-in-new-window',
        label: ti('openInNewWindow'),
        icon: <ExternalLink size={15} />,
        onSelect: () => void window.electronAPI.openThreadWindow?.(sessionId),
      },
      {
        id: 'export-thread',
        label: ti('exportThread'),
        icon: <Download size={15} />,
        onSelect: () => void chat.exportSession(sessionId),
      },
      {
        id: 'delete-thread',
        label: ti('deleteThread'),
        icon: <Trash2 size={15} />,
        danger: true,
        onSelect: () => {
          const target = sessions.find((candidate) => candidate.id === sessionId);
          if (target?.worktreeBindingId) {
            managedWorktrees.requestDelete(target.id, target.worktreeBindingId);
            return;
          }
          setPendingMenuDeleteSessionId(sessionId);
        },
      },
    ];

    return [
      { id: 'primary', items: primary },
      { id: 'copy', items: copy },
      { id: 'continuation', items: continuation },
      { id: 'window', items: windowItems },
    ];
  }, [
    projection.activeSessionId,
    onViewRunLog,
    activeSessionPinned,
    activeSessionTitle,
    activeWorkspaceRoot,
    activeSession,
    settings.language,
    sessions,
    threadMenuProjectState,
    chat,
    copyConversation,
    managedWorktrees,
    openSettingsCapability,
    setPendingMenuDeleteSessionId,
    handleReassignSessionWorkspace,
    shipWorktree,
    openSidePanelTab,
    setRenameState,
  ]);
  // ⋯ 菜单快捷键（Codex 默认键位；meta 同时匹配 ⌘/Ctrl；无活动会话时 no-op）
  const menuShortcutSessionId = projection.activeSessionId;
  useKeyboardShortcuts([
    {
      key: 'p',
      meta: true,
      alt: true,
      handler: () => {
        if (menuShortcutSessionId) void chat.toggleSessionPinned(menuShortcutSessionId);
      },
      description: tLang(settings.language, 'shell.threadHeader.simplified.pin'),
    },
    {
      key: 'r',
      meta: true,
      alt: true,
      handler: () => {
        if (menuShortcutSessionId) {
          setRenameState({ sessionId: menuShortcutSessionId, currentTitle: activeSessionTitle });
        }
      },
      description: tLang(settings.language, 'shell.threadHeader.simplified.rename'),
    },
    {
      key: 'a',
      meta: true,
      shift: true,
      handler: () => {
        if (menuShortcutSessionId) void chat.archiveSession(menuShortcutSessionId);
      },
      description: tLang(settings.language, 'shell.threadHeader.simplified.archive'),
    },
    {
      key: 'c',
      meta: true,
      alt: true,
      handler: () => {
        if (menuShortcutSessionId) void copyText(menuShortcutSessionId);
      },
      description: tLang(settings.language, 'shell.threadHeader.copySessionId'),
    },
    {
      key: 'l',
      meta: true,
      alt: true,
      handler: () => {
        if (menuShortcutSessionId) {
          void copyText(`oria://threads/${encodeURIComponent(menuShortcutSessionId)}`);
        }
      },
      description: tLang(settings.language, 'shell.threadHeader.copyAppLink'),
    },
    {
      key: 'c',
      meta: true,
      shift: true,
      handler: () => {
        if (activeWorkspaceRoot) void copyText(activeWorkspaceRoot);
      },
      description: tLang(settings.language, 'shell.threadHeader.copyWorkingDirectory'),
    },
  ]);

  return {
    copyConversation,
    copyWorkingDirectory,
    copySessionAsMarkdown,
    threadHeaderActions,
    historyOverlay,
    worktreeMergeToast: mergeNotice && (
      <Toast
        key={mergeNotice.id}
        type="success"
        message={mergeNotice.text}
        onClose={dismissMergeNotice}
      />
    ),
    openThreadHistory: readTimeline && readAnchor ? setHistorySessionId : undefined,
    handleReassignSessionWorkspace,
    isMac,
    threadMenuProjectState,
    threadTitleMenuGroups,
  };
}
