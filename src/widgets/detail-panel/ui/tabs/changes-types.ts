import type { AgentRunEvent } from '../../../../entities/run';

export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';

export type ChangeReviewStatus = 'pending' | 'accepted' | 'reverted';

export interface ChangedFileItem {
  kind: ChangeKind;
  filePath: string;
  raw: string;
  additions?: number;
  deletions?: number;
  status: ChangeReviewStatus;
}

export type ConfirmRevertState =
  { kind: 'file'; filePath: string } | { kind: 'all'; filePaths: string[] };

export interface ReviewFinding {
  id: string;
  filePath: string;
  checker: string;
  severity: string;
  title: string;
  description: string;
  suggestion?: string;
  status: string;
  lineStart?: number;
  lineEnd?: number;
}

export const changesTabCopy = {
  zh: {
    changesDesc: '暂无文件变更。让 Agent 执行任务后，文件 diff、接受和回退控制会在这里显示。',
    emptyTitle: '暂无文件变更',
    reviewTitle: '审查变更',
    changesSummary: '变更概览',
    changedFiles: '个文件',
    added: '新增',
    modified: '修改',
    deleted: '删除',
    renamed: '重命名',
    untracked: '未跟踪',
    noDiffSelected: '选择一个变更文件查看详情。',
    diffUnavailable: '当前环境无法读取 diff 详情。',
    diffSourceGit: 'Git diff',
    diffSourcePreview: '文件预览',
    pending: '待接入',
    reviewQueue: '审查队列',
    remaining: '待处理',
    previousFile: '上一个文件',
    nextFile: '下一个文件',
    openFile: '打开',
    copyPath: '复制路径',
    copiedPath: '已复制路径',
    acceptFile: '保留',
    revertFile: '回退',
    discardFile: '放弃更改',
    discarded: '已放弃文件更改。',
    discardConfirm: '放弃此文件所有未提交的更改？此操作无法撤销。',
    refresh: '刷新变更',
    commitPush: '提交与推送',
    revertConfirm: '确定要回退这个文件的变更吗？',
    acceptAll: '全部接受',
    revertAll: '全部回退',
    revertAllConfirm: '确定要回退所有变更吗？',
    actionUnavailable: '当前环境无法执行此操作。',
    live: '实时',
    accepted: '已接受',
    reverted: '已回退',
    hunkAccepted: '已接受此变更块',
    hunkReverted: '已回退此变更块',
    autoSkip: '无需手动处理',
    localOnly: '仅本地审查',
    searchDiff: '搜索 diff...',
    treeView: '目录树',
    listView: '列表',
    stageFile: '暂存到 git',
    unstageFile: '取消暂存',
    staged: '已暂存',
    scopeCurrent: '本轮',
    scopeAll: '全部',
    codeReviewTitle: '代码审查',
    codeReviewHeading: '代码审查',
    reviewFailed: '审查失败',
    codeReviewWholeProject: '全项目',
    codeReviewStagedOnly: '仅已暂存',
    codeReviewChooseStaged: (count: number) => `审查已暂存的 ${count} 个文件`,
    codeReviewChooseProject: (count: number) => `审查全项目 ${count} 个文件`,
    codeReviewPreviewTitle: '确认审查范围',
    codeReviewRecipient: '接收方',
    codeReviewFiles: '文件',
    codeReviewOmitted: '略过',
    codeReviewPartial: '材料不完整，部分文件未纳入审查。',
    codeReviewFullSet: '完整审查上述文件。',
    codeReviewConfirmStaged: (count: number) => `发送并审查 ${count} 个已暂存文件`,
    codeReviewConfirmProject: (count: number) => `发送并审查全项目 ${count} 个文件`,
    codeReviewCancel: '取消',
    codeReviewSnapshotStale: '审查清单已变化，请重新查看范围。',
    codeReviewUnknownRound: '可靠本轮归属不可用，按全项目范围审查。',
    codeReviewPreviewUnavailable: '无法预览审查范围。',
    codeReviewNoStaged: '没有已暂存的文件。',
    codeReviewNoChanges: '没有可审查的变更。',
    fixing: '修复中',
    fixed: '已修复',
    ignore: '忽略',
  },
  en: {
    changesDesc:
      'No file changes yet. When the Agent modifies files, diffs, accept, and revert controls will appear here.',
    emptyTitle: 'No file changes yet',
    reviewTitle: 'Review changes',
    changesSummary: 'Change summary',
    changedFiles: 'files',
    added: 'Added',
    modified: 'Modified',
    deleted: 'Deleted',
    renamed: 'Renamed',
    untracked: 'Untracked',
    noDiffSelected: 'Select a changed file to inspect details.',
    diffUnavailable: 'Diff details are unavailable in this environment.',
    diffSourceGit: 'Git diff',
    diffSourcePreview: 'File preview',
    pending: 'Pending',
    reviewQueue: 'Review queue',
    remaining: 'remaining',
    previousFile: 'Previous file',
    nextFile: 'Next file',
    openFile: 'Open',
    copyPath: 'Copy path',
    copiedPath: 'Path copied',
    acceptFile: 'Keep',
    revertFile: 'Revert',
    discardFile: 'Discard',
    discarded: 'File changes discarded.',
    discardConfirm: 'Discard all uncommitted changes in this file? This cannot be undone.',
    refresh: 'Refresh changes',
    commitPush: 'Commit & Push',
    revertConfirm: 'Revert this file change?',
    acceptAll: 'Accept All',
    revertAll: 'Revert All',
    revertAllConfirm: 'Revert all changes?',
    actionUnavailable: 'This action is unavailable in the current environment.',
    live: 'Live',
    accepted: 'Accepted',
    reverted: 'Reverted',
    hunkAccepted: 'Hunk accepted',
    hunkReverted: 'Hunk reverted',
    autoSkip: 'No manual action needed',
    localOnly: 'Local review only',
    searchDiff: 'Search diff...',
    treeView: 'Tree',
    listView: 'List',
    stageFile: 'Stage in git',
    unstageFile: 'Unstage',
    staged: 'Staged',
    scopeCurrent: 'Current',
    scopeAll: 'All',
    codeReviewTitle: 'Code review',
    codeReviewHeading: 'Code Review',
    reviewFailed: 'Review failed',
    codeReviewWholeProject: 'Whole project',
    codeReviewStagedOnly: 'Staged only',
    codeReviewChooseStaged: (count: number) =>
      `Review ${count} staged file${count === 1 ? '' : 's'}`,
    codeReviewChooseProject: (count: number) =>
      `Review all ${count} project file${count === 1 ? '' : 's'}`,
    codeReviewPreviewTitle: 'Confirm review scope',
    codeReviewRecipient: 'Recipient',
    codeReviewFiles: 'Files',
    codeReviewOmitted: 'Omitted',
    codeReviewPartial: 'Evidence is incomplete; some files were left out of the review.',
    codeReviewFullSet: 'The full set of files above will be reviewed.',
    codeReviewConfirmStaged: (count: number) =>
      `Send and review ${count} staged file${count === 1 ? '' : 's'}`,
    codeReviewConfirmProject: (count: number) =>
      `Send and review all ${count} project file${count === 1 ? '' : 's'}`,
    codeReviewCancel: 'Cancel',
    codeReviewSnapshotStale: 'The review list changed. Check the scope again.',
    codeReviewUnknownRound:
      'Reliable latest-turn attribution is unavailable; reviewing the whole project.',
    codeReviewPreviewUnavailable: 'Review scope preview unavailable.',
    codeReviewNoStaged: 'No staged files.',
    codeReviewNoChanges: 'No changes to review.',
    fixing: 'Fixing',
    fixed: 'Fixed',
    ignore: 'Ignore',
  },
} as const;

