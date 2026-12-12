// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// TurnDiffCard：已完成 turn 的文件变更摘要卡（Codex `ak`，subagent-activity-chip-group chunk，
// data codex.turn_diff.state=completed）。结构/几何/文案按
// docs/codex-alignment/2026-08-24-thread-output-format-contract.md §1.1/§2.1/§3 逐字引用。
//
// 诚实缺口（铁律：不得假绑定）：
// - G1 撤销按钮：Codex 撤销 = apply-patch 反向 patch 后端操作；Oria Core diffSummary 无 patch 文本，
//   git-panel reviewRevert（checkout HEAD + clean -fd）语义为丢弃全部未提交，非同义 → 不渲染。
// - G2 单文件内联 diff（Codex `Na`）：无 patch 文本 → 渲染 header-only。
// - 行为映射：Codex 卡点击打开文件/审查 tab；NC 统一走 onNavigateWorkspace → Changes 视图
//   （语义等价，R2 行为映射）。
import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { DiffStatBadge } from '../../../widgets/diff-viewer';
import type { DiffSummary, DiffSummaryFile } from '../../../entities/run';
import { changesTargetForFile, type WorkspaceTarget } from './workspaceNavigation';

/** Codex 折叠阈值（E1：`d.files.slice(0, yk)`，yk=3）。 */
export const TURN_DIFF_COLLAPSED_FILE_LIMIT = 3;

export function splitTurnDiffFiles(
  files: DiffSummaryFile[],
  expanded: boolean
): { shown: DiffSummaryFile[]; hiddenCount: number } {
  if (expanded) return { shown: files, hiddenCount: 0 };
  return {
    shown: files.slice(0, TURN_DIFF_COLLAPSED_FILE_LIMIT),
    hiddenCount: Math.max(0, files.length - TURN_DIFF_COLLAPSED_FILE_LIMIT),
  };
}

interface TurnDiffCardCopy {
  editedOne: string;
  editedMany(count: number): string;
  editedFile(filename: string): string;
  review: string;
  reviewHover: string;
  reviewChangedFiles: string;
  showMore(count: number): string;
  collapseFiles: string;
}

/** 文案逐字转录自 Codex v26.818.41509 zh 包 / en defaultMessage（contract §1.1）。 */
export const turnDiffCardCopy: Record<'zh' | 'en', TurnDiffCardCopy> = {
  zh: {
    editedOne: '已编辑 1 个文件',
    editedMany: (count) => `已编辑 ${count} 个文件`,
    editedFile: (filename) => `已编辑 ${filename}`,
    review: '审核',
    reviewHover: '查看更改',
    reviewChangedFiles: '审查已更改的文件',
    showMore: (count) => `再显示 ${count} 个文件`,
    collapseFiles: '收起文件',
  },
  en: {
    editedOne: 'Edited a file',
    editedMany: (count) => `Edited ${count} files`,
    editedFile: (filename) => `Edited ${filename}`,
    review: 'Review',
    reviewHover: 'Review changes',
    reviewChangedFiles: 'Review changed files',
    showMore: (count) => (count === 1 ? 'Show 1 more file' : `Show ${count} more files`),
    collapseFiles: 'Collapse files',
  },
};

interface TurnDiffCardProps {
  changes: DiffSummary;
  language: 'zh' | 'en';
  stepIds?: string[];
  onNavigateWorkspace?: (target: WorkspaceTarget) => void;
}

function displayName(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  const name = normalized.split('/').filter(Boolean).at(-1);
  return name || normalized;
}

export function TurnDiffCard({
  changes,
  language,
  stepIds,
  onNavigateWorkspace,
}: TurnDiffCardProps): ReactNode {
  const t = turnDiffCardCopy[language];
  const [expanded, setExpanded] = useState(false);

  const openChanges = (filePath?: string) => {
    const first = changes.files[0];
    onNavigateWorkspace?.(
      changesTargetForFile(filePath ?? first?.path, {
        source: 'task-outcome',
        stepIds,
        diffKind: filePath
          ? changes.files.find((file) => file.path === filePath)?.kind
          : first?.kind,
      })
    );
  };

  const singleFile = changes.fileCount === 1 ? changes.files[0] : undefined;
  const title = singleFile
    ? t.editedFile(displayName(singleFile.path))
    : t.editedMany(changes.fileCount);
  const { shown, hiddenCount } = splitTurnDiffFiles(changes.files, expanded);

  return (
    <div
      data-turn-diff-card
      data-turn-diff-state="completed"
      className="mb-2 overflow-hidden rounded-md border border-border-subtle bg-panel/70 text-text-100"
    >
      <div className="flex items-center gap-2 px-3 py-2 text-xs">
        <button
          type="button"
          aria-label={t.reviewChangedFiles}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left transition-colors hover:bg-control-hover hover:text-text-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <span className="truncate font-medium text-text-200">{title}</span>
          <span className="shrink-0">
            <DiffStatBadge
              additions={changes.additions}
              deletions={changes.deletions}
              animated={false}
              className="text-[13px]"
            />
          </span>
          <ChevronDown
            size={12}
            className={`ml-auto shrink-0 text-text-500 transition-transform ${expanded ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          onClick={() => openChanges(singleFile?.path)}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border-subtle bg-panel-elevated px-2 text-xs font-medium text-text-200 transition-colors hover:bg-control-hover hover:text-text-100"
        >
          {t.review}
        </button>
      </div>

      {expanded && changes.fileCount > 1 && (
        <div className="flex flex-col border-t border-border-subtle">
          {shown.map((file) => (
            <button
              key={`${file.kind}:${file.path}`}
              type="button"
              onClick={() => openChanges(file.path)}
              className="flex h-7 w-full items-center gap-2 bg-surface/70 px-3 py-1 text-left text-xs text-text-200 transition-colors hover:bg-control-hover"
            >
              <span className="flex min-w-0 flex-1 items-center text-text-500">
                <span className="min-w-0 truncate">
                  {file.path.replace(/\\/g, '/').split('/').slice(0, -1).join('/')}/
                </span>
                <span className="shrink-0 text-text-100">
                  {file.path.replace(/\\/g, '/').split('/').filter(Boolean).at(-1)}
                </span>
              </span>
              <DiffStatBadge
                additions={file.additions ?? 0}
                deletions={file.deletions ?? 0}
                animated={false}
                className="shrink-0 text-[12px]"
              />
            </button>
          ))}
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="flex h-7 w-full items-center px-3 py-1 text-left text-xs text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
            >
              {t.showMore(hiddenCount)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
