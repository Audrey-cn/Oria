import { useState } from 'react';
import type { AppSettings } from '../../../types';
import type { DiffLine } from '../model';
import { copy } from './diffViewerCopy';
import type { DiffAnnotation } from './DiffViewer';

export function severityTone(annotation: DiffAnnotation) {
  if (annotation.source === 'comment') return 'text-accent';
  if (annotation.severity === 'critical') return 'text-danger';
  if (annotation.severity === 'warning') return 'text-warning';
  return 'text-text-400';
}

export function AnnotationCard({
  annotation,
  language,
  onResolve,
}: {
  annotation: DiffAnnotation;
  language: AppSettings['language'];
  onResolve?: (annotation: DiffAnnotation, resolved: boolean) => void;
}) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  return (
    <div
      data-diff-annotation
      data-diff-annotation-source={annotation.source}
      className={`mx-2 my-1 rounded-md border border-border-subtle bg-panel/80 px-2 py-1.5 text-[11px] leading-4 ${
        annotation.resolved ? 'opacity-55' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <span className={`font-medium ${severityTone(annotation)}`}>{annotation.title}</span>
          <span className="ml-1.5 rounded-full bg-control px-1.5 py-px text-[9px] uppercase text-text-500">
            {annotation.source === 'comment' ? t.commentLabel : t.findingLabel}
          </span>
          {annotation.line !== undefined ? (
            <span className="ml-1 text-[10px] text-text-500">L{annotation.line}</span>
          ) : null}
          {annotation.description ? (
            <p className="mt-0.5 text-text-400">{annotation.description}</p>
          ) : null}
          {annotation.suggestion ? (
            <p className="mt-0.5 text-text-500">💡 {annotation.suggestion}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {annotation.resolved ? (
            <span className="rounded-full bg-success/10 px-1.5 py-0.5 text-[9px] uppercase text-success">
              {t.resolved}
            </span>
          ) : null}
          {onResolve ? (
            <button
              type="button"
              onClick={() => onResolve(annotation, !annotation.resolved)}
              className="inline-flex h-5 items-center rounded px-1.5 text-[9px] text-text-500 hover:bg-control-hover hover:text-text-200"
            >
              {annotation.resolved ? t.reopen : t.resolve}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function CommentComposer({
  language,
  onSubmit,
  onSendToAI,
  onCancel,
}: {
  language: AppSettings['language'];
  onSubmit?: (text: string) => void;
  onSendToAI?: (text: string) => void;
  onCancel: () => void;
}) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const [text, setText] = useState('');
  return (
    <div
      data-diff-comment-composer
      className="mx-2 my-1.5 rounded-md border border-border-subtle bg-panel/80 p-1.5"
    >
      <textarea
        aria-label={t.addComment}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={t.commentPlaceholder}
        rows={2}
        autoFocus
        className="w-full resize-none rounded border border-border-subtle bg-control px-1.5 py-1 font-sans text-[11px] leading-4 text-text-200 outline-none focus:border-accent"
      />
      <div className="mt-1 flex justify-end gap-1">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-6 items-center rounded px-2 text-[10px] text-text-500 hover:bg-control-hover"
        >
          {t.commentCancel}
        </button>
        {onSubmit && (
          <button
            type="button"
            disabled={!text.trim()}
            onClick={() => {
              const trimmed = text.trim();
              if (trimmed) onSubmit(trimmed);
            }}
            className="inline-flex h-6 items-center rounded bg-accent/15 px-2 text-[10px] text-accent hover:bg-accent/25 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {t.commentSubmit}
          </button>
        )}
        {onSendToAI && (
          <button
            type="button"
            disabled={!text.trim()}
            onClick={() => {
              const trimmed = text.trim();
              if (trimmed) onSendToAI(trimmed);
            }}
            className="inline-flex h-6 items-center rounded bg-accent/15 px-2 text-[10px] text-accent hover:bg-accent/25 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {t.sendToAI}
          </button>
        )}
      </div>
    </div>
  );
}

export function annotationsForHunk(
  annotations: DiffAnnotation[] | undefined,
  hunkIndex: number,
  lines: DiffLine[]
): DiffAnnotation[] {
  if (!annotations || annotations.length === 0) return [];
  const newLineNumbers = lines
    .map((line) => line.newLineNumber)
    .filter((value): value is number => value !== undefined);
  const minLine = newLineNumbers.length ? Math.min(...newLineNumbers) : undefined;
  const maxLine = newLineNumbers.length ? Math.max(...newLineNumbers) : undefined;
  return annotations.filter((annotation) => {
    if (annotation.hunkIndex !== undefined) return annotation.hunkIndex === hunkIndex;
    if (annotation.line !== undefined && minLine !== undefined && maxLine !== undefined) {
      return annotation.line >= minLine && annotation.line <= maxLine;
    }
    return false;
  });
}
