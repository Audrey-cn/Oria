import { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { tLang } from '../../../shared/i18n';
import { IconButton } from '../../../shared/ui';
import type { AppSettings } from '../../../types';

export interface ThreadFindBarProps {
  language: AppSettings['language'];
  query: string;
  matchCount: number;
  /** 1-based index of the active match, 0 when none is selected. */
  activeIndex: number;
  /** Incremented whenever the host wants the input refocused (e.g. Cmd+F again). */
  focusToken: number;
  onQueryChange: (value: string) => void;
  onStep: (forward: boolean) => void;
  onClose: () => void;
}

// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// threadFindBar 镜像（B5-1）：7 键文案逐字转录 zh-CN bundle；组件与步进逻辑重写。
/** Codex-style in-thread find bar, floating over the message list bottom. */
export function ThreadFindBar({
  language,
  query,
  matchCount,
  activeIndex,
  focusToken,
  onQueryChange,
  onStep,
  onClose,
}: ThreadFindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken]);

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      onStep(!event.shiftKey);
    }
  };

  const hasQuery = query.length > 0;
  // The active match can be 0 right after the query changed mid-stream.
  const shownActive = matchCount > 0 ? Math.max(1, Math.min(activeIndex, matchCount)) : 0;

  return (
    <div
      role="search"
      aria-label={tLang(language, 'threadFindBar.label')}
      className="absolute bottom-3 left-1/2 z-top-layer flex -translate-x-1/2 items-center gap-1 rounded-lg border border-border bg-panel-elevated px-2 py-1.5 shadow-popover"
    >
      <input
        ref={inputRef}
        type="text"
        role="searchbox"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={handleInputKeyDown}
        placeholder={tLang(language, 'threadFindBar.placeholder')}
        aria-label={tLang(language, 'threadFindBar.placeholder')}
        className="h-7 w-56 rounded bg-transparent px-2 text-sm text-text-100 outline-none placeholder:text-text-400 focus:ring-1 focus:ring-accent/40"
      />
      <span
        aria-live="polite"
        className={`min-w-[3.5rem] select-none whitespace-nowrap text-xs tabular-nums ${
          hasQuery && matchCount === 0 ? 'text-danger' : 'text-text-400'
        }`}
      >
        {hasQuery
          ? matchCount > 0
            ? tLang(language, 'threadFindBar.results', {
                active: String(shownActive),
                matches: String(matchCount),
              })
            : tLang(language, 'threadFindBar.noResults')
          : ''}
      </span>
      <IconButton
        label={tLang(language, 'threadFindBar.previousResult')}
        onClick={() => onStep(false)}
        disabled={!hasQuery}
      >
        <ChevronUp className="h-4 w-4" />
      </IconButton>
      <IconButton
        label={tLang(language, 'threadFindBar.nextResult')}
        onClick={() => onStep(true)}
        disabled={!hasQuery}
      >
        <ChevronDown className="h-4 w-4" />
      </IconButton>
      <IconButton label={tLang(language, 'threadFindBar.close')} onClick={onClose}>
        <X className="h-4 w-4" />
      </IconButton>
    </div>
  );
}
