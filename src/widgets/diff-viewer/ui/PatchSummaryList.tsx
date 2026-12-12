import { memo } from 'react';
import { ChevronRight, File, FilePlus2, FileX2 } from 'lucide-react';
import { DiffStatBadge } from './DiffStatBadge';
import type { AppSettings } from '../../../types';
import type { DiffSummaryFile } from '../../../entities/run';
import type { PatchFileStatus } from './PatchFileRow';

interface PatchSummaryListProps {
  files: Array<{
    path: string;
    kind: DiffSummaryFile['kind'];
    additions?: number;
    deletions?: number;
    status?: PatchFileStatus;
  }>;
  language: AppSettings['language'];
  compact?: boolean;
  maxFiles?: number;
  selectedPath?: string;
  onSelectFile?: (filePath: string) => void;
  onOpenChanges?: () => void;
}

const copy = {
  zh: {
    added: '\u521b\u5efa',
    modified: '\u7f16\u8f91',
    deleted: '\u5220\u9664',
    renamed: '\u91cd\u547d\u540d',
    untracked: '\u65b0\u589e',
    applied: '\u5df2\u5e94\u7528',
    accepted: '\u5df2\u4fdd\u7559',
    reverted: '\u5df2\u56de\u9000',
    pending: '\u5f85\u5ba1\u67e5',
    more: '\u4e2a\u66f4\u591a\u6587\u4ef6',
  },
  en: {
    added: 'Created',
    modified: 'Edited',
    deleted: 'Deleted',
    renamed: 'Renamed',
    untracked: 'Added',
    applied: 'Applied',
    accepted: 'Kept',
    reverted: 'Reverted',
    pending: 'Pending',
    more: 'more files',
  },
} satisfies Record<string, Record<string, string>>;

function iconForKind(kind: DiffSummaryFile['kind']) {
  if (kind === 'added' || kind === 'untracked') return FilePlus2;
  if (kind === 'deleted') return FileX2;
  return File;
}

function dotClass(kind: DiffSummaryFile['kind']) {
  if (kind === 'added' || kind === 'untracked') return 'bg-success';
  if (kind === 'deleted') return 'bg-danger';
  if (kind === 'renamed') return 'bg-warning';
  return 'bg-accent';
}

function rowTone(kind: DiffSummaryFile['kind'], selected: boolean) {
  if (selected) return 'bg-accent/10 text-accent';
  if (kind === 'deleted') return 'text-danger hover:bg-danger/10';
  if (kind === 'added' || kind === 'untracked') return 'text-success hover:bg-success/10';
  if (kind === 'renamed') return 'text-warning hover:bg-warning/10';
  return 'text-text-300 hover:bg-control-hover';
}

function PatchSummaryListComponent({
  files,
  language,
  compact = false,
  maxFiles = compact ? 3 : 8,
  selectedPath,
  onSelectFile,
  onOpenChanges,
}: PatchSummaryListProps) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const visibleFiles = files.slice(0, maxFiles);
  const hiddenCount = Math.max(0, files.length - visibleFiles.length);

  if (files.length === 0) return null;

  return (
    <div data-patch-summary-list className={compact ? 'space-y-0.5' : 'space-y-1'}>
      {visibleFiles.map((file) => {
        const Icon = iconForKind(file.kind);
        const interactive = Boolean(onSelectFile || onOpenChanges);
        const selected = selectedPath === file.path;
        const row = (
          <>
            <span
              className={`mt-1 block h-1.5 w-1.5 shrink-0 rounded-full ${dotClass(file.kind)}`}
            />
            <Icon size={compact ? 12 : 13} className="mt-0.5 shrink-0 opacity-70" />
            <span className="shrink-0 text-[11px] text-text-500">{t[file.kind]}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={file.path}>
              {file.path}
            </span>
            {file.additions !== undefined || file.deletions !== undefined ? (
              <DiffStatBadge
                additions={file.additions ?? 0}
                deletions={file.deletions ?? 0}
                className="shrink-0 text-[10px]"
              />
            ) : null}
            {file.status && file.status !== 'pending' ? (
              <span className="shrink-0 text-[10px] text-text-500">{t[file.status]}</span>
            ) : null}
            {interactive ? (
              <ChevronRight
                size={12}
                className="shrink-0 opacity-0 transition-[opacity,transform] group-hover:translate-x-0.5 group-hover:opacity-60 group-focus-visible:opacity-80"
              />
            ) : null}
          </>
        );
        const className = `group flex w-full min-w-0 items-start gap-1.5 rounded-md text-left transition-colors ${rowTone(file.kind, selected)} ${
          compact ? 'px-1.5 py-1 text-[11px]' : 'px-2 py-1.5 text-xs'
        }`;

        if (!interactive) {
          return (
            <div key={file.path} data-patch-summary-row className={className}>
              {row}
            </div>
          );
        }

        return (
          <button
            key={file.path}
            type="button"
            data-patch-summary-row
            onClick={() => {
              onSelectFile?.(file.path);
              onOpenChanges?.();
            }}
            className={className}
          >
            {row}
          </button>
        );
      })}
      {hiddenCount > 0 ? (
        <div className="px-2 py-1 text-[11px] text-text-500">
          +{hiddenCount} {t.more}
        </div>
      ) : null}
    </div>
  );
}

export const PatchSummaryList = memo(PatchSummaryListComponent);
