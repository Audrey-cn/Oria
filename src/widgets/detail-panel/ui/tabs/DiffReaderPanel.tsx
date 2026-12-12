import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileDiff,
  Minus,
  Plus,
  RotateCcw,
  Search,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { AppSettings } from '../../../../types';
import {
  DiffStatBadge,
  DiffViewer,
  type DiffAnnotation,
  type HunkStatus,
  type DiffAIAnchor,
  parseUnifiedDiff,
  diffSearchMatches,
} from '../../../diff-viewer';
import type { ChangedFileItem, ChangeKind, ChangeReviewStatus } from './changes-parsers';
import type { ChangesTabCopy } from './changes-types';

interface DiffReaderPanelProps {
  workspaceChanges?: boolean;
  busy?: boolean;
  canMutateHunks?: boolean;
  onSendToAI?: (anchor: DiffAIAnchor, text: string) => void;
  selectedChangeFile?: string;
  selectedChange?: ChangedFileItem;
  selectedChangeIsPending: boolean;
  diffPreview: { content: string; source?: string } | null;
  isDiffLoading: boolean;
  hunkStatuses: Record<number, HunkStatus>;
  stageState?: { staged: boolean };
  changeKindLabels: Record<ChangeKind, string>;
  changeStatusLabels: Record<ChangeReviewStatus, string>;
  reviewPosition: number;
  changedFilesLength: number;
  selectedChangeIndex: number;
  language: AppSettings['language'];
  scrollTarget?: { hunkIndex?: number; line?: number; nonce?: number };
  diffAnnotations: DiffAnnotation[];
  t: ChangesTabCopy;
  onPerformHunkAction: (hunkIndex: number, action: 'accept' | 'revert') => void;
  onHandleChangeAction: (
    filePath: string,
    action: 'openFile' | 'acceptFile' | 'revertFile'
  ) => void;
  onHandleCopyPath: (filePath: string) => void;
  onHandleStageToggle: () => void;
  onAddComment: (anchor: { hunkIndex: number; line?: number }, text: string) => void;
  onResolveAnnotation: (annotation: DiffAnnotation, resolved: boolean) => void;
  onSelectRelativeChange: (direction: -1 | 1) => void;
}

