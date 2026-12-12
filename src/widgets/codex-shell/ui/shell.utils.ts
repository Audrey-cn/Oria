import { createElement } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  GitBranch,
  List,
  Loader2,
  Monitor,
  Search,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { AgentRunEvent, RunBlockStatus, RunState } from '../../../entities/run';
import type { RunStatusDigestTone } from '../../../features/run-activity';
import type { AppSettings } from '../../../types';
import { translateRunText } from '../../../entities/run';

export const shellCopy = {
  zh: {
    activeProject: '\u5f53\u524d',
    addAutomation: '\u6dfb\u52a0\u81ea\u52a8\u5316...',
    addProject: '\u6dfb\u52a0\u9879\u76ee\u6587\u4ef6\u5939',
    addWorkspaceChanges: '\u67e5\u770b\u6587\u4ef6\u53d8\u66f4',
    addWorkspaceFiles: '\u9879\u76ee\u6587\u4ef6',
    addWorkspaceItem: '\u6dfb\u52a0\u9762\u677f',
    addWorkspacePreview: '\u6253\u5f00\u7f51\u9875',
    addWorkspaceSideChat: '\u4fa7\u8fb9\u804a\u5929',
    addWorkspaceTerminal: '\u6253\u5f00\u7ec8\u7aef',
    archive: '\u5f52\u6863',
    archiveAllChats: '\u5f52\u6863\u6240\u6709\u804a\u5929',
    archiveChat: '\u5f52\u6863\u5bf9\u8bdd',
    archivedChats: '\u5df2\u5f52\u6863\u5bf9\u8bdd',
    allChats: '\u5168\u90e8\u5bf9\u8bdd',
    agent: '\u4ee3\u7406',
    agents: '\u4ee3\u7406',
    closeAgents: '\u5173\u95ed\u4ee3\u7406',
    automations: '\u81ea\u52a8\u5316',
    activity: '\u4efb\u52a1',
    allActivity: '\u5168\u90e8\u5f85\u5904\u7406',
    runningActivity: '\u8fd0\u884c\u4e2d',
    needsAttentionActivity: '\u9700\u8981\u5904\u7406',
    backToConversations: '\u8fd4\u56de\u5bf9\u8bdd',
    automation: '\u6dfb\u52a0\u81ea\u52a8\u5316',
    byConnection: '\u6309\u8fde\u63a5',
    byProject: '\u6309\u9879\u76ee',
    changes: '\u53d8\u66f4',
    chats: '\u5bf9\u8bdd',
    clearSearch: '\u6e05\u9664\u641c\u7d22',
    close: '\u5173\u95ed',
    closeBottomPanel: '\u5173\u95ed\u5e95\u90e8\u9762\u677f',
    closeRightPanel: '\u5173\u95ed\u53f3\u4fa7\u9762\u677f',
    collapseProject: '\u6298\u53e0\u9879\u76ee',
    context: '\u4e0a\u4e0b\u6587',
    contextItems: '\u9879',
    contextTokens: 'token',
    copy: '\u590d\u5236',
    copyContent: '\u590d\u5236\u5185\u5bb9',
    copyDeeplink: '\u590d\u5236\u94fe\u63a5',
    copyMarkdown: '\u590d\u5236\u4e3a Markdown',
    copyProjectName: '\u590d\u5236\u9879\u76ee\u540d\u79f0',
    copyProjectPath: '\u590d\u5236\u9879\u76ee\u8def\u5f84',
    copySessionId: '\u590d\u5236\u4f1a\u8bdd ID',
    copyThreadId: '\u590d\u5236\u5bf9\u8bdd ID',
    copyTitle: '\u590d\u5236\u6807\u9898',
    copyWorkingDirectory: '\u590d\u5236\u5de5\u4f5c\u76ee\u5f55',
    confirmArchiveChat:
      '\u5f52\u6863\u5bf9\u8bdd\uff1f\u4e4b\u540e\u53ef\u4ee5\u5728\u5df2\u5f52\u6863\u5bf9\u8bdd\u4e2d\u627e\u5230\u3002',
    confirmDeleteChat:
      '\u6c38\u4e45\u5220\u9664\u8fd9\u4e2a\u5bf9\u8bdd\uff1f\u6b64\u64cd\u4f5c\u65e0\u6cd5\u64a4\u9500\u3002',
    confirmArchiveAllChats:
      '\u5f52\u6863\u6240\u6709\u6d3b\u8dc3\u804a\u5929\uff1f\u4e4b\u540e\u53ef\u4ee5\u5728\u5df2\u5f52\u6863\u5bf9\u8bdd\u4e2d\u627e\u5230\u3002',
    delete: '\u5220\u9664',
    deleteChat: '\u5220\u9664\u5bf9\u8bdd',
    deleteProject: '\u79fb\u9664\u9879\u76ee',
    editAutomation: '\u7f16\u8f91\u81ea\u52a8\u5316...',
    empty: '\u6682\u65e0\u5bf9\u8bdd',
    expandProject: '\u5c55\u5f00\u9879\u76ee',
    exportThread: '\u5bfc\u51fa\u5bf9\u8bdd',
    forkAction: '\u5206\u53c9',
    forkAllMessages: '\u5206\u53c9\u5168\u90e8\u6d88\u606f',
    forkConfirmButton: '\u786e\u8ba4\u5206\u53c9',
    forkFromMessage: '\u4ece\u6b64\u6d88\u606f\u5206\u53c9',
    forkThread: '\u5206\u53c9\u5bf9\u8bdd',
    files: '\u6587\u4ef6',
    duplicateThread: '\u521b\u5efa\u5bf9\u8bdd\u526f\u672c',
    duplicateWorktreeUnavailable: 'Worktree 任务不能直接复制',
    help: '\u5e2e\u52a9',
    highlights: '\u5173\u952e\u66f4\u65b0',
    /* B8 \u62792 R1\uff08Codex app.sidebar.* \u9010\u5b57\uff09\uff1a\u9876\u884c\u4fa7\u680f\u6298\u53e0\u6309\u94ae aria/tooltip\uff08\u5951\u7ea6 \u00a75\uff09\u3002 */
    hideSidebar: '\u9690\u85cf\u8fb9\u680f',
    showSidebar: '\u663e\u793a\u8fb9\u680f',
    toggleSidebar: '\u5207\u6362\u8fb9\u680f',
    idle: '\u6682\u65e0\u8fd0\u884c\u8fdb\u5ea6',
    idleDesc: '\u4efb\u52a1\u5f00\u59cb\u540e\u4f1a\u663e\u793a\u5173\u952e\u8fdb\u5ea6\u3002',
    live: '\u5b9e\u65f6',
    localWorkspace: '\u672c\u5730\u9879\u76ee',
    markUnread: '\u6807\u8bb0\u4e3a\u672a\u8bfb',
    manageConversations: '\u7ba1\u7406\u5bf9\u8bdd',
    currentAgent: '\u5f53\u524d\u4ee3\u7406',
    agentId: '\u4ee3\u7406 ID',
    defaultAgent: '\u9ed8\u8ba4',
    moreHidden: '\u6761\u5df2\u6298\u53e0',
    move: '\u79fb\u52a8',
    moveToProject: '\u79fb到项目',
    moveToRecent: '\u79fb到最近',
    shareThread: '\u5206\u4eab',
    createSection: '\u65b0\u5efa\u5206\u533a…',
    copyLabel: '\u590d\u5236',
    newChatInWorkspace: '\u5728\u6b64\u9879\u76ee\u4e2d\u65b0\u5efa\u5bf9\u8bdd',
    newTaskInWorktree: '在新 Worktree 中创建任务',
    automationsNav: '\u81ea\u52a8\u5316',
    // R1 \u6587\u6848\uff08Codex sidebarElectron.newThread\uff09\uff1a\u65b0\u5bf9\u8bdd / New chat\u3002
    newThread: '\u65b0\u5bf9\u8bdd',
    newWorkspacePreview: '\u65b0\u5efa\u7f51\u9875',
    newWorkspaceTerminal: '\u65b0\u5efa\u7ec8\u7aef',
    workspaceMenuCreate: '\u521b\u5efa',
    workspaceMenuOpen: '\u6253\u5f00',
    newWindow: '\u5728\u65b0\u7a97\u53e3\u6253\u5f00',
    noProject: '\u65e0\u9879\u76ee\u5bf9\u8bdd',
    noProjects: '\u6682\u65e0\u9879\u76ee',
    projectsLoading: '\u6b63\u5728\u52a0\u8f7d\u9879\u76ee',
    projectsLoadError: '\u9879\u76ee\u52a0\u8f7d\u5931\u8d25',
    retry: '\u91cd\u8bd5',
    showMore: '\u663e\u793a\u66f4\u591a',
    noConnections: '\u6682\u65e0\u8fdc\u7a0b\u8fde\u63a5',
    noConnectionsDesc: '\u8fdc\u7a0b\u8fde\u63a5\u529f\u80fd\u5373\u5c06\u63a8\u51fa',
    noResults: '\u6ca1\u6709\u5339\u914d\u7684\u5bf9\u8bdd',
    noSidebarActivity: '\u6682\u65e0\u6d3b\u52a8',
    noRunningActivity: '\u6682\u65e0\u8fd0\u884c\u4e2d\u7684\u6d3b\u52a8',
    noAttentionActivity: '\u6682\u65e0\u9700\u8981\u5904\u7406\u7684\u6d3b\u52a8',
    // R2: zh values transcribed from Codex v26.818.41509 zh-CN-BQr_ouOR.js
    // (sidebarElectron.priorityThreads.filterByPriority / .needsAttention / .turnOffPriorityFilter / .options / sidebarElectron.search)
    viewActivity: '\u67e5\u770b\u6d3b\u52a8',
    viewActivityNeedsAttention: '\u67e5\u770b\u6d3b\u52a8\uff0c\u9700\u8981\u5173\u6ce8',
    turnOffActivityView: '\u5173\u95ed\u6d3b\u52a8\u89c6\u56fe',
    activityViewOptions: '\u6d3b\u52a8\u89c6\u56fe\u9009\u9879',
    searchButton: '\u641c\u7d22',
    // R2: codex.commandMenu.* (batch-2 contract \u00a71.1) \u2014 zh values transcribed verbatim from zh-CN-BQr_ouOR.js
    commandMenuTitle: '\u547d\u4ee4\u83dc\u5355',
    commandMenuDescription:
      '\u641c\u7d22\u547d\u4ee4\u548c\u8fc7\u5f80\u5bf9\u8bdd\u8bb0\u5f55\u3002',
    chatSearchPlaceholder: '\u641c\u7d22\u804a\u5929',
    unifiedSearchPlaceholder: '\u641c\u7d22\u804a\u5929\u6216\u8fd0\u884c\u547d\u4ee4',
    conversationsGroup: '对话',
    projectsGroup: '项目',
    chatResultsGroup: '\u804a\u5929',
    pinnedThreadsGroup: '\u5df2\u7f6e\u9876\u804a\u5929',
    recentThreadsGroup: '\u6700\u8fd1\u804a\u5929',
    untitledThread: '\u672a\u547d\u540d\u804a\u5929',
    chatSearchNoResults: '\u65e0\u5339\u914d\u9879',
    noChatsEmptyState: '\u521b\u5efa\u804a\u5929\u5373\u53ef\u5f00\u59cb\uff01',
    createChat: '\u521b\u5efa\u804a\u5929',
    suggestedGroup: '\u5feb\u6377\u64cd\u4f5c',
    recentThreadSelectionAnnouncement:
      '{title}\uff0c\u7b2c {position} \u9879\uff0c\u5171 {count} \u9879',
    noStatusHighlights:
      '\u4efb\u52a1\u5f00\u59cb\u540e\uff0c\u8fd9\u91cc\u4f1a\u4fdd\u7559\u5173\u952e\u8fdb\u5ea6\u3002',
    noThreads: '\u6682\u65e0\u5bf9\u8bdd',
    noThreadsDesc: '\u5f00\u59cb\u4e00\u6b21\u65b0\u5bf9\u8bdd\u6765\u7ee7\u7eed\u3002',
    overview: '\u6982\u89c8',
    openBottomPanel: '\u6253\u5f00\u5e95\u90e8\u9762\u677f',
    openFiles: '\u6253\u5f00\u6587\u4ef6',
    openNewWindow: '\u5728\u65b0\u7a97\u53e3\u4e2d\u6253\u5f00',
    openWith: '\u6253\u5f00\u65b9\u5f0f',
    finder: 'Finder',
    project: '\u9879\u76ee',
    section: '\u5206\u533a',
    openProjectFiles: '\u6253\u5f00\u9879\u76ee\u6587\u4ef6',
    openWorkspaceTerminal: '\u5728\u6b64\u5904\u6253\u5f00\u7ec8\u7aef',
    openRightPanel: '\u6253\u5f00\u53f3\u4fa7\u9762\u677f',
    outcome: '\u7ed3\u679c',
    pause: '\u6682\u505c',
    pin: '\u7f6e\u9876',
    plugins: '\u6269\u5c55\u4e2d\u5fc3',
    sidebarNavigation: '\u4fa7\u680f\u5bfc\u822a',
    preview: '\u7f51\u9875',
    projectActions: '\u9879\u76ee\u64cd\u4f5c',
    ready: '\u5c31\u7eea',
    rename: '\u91cd\u547d\u540d',
    renameChat: '\u91cd\u547d\u540d\u5bf9\u8bdd',
    renameProject: '\u91cd\u547d\u540d\u9879\u76ee',
    removeProject: '\u79fb\u9664\u9879\u76ee',
    resume: '\u7ee7\u7eed',
    resizePanel:
      '\u62d6\u52a8\u8c03\u6574\u9762\u677f\u5927\u5c0f\uff0c\u53cc\u51fb\u6062\u590d\u9ed8\u8ba4\u5c3a\u5bf8',
    running: '\u6b63\u5728\u6267\u884c',
    complete: '\u5df2\u5b8c\u6210',
    search: '\u641c\u7d22\u5bf9\u8bdd',
    setCurrentAgent: '\u8bbe\u4e3a\u5f53\u524d\u4ee3\u7406',
    selectAllConversations: '\u5168\u9009',
    selectConversation: '\u9009\u62e9\u5bf9\u8bdd',
    selectedConversations: '\u5df2\u9009',
    selectFolder: '\u9009\u62e9\u6587\u4ef6\u5939',
    settings: '\u8bbe\u7f6e',
    sideChat: '\u4fa7\u8fb9\u804a\u5929',
    skills: '\u6280\u80fd',
    sourceDescription: '\u63cf\u8ff0',
    sourceMessage: '\u6d88\u606f',
    sourceTitle: '\u6807\u9898',
    terminal: '\u7ec8\u7aef',
    threadActions: '\u5bf9\u8bdd\u64cd\u4f5c',
    clearConversationSelection: '\u6e05\u9664',
    archiveSelectedConversations: '\u5f52\u6863',
    finishManagingConversations: '\u5b8c\u6210',
    titleMenu: '\u6807\u9898\u83dc\u5355',
    titleSort: '\u6807\u9898',
    tool: '\u5de5\u5177',
    trouble: '\u9700\u8981\u5904\u7406',
    unpin: '\u53d6\u6d88\u7f6e\u9876',
    unavailableAgent: '\u4e0d\u53ef\u7528\u4ee3\u7406',
    useExistingFolder: '\u9009\u62e9\u672c\u5730\u9879\u76ee\u6587\u4ef6\u5939',
    connections: '\u8fde\u63a5',
    chronologicalList: '\u65f6\u95f4\u987a\u5e8f',
    created: '\u521b\u5efa\u65f6\u95f4',
    organizeSidebar: '\u6574\u7406\u4fa7\u8fb9\u680f',
    recentProjects: '\u6700\u8fd1\u9879\u76ee',
    sortBy: '\u6392\u5e8f\u6761\u4ef6',
    startFromScratch: '\u65b0\u5efa\u9879\u76ee\u6587\u4ef6\u5939',
    updated: '\u6700\u8fd1\u66f4\u65b0',
    waiting: '\u7b49\u5f85\u786e\u8ba4',
    workspace: '\u5de5\u4f5c\u9762\u677f',
    workspaceActions: '\u4fa7\u680f\u663e\u793a\u9009\u9879',
    appearanceLanguage: '外观和语言',
    cancelAction: '取消',
    clearGoal: '清除目标',
    completeGoal: '完成',
    copied: '已复制',
    dragResizeHint: '拖拽调整宽度（双击重置）',
    editAction: '编辑',
    goalLabel: '目标',
    goalObjectivePrompt: '目标内容',
    guardianStrictTitle: '守护模式: 严格',
    helpAbout: '帮助与关于',
    hideProgress: '收起进度',
    messagePlaceholder: '输入消息...',
    noActivity: '暂无运行记录',
    noActivityDesc: '任务开始后，这里会保留关键步骤。',
    pathLabel: '路径',
    sendAction: '发送',
    setGoal: '设置目标',
    stepLabel: '步骤',
    strictLabel: '严格',
    timeNow: '刚刚',
    timeMinuteSuffix: '分',
    timeHourSuffix: '小时',
    timeYesterday: '昨天',
    tokenBudgetPrompt: 'Token 预算（可留空）',
    truncated: '已截断',
  },
  en: {
    activeProject: 'Active',
    addAutomation: 'Add automation...',
    addProject: 'Add project folder',
    addWorkspaceChanges: 'View file changes',
    addWorkspaceFiles: 'Project files',
    addWorkspaceItem: 'Add panel',
    addWorkspacePreview: 'Open webpage',
    addWorkspaceSideChat: 'Side chat',
    addWorkspaceTerminal: 'Open terminal',
    archive: 'Archive',
    archiveAllChats: 'Archive all chats',
    archiveChat: 'Archive thread',
    archivedChats: 'Archived chats',
    allChats: 'All chats',
    agent: 'Agent',
    agents: 'Agents',
    closeAgents: 'Close Agents',
    automations: 'Automations',
    activity: 'Tasks',
    allActivity: 'All pending',
    runningActivity: 'Running',
    needsAttentionActivity: 'Needs attention',
    backToConversations: 'Back to conversations',
    automation: 'Add automation',
    byConnection: 'By connection',
    byProject: 'By project',
    changes: 'Changes',
    chats: 'Threads',
    clearSearch: 'Clear search',
    close: 'Close',
    closeBottomPanel: 'Close bottom panel',
    closeRightPanel: 'Close right panel',
    collapseProject: 'Collapse project',
    context: 'Context',
    contextItems: 'items',
    contextTokens: 'tokens',
    copy: 'Copy',
    copyContent: 'Copy content',
    copyDeeplink: 'Copy deeplink',
    copyMarkdown: 'Copy as Markdown',
    copyProjectName: 'Copy project name',
    copyProjectPath: 'Copy project path',
    copySessionId: 'Copy session ID',
    copyThreadId: 'Copy thread ID',
    copyTitle: 'Copy title',
    copyWorkingDirectory: 'Copy working directory',
    confirmArchiveChat: 'Archive thread? You can find it later in archived chats.',
    confirmDeleteChat: 'Permanently delete this thread? This action cannot be undone.',
    confirmArchiveAllChats: 'Archive all active chats? You can find them later in archived chats.',
    delete: 'Delete',
    deleteChat: 'Delete thread',
    deleteProject: 'Remove project',
    editAutomation: 'Edit automation...',
    empty: 'No threads',
    expandProject: 'Expand project',
    exportThread: 'Export thread',
    forkAction: 'Fork',
    forkAllMessages: 'Fork all messages',
    forkConfirmButton: 'Confirm fork',
    forkFromMessage: 'Fork from this message',
    forkThread: 'Fork thread',
    files: 'Files',
    duplicateThread: 'Duplicate thread',
    duplicateWorktreeUnavailable: 'Worktree tasks cannot be duplicated',
    help: 'Help',
    highlights: 'Key updates',
    /* B8 batch-2 R1 (Codex app.sidebar.* verbatim): header row sidebar toggle aria/tooltip. */
    hideSidebar: 'Hide sidebar',
    showSidebar: 'Show sidebar',
    toggleSidebar: 'Toggle sidebar',
    idle: 'No active progress',
    idleDesc: 'Key progress appears here when a task starts.',
    live: 'Live',
    localWorkspace: 'Local project',
    markUnread: 'Mark as unread',
    manageConversations: 'Manage conversations',
    currentAgent: 'Current Agent',
    agentId: 'Agent ID',
    defaultAgent: 'Default',
    moreHidden: 'more hidden',
    move: 'Move',
    newChatInWorkspace: 'New chat in this project',
    newTaskInWorktree: 'New task in worktree',
    automationsNav: 'Automations',
    newThread: 'New chat',
    newWorkspacePreview: 'New webpage',
    newWorkspaceTerminal: 'New terminal',
    workspaceMenuCreate: 'Create',
    workspaceMenuOpen: 'Open',
    newWindow: 'Open in new window',
    noProject: 'Projectless chat',
    noProjects: 'No projects',
    projectsLoading: 'Loading projects',
    projectsLoadError: 'Projects could not be loaded',
    retry: 'Retry',
    showMore: 'Show more',
    noConnections: 'No remote connections',
    noConnectionsDesc: 'Remote connections coming soon',
    noResults: 'No matching threads',
    noSidebarActivity: 'No activity yet',
    noRunningActivity: 'No running activity',
    noAttentionActivity: 'No activity needs attention',
    viewActivity: 'View activity',
    viewActivityNeedsAttention: 'View activity, needs attention',
    turnOffActivityView: 'Turn off activity view',
    activityViewOptions: 'Activity view options',
    searchButton: 'Search',
    // R2: codex.commandMenu.* (batch-2 contract §1.1) — en defaultMessage transcribed from app-initial-DwVrCWuo.js
    commandMenuTitle: 'Command menu',
    commandMenuDescription: 'Search commands and past chats.',
    chatSearchPlaceholder: 'Search chats',
    unifiedSearchPlaceholder: 'Search chats or run a command',
    conversationsGroup: 'Conversations',
    projectsGroup: 'Projects',
    chatResultsGroup: 'Chats',
    pinnedThreadsGroup: 'Pinned chats',
    recentThreadsGroup: 'Recent chats',
    untitledThread: 'Untitled chat',
    chatSearchNoResults: 'No matches',
    noChatsEmptyState: 'Create a chat to get started!',
    createChat: 'Create chat',
    suggestedGroup: 'Quick actions',
    recentThreadSelectionAnnouncement: '{title}, {position} of {count}',
    noStatusHighlights: 'Key progress appears here when a task starts.',
    noThreads: 'No threads yet',
    noThreadsDesc: 'Start a new thread to continue.',
    overview: 'Overview',
    openBottomPanel: 'Open bottom panel',
    openFiles: 'Open files',
    openNewWindow: 'Open in new window',
    openWith: 'Open with',
    finder: 'Finder',
    project: 'Project',
    section: 'Section',
    openProjectFiles: 'Open project files',
    openWorkspaceTerminal: 'Open terminal here',
    openRightPanel: 'Open right panel',
    outcome: 'Outcome',
    pause: 'Pause',
    pin: 'Pin',
    plugins: 'Extensions',
    sidebarNavigation: 'Sidebar navigation',
    preview: 'Webpage',
    moveToProject: 'Move to project',
    moveToRecent: 'Move to Recent',
    shareThread: 'Share',
    createSection: 'New section…',
    copyLabel: 'Copy',
    projectActions: 'Project actions',
    ready: 'Ready',
    rename: 'Rename',
    renameChat: 'Rename thread',
    renameProject: 'Rename project',
    removeProject: 'Remove project',
    resume: 'Resume',
    resizePanel: 'Drag to resize panel, double-click to reset',
    running: 'Running',
    complete: 'Complete',
    search: 'Search threads',
    setCurrentAgent: 'Set current Agent',
    selectAllConversations: 'Select all',
    selectConversation: 'Select conversation',
    selectedConversations: 'Selected',
    selectFolder: 'Select folder',
    settings: 'Settings',
    sideChat: 'Side chat',
    skills: 'Skills',
    sourceDescription: 'Description',
    sourceMessage: 'Message',
    sourceTitle: 'Title',
    terminal: 'Terminal',
    threadActions: 'Thread actions',
    clearConversationSelection: 'Clear',
    archiveSelectedConversations: 'Archive',
    finishManagingConversations: 'Done',
    titleMenu: 'Title menu',
    titleSort: 'Title',
    tool: 'Tool',
    trouble: 'Needs attention',
    unpin: 'Unpin',
    unavailableAgent: 'Unavailable Agent',
    useExistingFolder: 'Choose local project folder',
    connections: 'Connections',
    chronologicalList: 'Chronological list',
    created: 'Created',
    organizeSidebar: 'Organize sidebar',
    recentProjects: 'Recent projects',
    sortBy: 'Sort by',
    startFromScratch: 'New project folder',
    updated: 'Updated',
    waiting: 'Waiting for approval',
    workspace: 'Work panel',
    workspaceActions: 'Sidebar display options',
    appearanceLanguage: 'Appearance & language',
    cancelAction: 'Cancel',
    clearGoal: 'Clear goal',
    completeGoal: 'Complete',
    copied: 'Copied',
    dragResizeHint: 'Drag to resize (double-click to reset)',
    editAction: 'Edit',
    goalLabel: 'Goal',
    goalObjectivePrompt: 'Goal objective',
    guardianStrictTitle: 'Guardian: Strict',
    helpAbout: 'Help & About',
    hideProgress: 'Hide progress',
    messagePlaceholder: 'Message...',
    noActivity: 'No activity yet',
    noActivityDesc: 'Key steps appear here after a task starts.',
    pathLabel: 'Path',
    sendAction: 'Send',
    setGoal: 'Set goal',
    stepLabel: 'Step',
    strictLabel: 'Strict',
    timeNow: 'now',
    timeMinuteSuffix: 'm',
    timeHourSuffix: 'h',
    timeYesterday: 'yday',
    tokenBudgetPrompt: 'Token budget (optional)',
    truncated: 'truncated',
  },
};

