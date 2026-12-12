import { useEffect, useState } from 'react';
import { ChevronDown, Copy, FileDiff } from 'lucide-react';
import { formatDiffStats } from '../model';
import type { DiffFile, DiffLine } from '../model';
import type { AppSettings } from '../../../types';
import { copyText } from '../../../shared/utils';
import { DiffStatBadge } from './DiffStatBadge';
import { DiffHunkBlock } from './DiffHunkBlock';
import { copy } from './diffViewerCopy';
import type { DiffAIAnchor, DiffAnnotation, DiffViewMode, HunkStatus } from './DiffViewer';
import type { DiffSearchMatch } from './diffViewerUtils';

function kindLabel(file: DiffFile, language: AppSettings['language']) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  if (file.kind === 'added') return t.created;
  if (file.kind === 'deleted') return t.deleted;
  if (file.kind === 'renamed') return t.renamed;
  if (file.kind === 'binary') return t.binaryLabel;
  return t.edited;
}

function kindDotClass(file: DiffFile) {
  if (file.kind === 'added') return 'bg-success';
  if (file.kind === 'deleted') return 'bg-danger';
  if (file.kind === 'renamed') return 'bg-warning';
  if (file.kind === 'binary') return 'bg-text-500';
  return 'bg-accent';
}

export function DiffFileBlock({
  file,
  defaultOpen,
  language,
  hunkStatuses,
  highlight,
  isDark,
  viewMode,
  flashHunkIndex,
  annotations,
  onAcceptHunk,
  onRevertHunk,
  workspaceChanges,
  onAddComment,
  onSendToAI,
  searchQuery,
  searchMatchIndex,
  searchMatches,
  revealSearchMatch,
  onResolveAnnotation,
}: {
  file: DiffFile;
  defaultOpen: boolean;
  language: AppSettings['language'];
  hunkStatuses?: Record<number, HunkStatus>;
  highlight: boolean;
  isDark: boolean;
  viewMode: DiffViewMode;
  flashHunkIndex?: number;
  annotations?: DiffAnnotation[];
  onAcceptHunk?: (hunkIndex: number) => void;
  onRevertHunk?: (hunkIndex: number) => void;
  workspaceChanges?: boolean;
  onAddComment?: (anchor: { hunkIndex: number; line?: number }, text: string) => void;
  onSendToAI?: (anchor: DiffAIAnchor, text: string) => void;
  searchQuery?: string;
  searchMatchIndex?: number;
  searchMatches?: Map<DiffLine, DiffSearchMatch[]>;
  revealSearchMatch?: boolean;
  onResolveAnnotation?: (annotation: DiffAnnotation, resolved: boolean) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    if (revealSearchMatch) setOpen(true);
  }, [revealSearchMatch, searchQuery, searchMatchIndex, file]);
  const [copied, setCopied] = useState(false);
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const diffLabel =
    file.oldPath && file.oldPath !== file.filePath && file.oldPath !== '/dev/null'
      ? `${file.oldPath} -> ${file.filePath}`
      : file.filePath;
  const copyDiffPath = async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (await copyText(diffLabel)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }
  };

  return (
    <div
      data-diff-file-block
      data-diff-file={file.filePath}
      className="overflow-hidden rounded-md border border-border-subtle bg-[hsl(var(--code-bg))]"
    >
      <div
        role="button"
        tabIndex={0}
        data-diff-file-header
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpen((value) => !value);
          }
        }}
        className="group/header flex w-full min-w-0 items-center justify-between gap-2 border-b border-border-subtle bg-panel/70 px-2.5 py-1.5 text-left transition-colors hover:bg-control-hover"
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <FileDiff size={13} className="shrink-0 text-text-500" />
          <span className={`block h-1.5 w-1.5 shrink-0 rounded-full ${kindDotClass(file)}`} />
          <span className="shrink-0 text-[11px] text-text-500">{kindLabel(file, language)}</span>
          <span className="min-w-0 truncate font-mono text-xs text-text-200" title={diffLabel}>
            {diffLabel}
          </span>
        </span>
        <span className="sr-only">{formatDiffStats(file)}</span>
        <span className="flex shrink-0 items-center gap-1">
          <DiffStatBadge
            additions={file.additions}
            deletions={file.deletions}
            className="text-[11px]"
          />
          <button
            type="button"
            onClick={copyDiffPath}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.stopPropagation();
                event.preventDefault();
                void copyText(diffLabel).then((ok) => {
                  if (ok) {
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1200);
                  }
                });
              }
            }}
            className="flex h-6 w-6 items-center justify-center rounded-md text-text-500 opacity-0 transition-opacity hover:bg-control-hover hover:text-text-100 group-hover/header:opacity-100 group-focus-visible/header:opacity-100"
            aria-label={copied ? t.copiedPath : t.copyPath}
            title={copied ? t.copiedPath : t.copyPath}
          >
            <Copy size={12} />
          </button>
          <ChevronDown
            size={13}
            className={`text-text-500 transition-transform ${open ? 'rotate-0' : '-rotate-90'}`}
          />
        </span>
      </div>
      {open && (
        <div className="overflow-x-auto">
          {file.isBinary ? (
            <div className="px-3 py-5 text-center text-xs text-text-500">{t.binary}</div>
          ) : file.hunks.length > 0 ? (
            file.hunks.map((hunk, index) => (
              <DiffHunkBlock
                key={index}
                hunk={hunk}
                index={index}
                status={hunkStatuses?.[index]}
                language={language}
                filePath={file.filePath}
                highlight={highlight}
                isDark={isDark}
                viewMode={viewMode}
                flash={flashHunkIndex === index}
                annotations={annotations}
                onAccept={onAcceptHunk ? () => onAcceptHunk(index) : undefined}
                onRevert={onRevertHunk ? () => onRevertHunk(index) : undefined}
                workspaceChanges={workspaceChanges}
                onAddComment={onAddComment}
                onSendToAI={onSendToAI}
                searchQuery={searchQuery}
                searchMatchIndex={searchMatchIndex}
                searchMatches={searchMatches}
                onResolveAnnotation={onResolveAnnotation}
              />
            ))
          ) : (
            <div className="px-3 py-5 text-center text-xs text-text-500">{t.noLineChanges}</div>
          )}
        </div>
      )}
    </div>
  );
}
