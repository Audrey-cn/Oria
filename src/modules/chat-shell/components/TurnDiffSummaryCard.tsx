import { useState, type ReactNode } from 'react';
import { ChevronDown, FileDiff, FilePenLine } from 'lucide-react';
import { DiffStatBadge } from '../../../widgets/diff-viewer';
import type { DiffSummary, DiffSummaryFile } from '../../../entities/run';
import { changesTargetForFile, type WorkspaceTarget } from './workspaceNavigation';

const COLLAPSED_FILE_LIMIT = 3;

interface TurnDiffSummaryCardCopy {
  editedOne: string;
  editedMany(count: number): string;
  filesChanged(count: number): string;
  review: string;
  undo: string;
  showMore(count: number): string;
  collapse: string;
}

const copy: Record<'zh' | 'en', TurnDiffSummaryCardCopy> = {
  zh: {
    editedOne: '已编辑',
    editedMany: (count) => `已编辑 ${count} 个文件`,
    filesChanged: (count) => `已编辑 ${count} 个文件`,
    review: '审核',
    undo: '撤销',
    showMore: (count) => `再显示 ${count} 个文件`,
    collapse: '收起',
  },
  en: {
    editedOne: 'Edited',
    editedMany: (count) => `Edited ${count} files`,
    filesChanged: (count) => `Edited ${count} files`,
    review: 'Review',
    undo: 'Undo',
    showMore: (count) => (count === 1 ? 'Show 1 more' : `Show ${count} more`),
    collapse: 'Collapse',
  },
};

interface TurnDiffSummaryCardProps {
  changes: DiffSummary;
  language: 'zh' | 'en';
  stepIds?: string[];
  onNavigateWorkspace?: (target: WorkspaceTarget) => void;
  onRevert?: () => void;
}

function displayName(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  const name = normalized.split('/').filter(Boolean).at(-1);
  return name || normalized;
}

export function TurnDiffSummaryCard({
  changes,
  language,
  stepIds,
  onNavigateWorkspace,
  onRevert,
}: TurnDiffSummaryCardProps): ReactNode {
  const t = copy[language];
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
  const title = singleFile ? displayName(singleFile.path) : t.filesChanged(changes.fileCount);
  const hasStats = changes.additions > 0 || changes.deletions > 0;
  const { shown } = splitFiles(changes.files, expanded);

  return (
    <div
      data-turn-diff-summary-card
      className="rounded-xl border border-border-subtle bg-surface-card/60 px-3.5 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-3">
        {/* Left: icon + summary + stats + expand */}
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <FilePenLine className="size-4 shrink-0 text-text-400" strokeWidth={1.75} />
          <span className="inline-flex min-w-0 items-baseline gap-2 text-[15px] font-medium text-text-100">
            {singleFile && (
              <span className="text-text-500">{language === 'zh' ? '已编辑' : 'Edited'}</span>
            )}
            <span className="truncate">{title}</span>
          </span>
          {hasStats && (
            <DiffStatBadge
              additions={changes.additions}
              deletions={changes.deletions}
              animated={false}
              className="shrink-0 text-[14px] font-mono tabular-nums"
            />
          )}
          {changes.fileCount > 1 && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              className="inline-flex shrink-0 items-center gap-1 text-xs text-text-400 hover:text-text-200 transition-colors"
            >
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
              />
            </button>
          )}
        </div>

        {/* Right: Undo + Review buttons */}
        <div className="flex shrink-0 items-center gap-2">
          {onRevert && (
            <button
              type="button"
              onClick={onRevert}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border-subtle bg-surface px-2.5 text-xs font-medium text-text-200 transition-colors hover:bg-control-hover hover:text-text-100"
            >
              {t.undo} ↺
            </button>
          )}
          <button
            type="button"
            onClick={() => openChanges(singleFile?.path)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border-subtle bg-surface px-2.5 text-xs font-medium text-text-200 transition-colors hover:bg-control-hover hover:text-text-100"
          >
            <FileDiff className="h-3 w-3" />
            {t.review}
          </button>
        </div>
      </div>

      {/* Expanded file list */}
      {expanded && changes.fileCount > 1 && (
        <div className="mt-2 flex flex-col gap-1 border-t border-border-subtle pt-2">
          {shown.map((file) => (
            <button
              key={`${file.kind}:${file.path}`}
              type="button"
              onClick={() => openChanges(file.path)}
              className="flex min-w-0 items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-text-100 transition-colors hover:bg-surface-hover"
            >
              <span className="flex min-w-0 flex-1 items-baseline gap-1">
                <span className="min-w-0 truncate text-text-500">
                  {file.path.replace(/\\/g, '/').split('/').slice(0, -1).join('/')}/
                </span>
                <span className="shrink-0 truncate text-text-100">
                  {file.path.replace(/\\/g, '/').split('/').filter(Boolean).at(-1)}
                </span>
              </span>
              {(file.additions !== undefined || file.deletions !== undefined) && (
                <DiffStatBadge
                  additions={file.additions ?? 0}
                  deletions={file.deletions ?? 0}
                  animated={false}
                  className="shrink-0 text-[13px]"
                />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function splitFiles(
  files: DiffSummaryFile[],
  expanded: boolean
): { shown: DiffSummaryFile[]; hiddenCount: number } {
  if (expanded || files.length <= COLLAPSED_FILE_LIMIT) {
    return { shown: files, hiddenCount: 0 };
  }
  return {
    shown: files.slice(0, COLLAPSED_FILE_LIMIT),
    hiddenCount: Math.max(0, files.length - COLLAPSED_FILE_LIMIT),
  };
}