type VisualStatus =
  RunBlockStatus | RunState['status'] | AgentRunEvent['status'] | RunStatusDigestTone;

export function statusTone(status: VisualStatus) {
  if (status === 'running') return 'border-border-subtle bg-control/35 text-text-300';
  if (status === 'waiting') return 'border-border-subtle bg-control/35 text-text-300';
  if (status === 'error') return 'border-danger/30 bg-danger/10 text-danger';
  if (status === 'complete') return 'border-success/30 bg-success/10 text-success';
  return 'border-border-subtle bg-control text-text-500';
}

export function statusDot(status: VisualStatus) {
  if (status === 'running') return 'bg-warning/70';
  if (status === 'waiting') return 'bg-warning/70';
  if (status === 'error') return 'bg-danger ring-1 ring-danger/20';
  if (status === 'complete') return 'bg-success ring-1 ring-success/20';
  return 'bg-text-500';
}

export function statusIcon(status: VisualStatus) {
  if (status === 'running') return createElement(Loader2, { size: 14, className: 'animate-spin' });
  if (status === 'waiting') return createElement(AlertCircle, { size: 14 });
  if (status === 'error') return createElement(XCircle, { size: 14 });
  if (status === 'complete') return createElement(CheckCircle2, { size: 14 });
  return createElement(Circle, { size: 14 });
}

