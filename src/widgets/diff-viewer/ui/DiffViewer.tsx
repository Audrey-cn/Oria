import { writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Columns2, ExternalLink, FileDiff, Rows3 } from 'lucide-react';
import { parseUnifiedDiff } from '../model';
import { DiffStatBadge } from './DiffStatBadge';
import type { AppSettings } from '../../../types';
import { useAppStore } from '../../../stores/useAppStore';
import { DiffFileBlock } from './DiffFileBlock';
import {
  copy,
  readStoredViewMode,
  VIEW_MODE_STORAGE_KEY,
  LEGACY_VIEW_MODE_STORAGE_KEY,
  type DiffViewMode,
} from './diffViewerCopy';
import { diffSearchMatches, hunkIndexForLine } from './diffViewerUtils';

export type { DiffViewMode } from './diffViewerCopy';

export type HunkStatus = 'pending' | 'accepted' | 'reverted';

export interface DiffAIAnchor {
  filePath: string;
  hunkIndex: number;
  line?: number;
  /** Diff-prefixed hunk context, including the selected old/new side. */
  context: string;
}

/**
 * A review annotation anchored to the diff: either an AI code-review finding
 * or a user comment. Both render on the same timeline inside the hunk they
 * belong to (docs/49 §4.4 G10 — 评论合流).
 */
export interface DiffAnnotation {
  id: string;
  source: 'finding' | 'comment';
  title: string;
  description?: string;
  suggestion?: string;
  severity?: 'critical' | 'warning' | 'info';
  status?: string;
  resolved?: boolean;
  author?: string;
  hunkIndex?: number;
  line?: number;
}

export interface DiffScrollTarget {
  filePath?: string;
  hunkIndex?: number;
  line?: number;
  /** Bump to re-trigger scrolling to the same anchor. */
  nonce?: number;
}

interface DiffViewerProps {
  diffText: string;
  maxFiles?: number;
  language?: AppSettings['language'];
  hunkStatuses?: Record<number, HunkStatus>;
  onAcceptHunk?: (hunkIndex: number) => void;
  onRevertHunk?: (hunkIndex: number) => void;
  workspaceChanges?: boolean;
  /** Scroll the viewer to a specific hunk (or the hunk containing a line). */
  scrollTarget?: DiffScrollTarget;
  /** Findings + comments anchored into the diff. */
  annotations?: DiffAnnotation[];
  onAddComment?: (anchor: { hunkIndex: number; line?: number }, text: string) => void;
  onSendToAI?: (anchor: DiffAIAnchor, text: string) => void;
  onResolveAnnotation?: (annotation: DiffAnnotation, resolved: boolean) => void;
  /** Disable async syntax highlighting (tests / huge diffs). */
  highlight?: boolean;
  /** Search query to highlight in diff. */
  searchQuery?: string;
  /** Current search match index. */
  searchMatchIndex?: number;
}

