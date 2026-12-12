/**
 * ReasoningBlock — 推理文本折叠/展开组件
 */

import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Brain } from 'lucide-react';

type Props = {
  text: string;
  defaultExpanded?: boolean;
};

export function ReasoningBlock({ text, defaultExpanded = false }: Props): ReactNode {
  const [expanded, setExpanded] = useState(defaultExpanded);

  return (
    <div className="rounded-lg border border-border-subtle bg-amber-50/40 dark:bg-amber-950/10">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left transition hover:bg-amber-50/60 dark:hover:bg-amber-950/20"
      >
        <span className="shrink-0 text-text-500">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </span>
        <Brain className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-500" />
        <span className="text-[12px] font-medium text-text-300">推理过程</span>
        <span className="ml-auto text-[10px] text-text-500">{expanded ? '收起' : '展开'}</span>
      </button>

      {expanded && (
        <div className="border-t border-border-subtle px-2.5 py-2">
          <div className="prose prose-sm max-w-none text-[12px] leading-5 text-text-400 dark:prose-invert">
            {text}
          </div>
        </div>
      )}
    </div>
  );
}
