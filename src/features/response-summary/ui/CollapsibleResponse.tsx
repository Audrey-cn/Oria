import { useMemo, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, ListTree } from 'lucide-react';
import { summarizeResponse, type ResponseSummaryOptions } from '../model/summarizeResponse';

interface CollapsibleResponseProps {
  /** Raw assistant markdown — used only to decide/derive the summary. */
  content: string;
  language: string;
  /** Whether the full response is currently expanded. */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** The fully-rendered response (e.g. a MarkdownRenderer) shown when expanded. */
  children: ReactNode;
  options?: ResponseSummaryOptions;
}

const copy = {
  zh: { outline: '大纲', expand: '展开全文', collapse: '收起', chars: (n: number) => `约 ${n} 字` },
  en: {
    outline: 'Outline',
    expand: 'Show full response',
    collapse: 'Collapse',
    chars: (n: number) => `${n} chars`,
  },
} as const;

/**
 * Collapses a long assistant response behind an extractive summary (title +
 * outline + preview) with an expand toggle. Short responses render their
 * children directly. The full text is never mutated — it still flows into the
 * model context elsewhere; this only controls what the reader sees first.
 */
export function CollapsibleResponse({
  content,
  language,
  expanded = true,
  onExpandedChange,
  children,
  options,
}: CollapsibleResponseProps) {
  const t = copy[language?.toLowerCase().startsWith('zh') ? 'zh' : 'en'];
  const summary = useMemo(() => summarizeResponse(content, options), [content, options]);

  if (!summary.shouldCollapse) return <>{children}</>;

  if (expanded) {
    return (
      <div>
        <button
          type="button"
          onClick={() => onExpandedChange?.(false)}
          className="mb-2 inline-flex items-center gap-1 text-xs text-text-400 transition-colors hover:text-text-100"
        >
          <ChevronUp size={13} />
          {t.collapse}
        </button>
        {children}
      </div>
    );
  }

  return (
    <div className="rounded-[10px] bg-control/45 p-3">
      <div className="text-[14px] font-medium leading-5 text-text-100">{summary.title}</div>
      {summary.outline.length > 1 ? (
        <div className="mt-2 flex flex-col gap-1">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-500">
            <ListTree size={12} />
            <span>{t.outline}</span>
          </div>
          <ul className="ml-0.5 flex flex-col gap-0.5">
            {summary.outline.map((item, i) => (
              <li key={`${i}-${item}`} className="truncate text-xs text-text-400">
                · {item}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-1 line-clamp-3 text-xs leading-5 text-text-400">{summary.preview}</p>
      )}
      <button
        type="button"
        onClick={() => onExpandedChange?.(true)}
        className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent transition-colors hover:text-accent-hover"
      >
        <ChevronDown size={13} />
        {t.expand}
        <span className="text-text-500">· {t.chars(summary.charCount)}</span>
      </button>
    </div>
  );
}