function useIsDarkTheme(): boolean {
  const theme = useAppStore((s) => s.settings.theme);
  return (
    theme === 'dark' ||
    (theme === 'auto' &&
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  );
}

export function DiffViewer({
  diffText,
  maxFiles = 20,
  language = 'en',
  hunkStatuses,
  onAcceptHunk,
  onRevertHunk,
  workspaceChanges = false,
  scrollTarget,
  annotations,
  onAddComment,
  onSendToAI,
  onResolveAnnotation,
  highlight = true,
  searchQuery,
  searchMatchIndex = 0,
}: DiffViewerProps) {
  const files = useMemo(() => parseUnifiedDiff(diffText), [diffText]);
  const search = useMemo(() => diffSearchMatches(files, searchQuery ?? ''), [files, searchQuery]);
  const activeSearchFile = searchQuery
    ? files.findIndex((file) =>
        file.hunks.some((hunk) =>
          hunk.some((line) =>
            search.byLine.get(line)?.some((match) => match.index === searchMatchIndex)
          )
        )
      )
    : -1;
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const [visibleCount, setVisibleCount] = useState(maxFiles);
  const [viewMode, setViewMode] = useState<DiffViewMode>(readStoredViewMode);
  const [flashTarget, setFlashTarget] = useState<{ filePath?: string; hunkIndex: number } | null>(
    null
  );
  const [forceLargeDiffShow, setForceLargeDiffShow] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isDark = useIsDarkTheme();
  const scrollTargetNonce = scrollTarget?.nonce;
  const scrollTargetHunkIndex = scrollTarget?.hunkIndex;
  const scrollTargetLine = scrollTarget?.line;
  const scrollTargetFilePath = scrollTarget?.filePath;

  useEffect(() => {
    if (!searchQuery || activeSearchFile === -1) return;
    const frame = window.requestAnimationFrame(() => {
      containerRef.current
        ?.querySelector(`[data-diff-search-match="${searchMatchIndex}"]`)
        ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [searchQuery, searchMatchIndex, activeSearchFile, viewMode, forceLargeDiffShow, files]);

  const selectViewMode = (mode: DiffViewMode) => {
    setViewMode(mode);
    try {
      writeMigratedStorageItem(VIEW_MODE_STORAGE_KEY, mode, LEGACY_VIEW_MODE_STORAGE_KEY);
    } catch {
      // best effort
    }
  };

  // Scroll-to-hunk (docs/49 §4.4 G5): resolve the target hunk (explicit index
  // or the hunk containing the requested line), center it and flash-highlight.
  useEffect(() => {
    if (scrollTargetHunkIndex === undefined && scrollTargetLine === undefined) return;
    const targetFile = scrollTargetFilePath
      ? files.find((file) => file.filePath === scrollTargetFilePath)
      : files[0];
    if (!targetFile) return;
    const hunkIndex =
      scrollTargetHunkIndex ??
      (scrollTargetLine !== undefined ? hunkIndexForLine(targetFile, scrollTargetLine) : undefined);
    if (hunkIndex === undefined) return;

    const frame = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      const fileSelector = scrollTargetFilePath
        ? `[data-diff-file="${CSS.escape(targetFile.filePath)}"] `
        : '';
      const element = container.querySelector(
        `${fileSelector}[data-diff-hunk-index="${hunkIndex}"]`
      );
      element?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setFlashTarget({ filePath: targetFile.filePath, hunkIndex });
    });
    const timer = window.setTimeout(() => setFlashTarget(null), 1800);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [scrollTargetNonce, scrollTargetHunkIndex, scrollTargetLine, scrollTargetFilePath, files]);

  if (!diffText.trim()) {
    return <div className="text-center py-8 text-sm text-text-400">{t.noDiff}</div>;
  }

  if (diffText.length > 100_000 && !forceLargeDiffShow) {
    return (
      <div className="flex flex-col items-center justify-center py-10 text-center">
        <FileDiff size={24} className="text-text-500" />
        <div className="mt-2 text-sm font-medium text-text-300">{t.diffTooLarge}</div>
        <div className="mt-1 max-w-[260px] text-xs leading-5 text-text-500">
          {t.diffTooLargeDesc}
        </div>
        <button
          type="button"
          onClick={() => setForceLargeDiffShow(true)}
          className="mt-4 rounded-md bg-control-hover px-3 py-1.5 text-xs text-text-200 transition-colors hover:bg-control-hover/80"
        >
          仍要展开查看 / Show anyway
        </button>
      </div>
    );
  }

  if (files.length === 0) {
    return <div className="text-center py-8 text-sm text-text-400">{t.unable}</div>;
  }

  const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
  const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);
  const displayedFiles = files.slice(0, Math.max(visibleCount, activeSearchFile + 1));
  const remaining = files.length - displayedFiles.length;

  return (
    <div data-diff-viewer ref={containerRef} className="space-y-2">
      <div className="flex items-center justify-between gap-3 px-1 text-xs text-text-400">
        <span className="flex min-w-0 items-center gap-1.5">
          <ExternalLink size={12} className="shrink-0 opacity-60" />
          <span>
            {files.length} {t.filesChanged}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            className="flex items-center gap-0.5 rounded-md bg-control p-0.5"
            data-diff-view-toggle
          >
            <button
              type="button"
              onClick={() => selectViewMode('inline')}
              className={`flex h-5 w-5 items-center justify-center rounded transition-colors ${
                viewMode === 'inline'
                  ? 'bg-panel-elevated text-text-200 shadow-control'
                  : 'text-text-500 hover:text-text-300'
              }`}
              aria-label={t.inlineView}
              title={t.inlineView}
            >
              <Rows3 size={11} />
            </button>
            <button
              type="button"
              onClick={() => selectViewMode('split')}
              className={`flex h-5 w-5 items-center justify-center rounded transition-colors ${
                viewMode === 'split'
                  ? 'bg-panel-elevated text-text-200 shadow-control'
                  : 'text-text-500 hover:text-text-300'
              }`}
              aria-label={t.splitView}
              title={t.splitView}
            >
              <Columns2 size={11} />
            </button>
          </span>
          <DiffStatBadge additions={totalAdditions} deletions={totalDeletions} />
        </span>
      </div>
      {displayedFiles.map((file, index) => (
        <DiffFileBlock
          key={`${file.oldPath ?? ''}:${file.filePath}:${index}`}
          file={file}
          defaultOpen={index < 3 || file.filePath === scrollTarget?.filePath}
          language={language}
          hunkStatuses={hunkStatuses}
          highlight={highlight}
          isDark={isDark}
          viewMode={viewMode}
          flashHunkIndex={
            flashTarget && (!flashTarget.filePath || flashTarget.filePath === file.filePath)
              ? flashTarget.hunkIndex
              : undefined
          }
          annotations={annotations}
          onAcceptHunk={onAcceptHunk}
          onRevertHunk={onRevertHunk}
          workspaceChanges={workspaceChanges}
          onAddComment={onAddComment}
          onSendToAI={onSendToAI}
          searchQuery={searchQuery}
          searchMatchIndex={searchMatchIndex}
          searchMatches={search.byLine}
          revealSearchMatch={index === activeSearchFile}
          onResolveAnnotation={onResolveAnnotation}
        />
      ))}
      {remaining > 0 && (
        <button
          type="button"
          onClick={() => setVisibleCount((count) => count + maxFiles)}
          className="w-full rounded-md border border-border-subtle bg-control/40 py-2 text-center text-xs text-text-300 transition-colors hover:bg-control-hover"
        >
          {t.showing} {displayedFiles.length} / {files.length} · {t.loadMore} ({remaining})
        </button>
      )}
    </div>
  );
}
