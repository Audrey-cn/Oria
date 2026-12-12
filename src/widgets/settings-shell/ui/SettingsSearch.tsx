import { Search, X } from 'lucide-react';
import type { KeyboardEvent, RefObject } from 'react';

import type { SettingsDestination, SettingsNavItem } from '../model/types';
import { settingsNavIconFor, settingsNavItemClassName } from './SettingsNavigation';

interface SettingsSearchProps {
  query: string;
  onQueryChange(query: string): void;
  labels: { searchSettings: string; searchPlaceholder: string; clearSearch: string };
  inputRef?: RefObject<HTMLInputElement | null>;
  onInputKeyDown?(event: KeyboardEvent<HTMLInputElement>): void;
}

// 镜像自 Codex v26.818.41509 · settings-page-D-6MG6rZ.js 设置内搜索（xn/Ve SearchInput）
// Preserve the search behavior while matching the Settings rail's glass surface.
export function SettingsSearch({
  query,
  onQueryChange,
  labels,
  inputRef,
  onInputKeyDown,
}: SettingsSearchProps) {
  return (
    <div className="mb-5 flex shrink-0 items-center gap-2">
      <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border-subtle bg-control/60 px-3 shadow-[inset_0_1px_0_rgb(255_255_255_/_0.03)] backdrop-blur-xl transition-colors focus-within:border-accent/30 focus-within:ring-2 focus-within:ring-accent/10 hover:border-border">
        <Search aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-text-500" />
        <input
          ref={inputRef}
          type="text"
          role="searchbox"
          aria-label={labels.searchSettings}
          placeholder={labels.searchPlaceholder}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onInputKeyDown}
          className="min-w-0 flex-1 bg-transparent text-sm leading-[18px] text-text-100 outline-none placeholder:text-text-500"
        />
        {query.length > 0 ? (
          <button
            type="button"
            aria-label={labels.clearSearch}
            onClick={() => onQueryChange('')}
            className="flex shrink-0 cursor-pointer items-center justify-center rounded-md p-0.5 text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            <X aria-hidden="true" className="icon-sm" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

interface SettingsSearchResultItem extends SettingsNavItem {
  /** 所属面板标题；与 label 不同时按 Codex Sn 渲染面板头 + 嵌套结果行。 */
  panelLabel?: string;
  /** 行级目标（data-settings-row-id 跳转锚）。 */
  rowId?: string;
}

interface SettingsSearchResultsProps {
  results: readonly SettingsSearchResultItem[];
  highlightedIndex: number;
  labels: { noResults: string };
  onHoverResult(index: number): void;
  onNavigate(destination: SettingsDestination, rowId?: string): void;
}

// 镜像自 Codex v26.818.41509 · 搜索结果内嵌列表（Sn，§3.2）：结果替换导航列表，
// 顶层结果行 = 图标 + 截断 label；空态文案 settings.search.noResults（R1）。
export function SettingsSearchResults({
  results,
  highlightedIndex,
  labels,
  onHoverResult,
  onNavigate,
}: SettingsSearchResultsProps) {
  if (results.length === 0) {
    return <p className="px-2 pt-2 text-sm text-text-400">{labels.noResults}</p>;
  }
  return (
    <div className="flex flex-col gap-3 pt-1">
      {results.map((result, index) => {
        const Icon = settingsNavIconFor(result.id);
        const nested = result.panelLabel != null && result.panelLabel !== result.label;
        const resultKey = result.rowId ?? result.id;
        const row = (
          <button
            key={resultKey}
            type="button"
            data-settings-search-result={resultKey}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => onHoverResult(index)}
            onClick={() => onNavigate(result.destination, result.rowId)}
            className={`${settingsNavItemClassName(index === highlightedIndex)} ${nested ? 'ps-8' : ''}`}
          >
            {nested ? null : (
              <span className="flex w-4 shrink-0 items-center justify-center">
                <Icon aria-hidden="true" className="icon-sm" />
              </span>
            )}
            <span className="min-w-0 truncate">{result.label}</span>
          </button>
        );
        if (!nested) return row;
        return (
          <div key={resultKey} className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2 px-3 py-1 text-xs font-medium text-text-500">
              <span className="flex w-4 shrink-0 items-center justify-center">
                <Icon aria-hidden="true" className="icon-sm" />
              </span>
              <span className="min-w-0 truncate">{result.panelLabel}</span>
            </div>
            {row}
          </div>
        );
      })}
    </div>
  );
}