export function compactSummary(value?: string) {
  if (!value) return '';
  return value.replace(/\s+/g, ' ').trim();
}

export function agentStatusDot(status: 'configured' | 'preview' | 'error') {
  if (status === 'configured') return 'bg-success';
  if (status === 'preview') return 'bg-warning';
  return 'bg-danger';
}

export function actionButtonClass(selected: boolean) {
  return selected
    ? 'bg-control-active/70 text-text-200'
    : 'bg-transparent text-text-400 hover:bg-control-hover hover:text-text-100 active:bg-control-active/70';
}

export type ActivityStatus = 'idle' | 'running' | 'waiting' | 'complete' | 'error';
type ActivityLabelCopy = Pick<
  typeof shellCopy.en,
  'running' | 'waiting' | 'complete' | 'trouble' | 'idle'
>;

export function activityButtonClass(isOpen: boolean, status: ActivityStatus) {
  if (isOpen) return 'bg-control-active/70 text-text-200';
  if (status === 'running')
    return 'bg-control/45 text-text-300 hover:bg-control-hover hover:text-text-100';
  if (status === 'waiting')
    return 'bg-control/45 text-text-300 hover:bg-control-hover hover:text-text-100';
  if (status === 'error') return 'bg-danger/10 text-danger hover:bg-danger/15';
  if (status === 'complete')
    return 'bg-transparent text-text-400 hover:bg-control-hover hover:text-text-100';
  return 'bg-transparent text-text-400 hover:bg-control-hover hover:text-text-100 active:bg-control-active';
}

