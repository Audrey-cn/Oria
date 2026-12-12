import { ChevronDown, ChevronUp, Copy, Trash2 } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import {
  formatOriaCoreConsoleEntry,
  oriaCoreConsoleLevel,
  type OriaCoreConsoleLevel,
  type OriaCorePreviewConsoleEntry,
} from '../hooks/useOriaCorePreviewConsole';

interface PreviewConsoleProps {
  language: 'zh' | 'en';
  entries: OriaCorePreviewConsoleEntry[];
  onClear(): void;
  expanded?: boolean;
  onExpandedChange?(expanded: boolean): void;
  action?: ReactNode;
  onError?(message: string): void;
  onSendSelected?(summary: string): void;
}

const copy = {
  zh: {
    title: '控制台',
    expand: '展开控制台',
    collapse: '收起控制台',
    copyAll: '复制全部',
    clear: '清空',
    empty: '预览页面还没有控制台输出。',
  },
  en: {
    title: 'Console',
    expand: 'Expand console',
    collapse: 'Collapse console',
    copyAll: 'Copy all',
    clear: 'Clear',
    empty: 'The preview page has not logged anything yet.',
  },
} as const;

const levelBadgeClass: Record<OriaCoreConsoleLevel, string> = {
  log: 'text-text-500',
  info: 'text-accent',
  warn: 'text-warning',
  error: 'text-danger',
};

async function writeClipboard(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
  await navigator.clipboard.writeText(text);
  return true;
}

/**
 * Docked console for the URL preview. Sits under the BrowserView host inside
 * the preview pane; expanding it shrinks the host, and the existing
 * ResizeObserver bounds machinery re-fits the native view automatically.
 */
