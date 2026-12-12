import { Wrench } from 'lucide-react';
import { isLocalPreviewUrl } from '../../../shared/lib/browserUrls';

import {
  oriaCoreConsoleLevel,
  type OriaCorePreviewConsoleEntry,
} from '../hooks/useOriaCorePreviewConsole';
import { buildOriaCoreConsoleErrorSummary } from '../model/preview-console-summary';

export function ConsoleErrorAction({
  language,
  entries,
  target,
  source,
  onSendToAI,
}: {
  language: 'zh' | 'en';
  entries: OriaCorePreviewConsoleEntry[];
  target: string;
  source?: string;
  onSendToAI?(summary: string): void;
}) {
  if (
    !onSendToAI ||
    !isLocalPreviewUrl(target) ||
    !entries.some((entry) => oriaCoreConsoleLevel(entry.level) === 'error')
  )
    return null;
  const label = language === 'zh' ? '发给 AI 修复' : 'Send console errors to AI';
  return (
    <button
      type="button"
      data-oria-core-console-send-to-ai
      aria-label={label}
      title={label}
      className="flex h-7 max-w-40 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] text-text-400 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-accent"
      onClick={() => {
        const summary = buildOriaCoreConsoleErrorSummary(target, entries, source);
        if (summary) onSendToAI(summary);
      }}
    >
      <Wrench size={12} className="shrink-0" />
      <span className="truncate">{language === 'zh' ? label : 'Fix errors'}</span>
    </button>
  );
}