export function activityBadgeClass(status: ActivityStatus) {
  if (status === 'running') return 'bg-warning/70';
  if (status === 'waiting') return 'bg-warning/70';
  if (status === 'error') return 'bg-danger';
  if (status === 'complete') return 'bg-success';
  return 'bg-accent-brand';
}

export function activityLabel(status: ActivityStatus, count: number, t: ActivityLabelCopy) {
  if (status === 'running') return count > 1 ? `${t.running} (${count})` : t.running;
  if (status === 'waiting') return t.waiting;
  if (status === 'complete') return count > 1 ? `${t.complete} (${count})` : t.complete;
  if (status === 'error') return count > 1 ? `${t.trouble} (${count})` : t.trouble;
  return t.idle;
}

const digestText = {
  zh: {
    'narrative.complete': '\u4efb\u52a1\u5df2\u5b8c\u6210',
    'narrative.error': '\u4efb\u52a1\u9700\u8981\u5904\u7406',
    'narrative.idle': '\u6682\u65e0\u8fd0\u884c\u8fdb\u5ea6',
    'narrative.inspect': '\u5df2\u68c0\u67e5\u4e0a\u4e0b\u6587',
    'narrative.edit': '\u5df2\u4fee\u6539\u6587\u4ef6',
    'narrative.preview': '\u5df2\u68c0\u67e5\u9884\u89c8',
    'narrative.tool': '\u5df2\u8c03\u7528\u5de5\u5177',
    'approval.waiting': '\u7b49\u5f85\u786e\u8ba4',
    'approval.summary': '\u8bf7\u5148\u786e\u8ba4\u8fd9\u6b21\u5de5\u5177\u8c03\u7528\u3002',
  },
  en: {
    'narrative.complete': 'Task complete',
    'narrative.error': 'Task needs attention',
    'narrative.idle': 'No active progress',
    'narrative.inspect': 'Inspected context',
    'narrative.edit': 'Edited files',
    'narrative.preview': 'Checked preview',
    'narrative.tool': 'Ran tools',
    'approval.waiting': 'Waiting for approval',
    'approval.summary': 'Confirm this tool call before the run continues.',
  },
};

