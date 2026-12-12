import { memo } from 'react';
import { Check, File, FilePlus2, FileX2, RotateCcw } from 'lucide-react';
import { DiffStatBadge } from './DiffStatBadge';
import type { DiffSummaryFile } from '../../../entities/run';
import type { AppSettings } from '../../../types';

export type PatchFileStatus = 'pending' | 'applied' | 'accepted' | 'reverted';

interface PatchFileRowProps {
  path: string;
  kind: DiffSummaryFile['kind'];
  additions?: number;
  deletions?: number;
  status?: PatchFileStatus;
  selected?: boolean;
  compact?: boolean;
  indentDepth?: number;
  language?: AppSettings['language'];
  onClick?: () => void;
  onAccept?: () => void;
  onRevert?: () => void;
  revertLabel?: string;
}

const copy = {
  zh: {
    added: '\u521b\u5efa',
    modified: '\u4fee\u6539',
    deleted: '\u5220\u9664',
    renamed: '\u91cd\u547d\u540d',
    untracked: '\u65b0\u589e',
    accepted: '\u5df2\u63a5\u53d7',
    reverted: '\u5df2\u56de\u9000',
    applied: '\u5df2\u5e94\u7528',
    pending: '\u5f85\u5904\u7406',
    acceptFile: '\u63a5\u53d7\u6587\u4ef6',
    revertFile: '\u56de\u9000\u6587\u4ef6',
  },
  en: {
    added: 'Added',
    modified: 'Modified',
    deleted: 'Deleted',
    renamed: 'Renamed',
    untracked: 'Untracked',
    accepted: 'Accepted',
    reverted: 'Reverted',
    applied: 'Applied',
    pending: 'Pending',
    acceptFile: 'Accept file',
    revertFile: 'Revert file',
  },
} satisfies Record<string, Record<string, string>>;

function iconForKind(kind: DiffSummaryFile['kind']) {
  if (kind === 'added' || kind === 'untracked') return FilePlus2;
  if (kind === 'deleted') return FileX2;
  return File;
}

function toneForKind(kind: DiffSummaryFile['kind'], selected: boolean) {
  if (selected) return 'border-accent/25 bg-accent/10 text-text-100 shadow-control';
  return 'border-transparent text-text-300';
}

function dotClass(kind: DiffSummaryFile['kind']) {
  if (kind === 'added' || kind === 'untracked') return 'bg-success';
  if (kind === 'deleted') return 'bg-danger';
  if (kind === 'renamed') return 'bg-warning';
  return 'bg-accent';
}

function PatchFileRowComponent({
  path,
  kind,
  additions,
  deletions,
  status = 'pending',
  selected = false,
  compact = false,
  indentDepth = 0,
  language = 'en',
  onClick,
  onAccept,
  onRevert,
  revertLabel,
}: PatchFileRowProps) {
  const Icon = iconForKind(kind);
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const interactive = Boolean(onClick);
  const hasActions = Boolean(onAccept || onRevert);
  const content = (
    <>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass(kind)}`} />
      <Icon size={compact ? 12 : 14} className="shrink-0 text-text-500 opacity-75" />
      <span className="min-w-0 flex-1 truncate font-mono text-[inherit]">{path}</span>
      <span className="hidden shrink-0 text-[10px] text-text-500 group-hover:inline group-focus-visible:inline">
        {t[kind]}
      </span>
      {additions !== undefined || deletions !== undefined ? (
        <DiffStatBadge
          additions={additions ?? 0}
          deletions={deletions ?? 0}
          className="shrink-0 text-[10px]"
        />
      ) : null}
      {status !== 'pending' ? (
        <span className="shrink-0 text-[10px] text-text-500">{t[status]}</span>
      ) : null}
      {hasActions && (
        <span className="ml-1 hidden shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:flex group-hover:opacity-100 group-focus-visible:flex group-focus-visible:opacity-100">
          {onAccept && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onAccept();
              }}
              className="flex h-5 w-5 items-center justify-center rounded text-success hover:bg-success/10"
              aria-label={t.acceptFile}
              title={t.acceptFile}
            >
              <Check size={12} />
            </button>
          )}
          {onRevert && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onRevert();
              }}
              className="flex h-5 w-5 items-center justify-center rounded text-danger hover:bg-danger/10"
              aria-label={revertLabel ?? t.revertFile}
              title={revertLabel ?? t.revertFile}
            >
              <RotateCcw size={12} />
            </button>
          )}
        </span>
      )}
    </>
  );
  const className = `group flex w-full min-w-0 items-center gap-1.5 rounded-md border text-left transition-colors ${toneForKind(kind, selected)} ${
    compact ? 'px-2 py-1.5 text-[11px]' : 'px-2.5 py-2 text-xs'
  } ${interactive ? 'hover:bg-control-hover hover:text-text-100' : ''}`;

  const indentStyle = indentDepth > 0 ? { paddingLeft: `${indentDepth * 12 + 8}px` } : undefined;

  if (interactive && !hasActions) {
    return (
      <button
        type="button"
        onClick={onClick}
        data-patch-file-row
        className={className}
        style={indentStyle}
        title={path}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={onClick}
      onKeyDown={(event) => {
        if (!interactive) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick?.();
        }
      }}
      data-patch-file-row
      className={className}
      style={indentStyle}
      title={path}
    >
      {content}
    </div>
  );
}

export const PatchFileRow = memo(PatchFileRowComponent);
