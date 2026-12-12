import { readMigratedStorageItem } from '../../../shared/lib/oriaStorage';
export type DiffViewMode = 'inline' | 'split';

export const VIEW_MODE_STORAGE_KEY = 'oria:diff-view-mode';
export const LEGACY_VIEW_MODE_STORAGE_KEY = 'newcc-diff-view-mode';

export const copy = {
  zh: {
    binary: '二进制文件不显示',
    binaryLabel: '二进制',
    copiedPath: '已复制路径',
    copyPath: '复制文件路径',
    created: '创建',
    deleted: '删除',
    edited: '编辑',
    filesChanged: '个文件变更',
    noDiff: '没有 diff 内容。',
    noLineChanges: '没有可显示的行变更。',
    renamed: '重命名',
    loadMore: '加载更多',
    acceptHunk: '接受此块',
    stageHunk: '暂存此块',
    workspaceRevertHunk: '撤销此块',
    revertHunk: '撤销此块',
    showing: '已显示',
    unable: '无法解析 diff 内容。',
    inlineView: '单栏',
    splitView: '左右对比',
    addComment: '添加评论',
    commentPlaceholder: '对这个变更块留言...',
    commentSubmit: '提交',
    sendToAI: '发给 AI 修复',
    commentCancel: '取消',
    resolve: '标记已解决',
    reopen: '重新打开',
    resolved: '已解决',
    commentLabel: '评论',
    findingLabel: '审查发现',
    diffTooLarge: 'Diff 内容过长',
    diffTooLargeDesc: '此 diff 超出显示限制，建议在编辑器中查看。',
  },
  en: {
    binary: 'Binary file not shown.',
    binaryLabel: 'Binary',
    copiedPath: 'Path copied',
    copyPath: 'Copy file path',
    created: 'Created',
    deleted: 'Deleted',
    edited: 'Edited',
    filesChanged: 'file(s) changed',
    noDiff: 'No diff content available.',
    noLineChanges: 'No line changes to show.',
    renamed: 'Renamed',
    loadMore: 'Load more',
    acceptHunk: 'Accept this hunk',
    stageHunk: 'Stage Hunk',
    workspaceRevertHunk: 'Revert Hunk',
    revertHunk: 'Revert this hunk',
    showing: 'Showing',
    unable: 'Unable to parse diff content.',
    inlineView: 'Inline',
    splitView: 'Split',
    addComment: 'Add comment',
    commentPlaceholder: 'Comment on this hunk...',
    commentSubmit: 'Comment',
    sendToAI: 'Send to AI',
    commentCancel: 'Cancel',
    resolve: 'Resolve',
    reopen: 'Reopen',
    resolved: 'Resolved',
    commentLabel: 'Comment',
    findingLabel: 'Finding',
    diffTooLarge: 'Diff too large',
    diffTooLargeDesc: 'This diff exceeds the display limit. View it in your editor instead.',
  },
} satisfies Record<string, Record<string, string>>;

export function readStoredViewMode(): DiffViewMode {
  if (typeof window === 'undefined') return 'inline';
  try {
    return readMigratedStorageItem(VIEW_MODE_STORAGE_KEY, LEGACY_VIEW_MODE_STORAGE_KEY) === 'split'
      ? 'split'
      : 'inline';
  } catch {
    return 'inline';
  }
}