export function digestDisplayText(
  key: string | undefined,
  fallback: string | undefined,
  language: AppSettings['language']
) {
  const dictionary = digestText[language === 'zh' ? 'zh' : 'en'] as Record<string, string>;
  if (key && dictionary[key]) return dictionary[key];
  return translateRunText(key, fallback, language);
}

type DigestDisplayItem = {
  kind?: string;
  status?: string;
  metric?: string;
  diffSummary?: {
    additions: number;
    deletions: number;
    hasChanges: boolean;
  };
  count?: number;
};

export function digestItemIcon(item: DigestDisplayItem) {
  if (item.kind === 'attention' || item.status === 'error')
    return createElement(AlertCircle, { size: 13 });
  if (item.kind === 'approval') return createElement(AlertCircle, { size: 13 });
  if (item.kind === 'changes' || item.kind === 'edit')
    return createElement(GitBranch, { size: 13 });
  if (item.kind === 'command') return createElement(Terminal, { size: 13 });
  if (item.kind === 'preview') return createElement(Monitor, { size: 13 });
  if (item.kind === 'plan') return createElement(List, { size: 13 });
  if (item.kind === 'inspect') return createElement(Search, { size: 13 });
  if (item.kind === 'outcome' || item.kind === 'summary')
    return createElement(CheckCircle2, { size: 13 });
  if (item.status === 'running')
    return createElement(Loader2, { size: 13, className: 'animate-spin' });
  return createElement(Circle, { size: 13 });
}

export function digestItemMetric(item: DigestDisplayItem) {
  if (item.metric) return item.metric;
  if (item.diffSummary?.hasChanges) {
    return `+${item.diffSummary.additions}/-${item.diffSummary.deletions}`;
  }
  if (item.count && item.count > 1) return String(item.count);
  return undefined;
}

export function sessionPreview(session: {
  description?: string;
  messages?: Array<{ content: string }>;
}) {
  return session.description || session.messages?.[0]?.content || '';
}

export function formatThreadUpdatedAt(
  value: Date | string | number | undefined,
  _language?: AppSettings['language']
) {
  if (!value) return '';
  const timestamp = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return '';

  const now = Date.now();
  const diff = Math.max(0, now - timestamp);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const week = 7 * day;
  const month = 30 * day;
  const year = 365 * day;

  if (diff < hour) return `${Math.max(1, Math.floor(diff / minute))}m`;
  if (diff < day) return `${Math.floor(diff / hour)}h`;
  if (diff < week) return `${Math.floor(diff / day)}d`;
  if (diff < month) return `${Math.floor(diff / week)}w`;
  if (diff < year) return `${Math.floor(diff / month)}mo`;
  return `${Math.floor(diff / year)}y`;
}
