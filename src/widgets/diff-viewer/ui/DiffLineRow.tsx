import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import type { DiffLine } from '../model';
import type { HighlightToken } from '../../../shared/services/shikiHighlighter';
import { lineSearchMatches, type DiffSearchMatch } from './diffViewerUtils';

interface LineSearchProps {
  searchQuery?: string;
  searchMatchIndex?: number;
  searchMatches?: DiffSearchMatch[];
}

export function LineContent({
  line,
  tokens,
  fallbackClass,
  searchQuery,
  searchMatchIndex,
  searchMatches,
}: {
  line: DiffLine;
  tokens?: HighlightToken[];
  fallbackClass: string;
} & LineSearchProps) {
  const matches = searchMatches ?? lineSearchMatches(line.content, searchQuery ?? '');
  const renderRange = (start: number, end: number): ReactNode => {
    if (!tokens?.length) return line.content.slice(start, end);
    let offset = 0;
    return tokens.map((token, index) => {
      const tokenStart = offset;
      offset += token.content.length;
      const from = Math.max(start, tokenStart);
      const to = Math.min(end, offset);
      return from < to ? (
        <span key={index} style={token.color ? { color: token.color } : undefined}>
          {token.content.slice(from - tokenStart, to - tokenStart)}
        </span>
      ) : null;
    });
  };
  const content: ReactNode[] = [];
  let offset = 0;
  for (const match of matches) {
    if (offset < match.start)
      content.push(<span key={`before-${match.index}`}>{renderRange(offset, match.start)}</span>);
    content.push(
      <mark
        key={`match-${match.index}`}
        data-diff-search-match={match.index}
        data-diff-search-active={match.index === searchMatchIndex ? 'true' : undefined}
        className={`rounded-sm text-inherit ${match.index === searchMatchIndex ? 'bg-warning/50 ring-1 ring-warning' : 'bg-warning/25'}`}
      >
        {renderRange(match.start, match.end)}
      </mark>
    );
    offset = match.end;
  }
  if (offset < line.content.length)
    content.push(<span key="tail">{renderRange(offset, line.content.length)}</span>);
  return (
    <span
      className={`${tokens?.length ? '' : fallbackClass} min-w-0 whitespace-pre-wrap break-words pr-3`}
    >
      {content}
    </span>
  );
}

export function lineToneClasses(line: DiffLine | null) {
  if (!line) return { bg: 'border-l-2 border-transparent bg-control/20', text: 'text-text-500' };
  if (line.type === 'added')
    return { bg: 'border-l-2 border-success/50 bg-success/5', text: 'text-success' };
  if (line.type === 'removed')
    return { bg: 'border-l-2 border-danger/50 bg-danger/5', text: 'text-danger' };
  return { bg: 'border-l-2 border-transparent', text: 'text-text-400' };
}

function LineCommentButton({ label, onClick }: { label?: string; onClick?: () => void }) {
  return onClick ? (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="absolute left-0 top-0.5 z-10 flex h-4 w-4 items-center justify-center rounded bg-accent text-accent-fg opacity-0 transition-opacity hover:opacity-100 focus:opacity-100 group-hover/line:opacity-100"
    >
      <Plus size={12} />
    </button>
  ) : null;
}

interface LineCommentProps {
  onComment?: () => void;
  commentLabel?: string;
}

export function DiffLineRow({
  line,
  tokens,
  onComment,
  commentLabel,
  ...search
}: {
  line: DiffLine;
  tokens?: HighlightToken[];
} & LineSearchProps &
  LineCommentProps) {
  const tone = lineToneClasses(line);
  const prefix = line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
  return (
    <div
      data-diff-line-row
      data-diff-new-line={line.newLineNumber ?? undefined}
      data-diff-old-line={line.oldLineNumber ?? undefined}
      className={`group/line relative grid grid-cols-[3rem_3rem_1.25rem_minmax(0,1fr)] font-mono text-[11px] leading-5 ${tone.bg}`}
    >
      <LineCommentButton label={commentLabel} onClick={onComment} />
      <span className="select-none pr-2 text-right text-text-500">{line.oldLineNumber ?? ''}</span>
      <span className="select-none pr-2 text-right text-text-500">{line.newLineNumber ?? ''}</span>
      <span className={`select-none text-center ${tone.text}`}>{prefix}</span>
      <LineContent line={line} tokens={tokens} fallbackClass={tone.text} {...search} />
    </div>
  );
}

export function SplitCell({
  line,
  tokens,
  side,
  onComment,
  commentLabel,
  ...search
}: {
  line: DiffLine | null;
  tokens?: HighlightToken[];
  side: 'old' | 'new';
} & LineSearchProps &
  LineCommentProps) {
  const tone = lineToneClasses(line);
  const lineNumber = line ? (side === 'old' ? line.oldLineNumber : line.newLineNumber) : undefined;
  return (
    <div
      data-diff-old-line={side === 'old' ? lineNumber : undefined}
      data-diff-new-line={side === 'new' ? lineNumber : undefined}
      className={`group/line relative grid min-w-0 grid-cols-[2.75rem_minmax(0,1fr)] font-mono text-[11px] leading-5 ${tone.bg}`}
    >
      <LineCommentButton label={commentLabel} onClick={line ? onComment : undefined} />
      <span className="select-none pr-2 text-right text-text-500">{lineNumber ?? ''}</span>
      {line ? (
        <LineContent line={line} tokens={tokens} fallbackClass={tone.text} {...search} />
      ) : (
        <span />
      )}
    </div>
  );
}

export function hunkStats(hunk: DiffLine[]) {
  return hunk.reduce(
    (stats, line) => {
      if (line.type === 'added') stats.additions += 1;
      if (line.type === 'removed') stats.deletions += 1;
      return stats;
    },
    { additions: 0, deletions: 0 }
  );
}