export function DiffReaderPanel({
  workspaceChanges = false,
  busy = false,
  canMutateHunks = true,
  onSendToAI,
  selectedChangeFile,
  selectedChange,
  selectedChangeIsPending,
  diffPreview,
  isDiffLoading,
  hunkStatuses,
  stageState,
  changeKindLabels,
  changeStatusLabels,
  reviewPosition,
  changedFilesLength,
  selectedChangeIndex,
  language,
  scrollTarget,
  diffAnnotations,
  t,
  onPerformHunkAction,
  onHandleChangeAction,
  onHandleCopyPath,
  onHandleStageToggle,
  onAddComment,
  onResolveAnnotation,
  onSelectRelativeChange,
}: DiffReaderPanelProps) {
  const [diffSearchQuery, setDiffSearchQuery] = useState('');
  const [isDiffSearchOpen, setIsDiffSearchOpen] = useState(false);
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const matchCount = useMemo(
    () => diffSearchMatches(parseUnifiedDiff(diffPreview?.content ?? ''), diffSearchQuery).count,
    [diffPreview?.content, diffSearchQuery]
  );
  const activeMatchIndex = matchCount
    ? ((searchMatchIndex % matchCount) + matchCount) % matchCount
    : 0;
  const advanceSearch = (direction: number) =>
    setSearchMatchIndex((value) =>
      matchCount ? (((value + direction) % matchCount) + matchCount) % matchCount : 0
    );

  return (
    <section
      data-changes-diff-reader
      className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-border-subtle bg-panel/35"
    >
      <div
        data-changes-selected-file-header
        className="border-b border-border-subtle bg-panel/75 px-2 py-1.5"
      >
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <FileDiff size={14} className="shrink-0 text-text-500" />
              <span className="min-w-0 truncate font-mono text-xs font-medium text-text-100">
                {selectedChangeFile || t.noDiffSelected}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-text-500">
              <span>
                {reviewPosition}/{changedFilesLength}
              </span>
              {selectedChange ? <span>{changeKindLabels[selectedChange.kind]}</span> : null}
              {selectedChange ? (
                <DiffStatBadge
                  additions={selectedChange.additions ?? 0}
                  deletions={selectedChange.deletions ?? 0}
                  className="text-[10px]"
                />
              ) : null}
              {diffPreview ? (
                <span>
                  {selectedChange && selectedChange.status !== 'pending'
                    ? changeStatusLabels[selectedChange.status]
                    : diffPreview.source === 'git' || diffPreview.source === 'computed'
                      ? t.diffSourceGit
                      : diffPreview.source === 'preview'
                        ? t.diffSourcePreview
                        : t.pending}
                </span>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              ref={searchToggleRef}
              onClick={() => {
                setIsDiffSearchOpen((v) => !v);
                setDiffSearchQuery('');
                setSearchMatchIndex(0);
              }}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-100"
              aria-label={t.searchDiff}
              title={t.searchDiff}
            >
              <Search size={13} />
            </button>
            <button
              type="button"
              onClick={() => onSelectRelativeChange(-1)}
              disabled={selectedChangeIndex <= 0}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-35"
              aria-label={t.previousFile}
              title={t.previousFile}
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              onClick={() => onSelectRelativeChange(1)}
              disabled={selectedChangeIndex < 0 || selectedChangeIndex >= changedFilesLength - 1}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-35"
              aria-label={t.nextFile}
              title={t.nextFile}
            >
              <ChevronRight size={14} />
            </button>
            <span className="mx-0.5 h-4 w-px bg-border-subtle" />
            {diffPreview && diffPreview.source !== 'unavailable' && stageState ? (
              <button
                type="button"
                data-changes-stage-toggle
                onClick={() => void onHandleStageToggle()}
                disabled={busy}
                className={`flex h-7 items-center gap-1 rounded-md px-1.5 text-[10px] transition-colors ${
                  stageState.staged
                    ? 'text-accent hover:bg-accent/10'
                    : 'text-text-500 hover:bg-control-hover hover:text-text-100'
                }`}
                aria-label={stageState.staged ? t.unstageFile : t.stageFile}
                title={stageState.staged ? t.unstageFile : t.stageFile}
              >
                {stageState.staged ? <Minus size={12} /> : <Plus size={12} />}
                <span>{stageState.staged ? t.staged : t.stageFile}</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() =>
                selectedChangeFile && void onHandleChangeAction(selectedChangeFile, 'openFile')
              }
              disabled={!selectedChangeFile}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-35"
              aria-label={t.openFile}
              title={t.openFile}
            >
              <ExternalLink size={13} />
            </button>
            <button
              type="button"
              onClick={() => selectedChangeFile && void onHandleCopyPath(selectedChangeFile)}
              disabled={!selectedChangeFile}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 disabled:cursor-not-allowed disabled:opacity-35"
              aria-label={t.copyPath}
              title={t.copyPath}
            >
              <Copy size={13} />
            </button>
            {!workspaceChanges ? (
              <button
                type="button"
                onClick={() =>
                  selectedChangeFile && void onHandleChangeAction(selectedChangeFile, 'acceptFile')
                }
                disabled={busy || !selectedChangeIsPending}
                className="flex h-7 w-7 items-center justify-center rounded-md text-success transition-colors hover:bg-success/10 disabled:cursor-not-allowed disabled:opacity-35"
                aria-label={t.acceptFile}
                title={t.acceptFile}
              >
                <CheckCircle2 size={13} />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() =>
                selectedChangeFile && void onHandleChangeAction(selectedChangeFile, 'revertFile')
              }
              disabled={busy || !selectedChangeIsPending}
              className="flex h-7 w-7 items-center justify-center rounded-md text-danger transition-colors hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-35"
              aria-label={t.revertFile}
              title={t.revertFile}
            >
              <RotateCcw size={13} />
            </button>
          </div>
        </div>
        {isDiffSearchOpen && (
          <div className="mt-1.5 flex items-center gap-1">
            <Search size={11} className="shrink-0 text-text-500" />
            <input
              type="text"
              value={diffSearchQuery}
              onChange={(e) => {
                setDiffSearchQuery(e.target.value);
                setSearchMatchIndex(0);
              }}
              placeholder={t.searchDiff}
              className="min-w-0 flex-1 rounded border border-border-subtle bg-control px-1.5 py-0.5 text-[10px] text-text-200 outline-none focus:border-accent"
              autoFocus
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setDiffSearchQuery('');
                  setSearchMatchIndex(0);
                  setIsDiffSearchOpen(false);
                  searchToggleRef.current?.focus();
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  advanceSearch(event.shiftKey ? -1 : 1);
                }
              }}
            />
            {diffSearchQuery && (
              <>
                <span className="text-[10px] text-text-500 whitespace-nowrap">
                  {matchCount ? activeMatchIndex + 1 : 0}/{matchCount}
                </span>
                <button
                  type="button"
                  onClick={() => advanceSearch(-1)}
                  className="flex h-5 w-5 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100"
                  title="Previous (Shift+Enter)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  onClick={() => advanceSearch(1)}
                  className="flex h-5 w-5 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100"
                  title="Next (Enter)"
                >
                  ↓
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDiffSearchQuery('');
                    setSearchMatchIndex(0);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-100"
                >
                  ✕
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col min-h-0 p-1.5">
        {isDiffLoading ? (
          <div className="text-xs text-text-400">{t.live}</div>
        ) : diffPreview ? (
          <div className="flex-1 min-h-0 overflow-auto rounded-md border border-border-subtle bg-[hsl(var(--code-bg))]">
            {diffPreview.source === 'git' || diffPreview.source === 'computed' ? (
              <DiffViewer
                workspaceChanges={workspaceChanges}
                onSendToAI={onSendToAI}
                diffText={diffPreview.content}
                maxFiles={10}
                language={language}
                hunkStatuses={hunkStatuses}
                onAcceptHunk={
                  !busy && (!workspaceChanges || canMutateHunks)
                    ? (hunkIndex) => void onPerformHunkAction(hunkIndex, 'accept')
                    : undefined
                }
                onRevertHunk={
                  !busy && (!workspaceChanges || canMutateHunks)
                    ? (hunkIndex) => void onPerformHunkAction(hunkIndex, 'revert')
                    : undefined
                }
                scrollTarget={
                  scrollTarget && selectedChangeFile
                    ? { ...scrollTarget, filePath: selectedChangeFile }
                    : undefined
                }
                annotations={diffAnnotations}
                onAddComment={onAddComment}
                onResolveAnnotation={onResolveAnnotation}
                searchQuery={diffSearchQuery}
                searchMatchIndex={activeMatchIndex}
              />
            ) : (
              <pre className="whitespace-pre-wrap p-2 font-mono text-[11px] leading-5 text-text-100">
                {diffPreview.content}
              </pre>
            )}
          </div>
        ) : (
          <div className="text-xs leading-5 text-text-400">
            {selectedChangeFile ? t.diffUnavailable : t.noDiffSelected}
          </div>
        )}
      </div>
    </section>
  );
}