export function PreviewConsole({
  language,
  entries,
  onClear,
  expanded: controlledExpanded,
  onExpandedChange,
  action,
  onError,
  onSendSelected,
}: PreviewConsoleProps) {
  const text = copy[language];
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = controlledExpanded ?? localExpanded;
  const listRef = useRef<HTMLDivElement>(null);
  const [levelFilter, setLevelFilter] = useState<'all' | 'error' | 'warn'>('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const visibleEntries = useMemo(() => {
    const query = search.trim().toLowerCase();
    return entries.filter(
      (entry) =>
        (levelFilter === 'all' || oriaCoreConsoleLevel(entry.level) === levelFilter) &&
        (!query || formatOriaCoreConsoleEntry(entry).toLowerCase().includes(query))
    );
  }, [entries, levelFilter, search]);
  const selectedEntries = entries.filter((entry) => selected.has(entry.id));
  useEffect(() => {
    const ids = new Set(entries.map((entry) => entry.id));
    setSelected((current) => {
      const next = new Set([...current].filter((id) => ids.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [entries]);
  const toggleSelected = (id: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Keep the tail pinned while expanded so fresh output stays visible.
  useEffect(() => {
    if (!expanded) return;
    const node = listRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [entries, expanded]);

  const copyAll = () => {
    void writeClipboard(entries.map(formatOriaCoreConsoleEntry).join('\n'))
      .then((copied) => {
        if (!copied) onError?.(language === 'zh' ? '剪贴板不可用' : 'Clipboard is unavailable.');
      })
      .catch((error) => onError?.(error instanceof Error ? error.message : String(error)));
  };

  return (
    <div
      data-oria-core-preview-console
      className="flex shrink-0 flex-col overflow-hidden border-t border-border-subtle bg-panel"
    >
      <div className="flex h-8 shrink-0 items-center gap-1 px-2">
        <button
          type="button"
          data-oria-core-preview-console-toggle
          aria-expanded={expanded}
          aria-label={expanded ? text.collapse : text.expand}
          onClick={() => (onExpandedChange ?? setLocalExpanded)(!expanded)}
          className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left text-[11px] font-medium text-text-300 hover:bg-control-hover hover:text-text-100"
        >
          {expanded ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
          <span className="truncate">{text.title}</span>
          <span
            data-oria-core-preview-console-count
            className="shrink-0 rounded bg-control px-1 text-[10px] text-text-500"
          >
            {entries.length}
          </span>
        </button>
        {action}
        <button
          type="button"
          data-oria-core-preview-console-copy
          onClick={copyAll}
          disabled={entries.length === 0}
          aria-label={text.copyAll}
          title={text.copyAll}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-400 hover:bg-control-hover hover:text-text-100 disabled:opacity-40"
        >
          <Copy size={12} />
        </button>
        <button
          type="button"
          data-oria-core-preview-console-clear
          onClick={onClear}
          disabled={entries.length === 0}
          aria-label={text.clear}
          title={text.clear}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-400 hover:bg-control-hover hover:text-text-100 disabled:opacity-40"
        >
          <Trash2 size={12} />
        </button>
      </div>
      {expanded ? (
        <>
          <div className="flex flex-wrap items-center gap-1 border-t border-border-subtle px-2 py-1">
            {(['all', 'error', 'warn'] as const).map((level) => (
              <button
                key={level}
                type="button"
                aria-pressed={levelFilter === level}
                onClick={() => setLevelFilter(level)}
                className={`rounded px-2 py-1 text-[10px] ${levelFilter === level ? 'bg-control-active text-text-100' : 'text-text-500 hover:bg-control-hover'}`}
              >
                {level === 'all'
                  ? language === 'zh'
                    ? '全部'
                    : 'All'
                  : level === 'error'
                    ? 'Error'
                    : 'Warn'}
              </button>
            ))}
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label={language === 'zh' ? '搜索控制台' : 'Search console'}
              placeholder={language === 'zh' ? '搜索' : 'Search'}
              className="min-w-20 flex-1 rounded border border-border-subtle bg-control px-2 py-1 text-[11px] text-text-200 outline-none focus:border-accent/50"
            />
            {onSendSelected ? (
              <button
                type="button"
                disabled={selectedEntries.length === 0}
                onClick={() => {
                  onSendSelected(selectedEntries.map(formatOriaCoreConsoleEntry).join('\n'));
                  setSelected(new Set());
                }}
                className="rounded px-2 py-1 text-[10px] text-accent hover:bg-accent/10 disabled:opacity-40"
              >
                {language === 'zh' ? '发送所选到对话' : 'Send selected to chat'} (
                {selectedEntries.length})
              </button>
            ) : null}
          </div>
          <div
            ref={listRef}
            data-oria-core-preview-console-list
            className="h-56 overflow-y-auto border-t border-border-subtle px-2 py-1 font-mono text-[11px] leading-5"
          >
            {visibleEntries.length === 0 ? (
              <div className="px-1 py-2 text-text-500">{text.empty}</div>
            ) : (
              visibleEntries.map((entry) => {
                const level = oriaCoreConsoleLevel(entry.level);
                return (
                  <label
                    key={entry.id}
                    data-oria-core-console-entry={level}
                    className={`flex cursor-pointer items-baseline gap-2 whitespace-pre-wrap break-words rounded px-1 ${selected.has(entry.id) ? 'bg-accent/10' : 'hover:bg-control-hover'}`}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(entry.id)}
                      onChange={() => toggleSelected(entry.id)}
                      aria-label={`${language === 'zh' ? '选择' : 'Select'} ${entry.message}`}
                      className="shrink-0 accent-accent"
                    />
                    <span className={`shrink-0 uppercase tracking-wide ${levelBadgeClass[level]}`}>
                      {level}
                    </span>
                    <span className="min-w-0 flex-1 text-text-200">{entry.message}</span>
                    {entry.sourceId ? (
                      <span className="shrink-0 text-[10px] text-text-500">
                        {entry.sourceId}:{entry.line}
                      </span>
                    ) : null}
                  </label>
                );
              })
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