export type ChangesTabCopy = {
  [K in keyof (typeof changesTabCopy)['zh']]: (typeof changesTabCopy)['zh'][K] extends (
    ...args: never[]
  ) => string
    ? (typeof changesTabCopy)['zh'][K]
    : string;
};

export function parseChangedFileLine(line: string): ChangedFileItem | null {
  const match = /^(added|modified|deleted|renamed|untracked):\s+(.+)$/.exec(line.trim());
  if (!match) return null;
  const pathWithStats = match[2].trim();
  const stats = /^(.*?)(?:\s+\(\+(\d+)\/-(\d+)\))?$/.exec(pathWithStats);
  return {
    kind: match[1] as ChangeKind,
    filePath: stats?.[1] || pathWithStats,
    raw: line,
    additions: stats?.[2] ? Number.parseInt(stats[2], 10) : undefined,
    deletions: stats?.[3] ? Number.parseInt(stats[3], 10) : undefined,
    status: 'pending',
  };
}

export function reviewStatusFromSummary(
  diffSummary?: AgentRunEvent['diffSummary']
): ChangeReviewStatus {
  if (diffSummary?.reviewStatus === 'accepted' || diffSummary?.reviewRequired === false) {
    return 'accepted';
  }
  if (diffSummary?.reviewStatus === 'reverted') {
    return 'reverted';
  }
  return 'pending';
}
