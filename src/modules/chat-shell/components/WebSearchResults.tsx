import { ExternalLink, Globe2 } from 'lucide-react';
import type { AppSettings } from '../../../types';

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet?: string;
}

const MAX_RESULTS = 8;

const copy = {
  zh: { label: '搜索结果' },
  en: { label: 'Search results' },
} satisfies Record<string, { label: string }>;

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function firstString(source: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function toSearchItem(entry: unknown): WebSearchResultItem | null {
  if (!entry || typeof entry !== 'object') return null;
  const record = entry as Record<string, unknown>;
  const url = firstString(record, ['url', 'link', 'href', 'source']);
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const title = firstString(record, ['title', 'name', 'heading']) || domainOf(url);
  const snippet = firstString(record, ['snippet', 'description', 'content', 'text', 'summary']);
  return { title, url, snippet };
}

function dedupe(items: WebSearchResultItem[]): WebSearchResultItem[] {
  const seen = new Set<string>();
  const result: WebSearchResultItem[] = [];
  for (const item of items) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    result.push(item);
  }
  return result;
}

/**
 * Best-effort extraction of citation-like results from a web-search tool result.
 * Handles JSON arrays / `{ results | items | data: [...] }`, markdown links and
 * bare URLs. Returns [] when nothing usable is found so callers can fall back to
 * the generic result block.
 */
export function parseWebSearchResults(raw: string | undefined): WebSearchResultItem[] {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const data = JSON.parse(trimmed) as unknown;
      const container = data as Record<string, unknown> | unknown[];
      const arr = Array.isArray(container)
        ? container
        : Array.isArray((container as Record<string, unknown>).results)
          ? ((container as Record<string, unknown>).results as unknown[])
          : Array.isArray((container as Record<string, unknown>).items)
            ? ((container as Record<string, unknown>).items as unknown[])
            : Array.isArray((container as Record<string, unknown>).data)
              ? ((container as Record<string, unknown>).data as unknown[])
              : [];
      const items = arr
        .map(toSearchItem)
        .filter((item): item is WebSearchResultItem => Boolean(item));
      if (items.length) return dedupe(items).slice(0, MAX_RESULTS);
    } catch {
      // Fall through to text parsing.
    }
  }

  const items: WebSearchResultItem[] = [];
  const markdownLink = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = markdownLink.exec(trimmed))) {
    items.push({ title: match[1].trim(), url: match[2].trim() });
  }
  if (items.length === 0) {
    const bareUrl = /https?:\/\/[^\s)>\]]+/g;
    let bare: RegExpExecArray | null;
    while ((bare = bareUrl.exec(trimmed))) {
      items.push({ title: domainOf(bare[0]), url: bare[0] });
    }
  }
  return dedupe(items).slice(0, MAX_RESULTS);
}

interface WebSearchResultsProps {
  results: WebSearchResultItem[];
  language: AppSettings['language'];
}

export function WebSearchResults({ results, language }: WebSearchResultsProps) {
  if (results.length === 0) return null;
  const t = copy[language === 'zh' ? 'zh' : 'en'];

  return (
    <details data-web-search-results className="space-y-1.5">
      <summary className="cursor-pointer rounded text-xs font-medium text-text-400">
        {t.label} · {results.length}
      </summary>
      <div className="space-y-1">
        {results.map((item, index) => (
          <a
            key={`${item.url}:${index}`}
            href={item.url}
            target="_blank"
            rel="noreferrer noopener"
            className="group block rounded-md bg-control/50 px-2.5 py-2 transition-colors hover:bg-control-hover"
          >
            <div className="flex items-center gap-1.5">
              <Globe2 size={12} className="shrink-0 text-text-500" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-accent group-hover:underline">
                {item.title}
              </span>
              <ExternalLink
                size={12}
                className="shrink-0 text-text-500 opacity-0 transition-opacity group-hover:opacity-70"
              />
            </div>
            <div className="mt-0.5 truncate text-[10px] text-text-500">{domainOf(item.url)}</div>
            {item.snippet ? (
              <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-text-400">
                {item.snippet}
              </p>
            ) : null}
          </a>
        ))}
      </div>
    </details>
  );
}
