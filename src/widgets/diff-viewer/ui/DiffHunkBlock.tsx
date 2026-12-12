import { Fragment, useEffect, useMemo, useState } from 'react';
import { Check, MessageSquarePlus, RotateCcw } from 'lucide-react';
import { buildSplitRows, languageForFilePath } from '../model';
import type { DiffLine } from '../model';
import type { AppSettings } from '../../../types';
import { shikiTokenizeLines, type HighlightToken } from '../../../shared/services/shikiHighlighter';
import { DiffStatBadge } from './DiffStatBadge';
import { AnnotationCard, CommentComposer, annotationsForHunk } from './DiffAnnotationCard';
import { DiffLineRow, SplitCell, hunkStats } from './DiffLineRow';
import { copy } from './diffViewerCopy';
import type { DiffAIAnchor, DiffAnnotation, DiffViewMode, HunkStatus } from './DiffViewer';
import type { DiffSearchMatch } from './diffViewerUtils';

export function DiffHunkBlock({
  hunk,
  index,
  status,
  language,
  filePath,
  highlight,
  isDark,
  viewMode,
  flash,
  annotations,
  onAccept,
  onRevert,
  workspaceChanges,
  onAddComment,
  onSendToAI,
  searchQuery,
  searchMatchIndex,
  searchMatches,
  onResolveAnnotation,
}: {
  hunk: DiffLine[];
  index: number;
  status?: HunkStatus;
  language: AppSettings['language'];
  filePath: string;
  highlight: boolean;
  isDark: boolean;
  viewMode: DiffViewMode;
  flash: boolean;
  annotations?: DiffAnnotation[];
  onAccept?: () => void;
  onRevert?: () => void;
  workspaceChanges?: boolean;
  onAddComment?: (anchor: { hunkIndex: number; line?: number }, text: string) => void;
  onSendToAI?: (anchor: DiffAIAnchor, text: string) => void;
  searchQuery?: string;
  searchMatchIndex?: number;
  searchMatches?: Map<DiffLine, DiffSearchMatch[]>;
  onResolveAnnotation?: (annotation: DiffAnnotation, resolved: boolean) => void;
}) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const header = hunk.find((line) => line.type === 'hunk-header');
  const lines = useMemo(() => hunk.filter((line) => line.type !== 'hunk-header'), [hunk]);
  const stats = hunkStats(hunk);
  const isReverted = status === 'reverted';
  const [commentLine, setCommentLine] = useState<DiffLine | null | undefined>(undefined);
  const [tokensByLine, setTokensByLine] = useState<Map<DiffLine, HighlightToken[]> | null>(null);

  const shikiLang = useMemo(() => languageForFilePath(filePath), [filePath]);

  useEffect(() => {
    if (!highlight || shikiLang === 'plaintext' || lines.length === 0 || lines.length > 800) {
      setTokensByLine(null);
      return;
    }
    let cancelled = false;
    const code = lines.map((line) => line.content).join('\n');
    void shikiTokenizeLines(code, shikiLang, isDark).then((result) => {
      if (cancelled || !result) return;
      const map = new Map<DiffLine, HighlightToken[]>();
      lines.forEach((line, lineIndex) => {
        const tokens = result[lineIndex];
        if (tokens) map.set(line, tokens);
      });
      setTokensByLine(map);
    });
    return () => {
      cancelled = true;
    };
  }, [lines, shikiLang, isDark, highlight]);

  const hunkAnnotations = useMemo(
    () => annotationsForHunk(annotations, index, lines),
    [annotations, index, lines]
  );
  const annotationsByLine = useMemo(() => {
    const map = new Map<DiffLine, DiffAnnotation[]>();
    const rest: DiffAnnotation[] = [];
    for (const annotation of hunkAnnotations) {
      if (annotation.line !== undefined) {
        // Existing annotations use new-side numbers; deleted-only anchors fall back to old.
        const target =
          lines.find((line) => line.newLineNumber === annotation.line) ??
          lines.find((line) => line.oldLineNumber === annotation.line);
        if (target) {
          const list = map.get(target) ?? [];
          list.push(annotation);
          map.set(target, list);
        } else {
          rest.push(annotation);
        }
      } else {
        rest.push(annotation);
      }
    }
    return { map, rest };
  }, [hunkAnnotations, lines]);

  const splitRows = useMemo(
    () => (viewMode === 'split' ? buildSplitRows(lines) : null),
    [viewMode, lines]
  );

  const canComment = Boolean(onAddComment || onSendToAI);
  const lineNumber = (line: DiffLine) =>
    line.type === 'removed' ? line.oldLineNumber : line.newLineNumber;
  const commentLabel = (line: DiffLine) => {
    const old = line.type === 'removed';
    return language === 'zh'
      ? `为${old ? '旧行' : '行'} ${lineNumber(line)} 添加评论`
      : `Add comment on ${old ? 'old line' : 'line'} ${lineNumber(line)}`;
  };
  const renderComposer = () => (
    <CommentComposer
      language={language}
      onSubmit={
        onAddComment
          ? (text) => {
              onAddComment(
                { hunkIndex: index, ...(commentLine ? { line: lineNumber(commentLine) } : {}) },
                text
              );
              setCommentLine(undefined);
            }
          : undefined
      }
      onSendToAI={
        onSendToAI
          ? (text) => {
              const context = hunk
                .map(
                  (line) =>
                    `${line.type === 'added' ? '+' : line.type === 'removed' ? '-' : line.type === 'hunk-header' ? '' : ' '}${line.content}`
                )
                .join('\n');
              const selection = commentLine
                ? `${commentLine.type === 'removed' ? 'Old' : 'New'} line ${lineNumber(commentLine)}: ${commentLine.content}\n`
                : '';
              onSendToAI(
                {
                  filePath,
                  hunkIndex: index,
                  ...(commentLine ? { line: lineNumber(commentLine) } : {}),
                  context: selection + context,
                },
                text
              );
              setCommentLine(undefined);
            }
          : undefined
      }
      onCancel={() => setCommentLine(undefined)}
    />
  );

  const renderAnnotationsForLine = (line?: DiffLine | null) => {
    if (!line) return null;
    const list = annotationsByLine.map.get(line);
    if (!list || list.length === 0) return null;
    return list.map((annotation) => (
      <AnnotationCard
        key={annotation.id}
        annotation={annotation}
        language={language}
        onResolve={onResolveAnnotation}
      />
    ));
  };

  return (
    <div
      data-diff-hunk
      data-diff-hunk-index={index}
      className={`group border-t border-border-subtle transition-shadow first:border-t-0 ${
        isReverted ? 'opacity-45' : ''
      } ${flash ? 'ring-2 ring-inset ring-accent/60' : ''}`}
    >
      <div className="flex min-w-0 items-center justify-between gap-2 bg-control/45 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate font-mono text-[11px] text-accent">
            {header?.content ?? `Hunk ${index + 1}`}
          </span>
          {status && (
            <span
              className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] uppercase ${
                status === 'accepted'
                  ? 'bg-success/10 text-success'
                  : status === 'reverted'
                    ? 'bg-danger/10 text-danger'
                    : 'bg-control text-text-500'
              }`}
            >
              {status}
            </span>
          )}
          {hunkAnnotations.length > 0 ? (
            <span className="shrink-0 rounded-full bg-accent/10 px-1.5 py-0.5 text-[9px] text-accent">
              {hunkAnnotations.length}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          {canComment && (
            <button
              type="button"
              onClick={() => setCommentLine((value) => (value === null ? undefined : null))}
              className="flex h-6 w-6 items-center justify-center rounded text-text-500 hover:bg-control-hover hover:text-text-200"
              title={t.addComment}
              aria-label={t.addComment}
            >
              <MessageSquarePlus size={12} />
            </button>
          )}
          {onAccept && !isReverted && (
            <button
              type="button"
              onClick={onAccept}
              className="flex h-6 w-6 items-center justify-center rounded text-success hover:bg-success/10"
              title={workspaceChanges ? t.stageHunk : t.acceptHunk}
              aria-label={workspaceChanges ? t.stageHunk : t.acceptHunk}
            >
              <Check size={12} />
            </button>
          )}
          {onRevert && !isReverted && (
            <button
              type="button"
              onClick={onRevert}
              className="flex h-6 w-6 items-center justify-center rounded text-danger hover:bg-danger/10"
              title={workspaceChanges ? t.workspaceRevertHunk : t.revertHunk}
              aria-label={workspaceChanges ? t.workspaceRevertHunk : t.revertHunk}
            >
              <RotateCcw size={12} />
            </button>
          )}
          <DiffStatBadge
            additions={stats.additions}
            deletions={stats.deletions}
            className="shrink-0 text-[10px]"
          />
        </div>
      </div>
      {viewMode === 'split' && splitRows ? (
        <div data-diff-split-view>
          {splitRows.map((row, rowIndex) => (
            <Fragment key={rowIndex}>
              <div
                className="grid grid-cols-2 divide-x divide-border-subtle"
                data-diff-new-line={row.right?.newLineNumber ?? undefined}
              >
                <SplitCell
                  line={row.left}
                  tokens={row.left ? tokensByLine?.get(row.left) : undefined}
                  side="old"
                  searchQuery={searchQuery}
                  searchMatchIndex={searchMatchIndex}
                  searchMatches={row.left ? searchMatches?.get(row.left) : undefined}
                  onComment={
                    canComment && row.left?.type === 'removed' && lineNumber(row.left) !== undefined
                      ? () => setCommentLine(row.left!)
                      : undefined
                  }
                  commentLabel={row.left ? commentLabel(row.left) : undefined}
                />
                <SplitCell
                  line={row.right}
                  tokens={row.right ? tokensByLine?.get(row.right) : undefined}
                  side="new"
                  searchQuery={searchQuery}
                  searchMatchIndex={searchMatchIndex}
                  searchMatches={row.right ? searchMatches?.get(row.right) : undefined}
                  onComment={
                    canComment && row.right && lineNumber(row.right) !== undefined
                      ? () => setCommentLine(row.right!)
                      : undefined
                  }
                  commentLabel={row.right ? commentLabel(row.right) : undefined}
                />
              </div>
              {commentLine && (commentLine === row.left || commentLine === row.right)
                ? renderComposer()
                : null}
              {renderAnnotationsForLine(row.left)}
              {row.right !== row.left ? renderAnnotationsForLine(row.right) : null}
            </Fragment>
          ))}
        </div>
      ) : (
        lines.map((line, lineIndex) => (
          <Fragment key={lineIndex}>
            <DiffLineRow
              line={line}
              tokens={tokensByLine?.get(line)}
              searchQuery={searchQuery}
              searchMatchIndex={searchMatchIndex}
              searchMatches={searchMatches?.get(line)}
              onComment={
                canComment && lineNumber(line) !== undefined
                  ? () => setCommentLine(line)
                  : undefined
              }
              commentLabel={commentLabel(line)}
            />
            {commentLine === line ? renderComposer() : null}
            {renderAnnotationsForLine(line)}
          </Fragment>
        ))
      )}
      {annotationsByLine.rest.map((annotation) => (
        <AnnotationCard
          key={annotation.id}
          annotation={annotation}
          language={language}
          onResolve={onResolveAnnotation}
        />
      ))}
      {commentLine === null && canComment ? renderComposer() : null}
    </div>
  );
}
