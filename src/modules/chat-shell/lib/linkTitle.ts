/**
 * Renderer-side link-title consumer for the F20 bridge. Ported from the
 * official Hermes Desktop `external-link.tsx` resolver shape: process-lifetime
 * cache, in-flight dedupe, and subscribers so every URL chip repaints off one
 * lookup. Fail-closed: no bridge, non-http(s), or localhost all resolve to ''.
 */
import { useEffect, useMemo, useState } from 'react';

const titleCache = new Map<string, string>();
const titleInflight = new Map<string, Promise<string>>();
const titleSubs = new Map<string, Set<(value: string) => void>>();

const DOMAIN_RE = /^(?:www\.)?[a-z0-9](?:[a-z0-9-]*\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s]*)?$/i;
const SKIP_PROTO_RE = /^(?:file|data|mailto|javascript|blob|chrome|about|oriaCore):/i;
const LOCAL_HOST_RE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?$/i;
const ERROR_TITLE_RE =
  /\b(?:access denied|attention required|captcha|error|forbidden|just a moment|not found|request blocked|too many requests)\b/i;

export function normalizeExternalUrl(value: string): string {
  const trimmed = String(value ?? '').trim();

  if (!trimmed || /^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return DOMAIN_RE.test(trimmed) ? `https://${trimmed}` : trimmed;
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(normalizeExternalUrl(value));
  } catch {
    return null;
  }
}

function titleCacheKey(value: string): string {
  const url = parseUrl(value);

  if (!url) {
    return normalizeExternalUrl(value);
  }

  const host = url.hostname.replace(/^www\./i, '').toLowerCase();
  const pathname = url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '') || '/';

  return `${host}${pathname}${url.search || ''}`;
}

export function isTitleFetchable(value: string): boolean {
  if (!value || SKIP_PROTO_RE.test(value)) {
    return false;
  }

  const url = parseUrl(value);

  return Boolean(url && /^https?:$/.test(url.protocol) && !LOCAL_HOST_RE.test(url.host));
}

function bridgeFetchTitle(url: string): Promise<string> {
  const bridge = typeof window === 'undefined' ? undefined : window.electronAPI?.fetchLinkTitle;

  if (!bridge) {
    return Promise.resolve('');
  }

  return bridge(url)
    .then((value) => (value || '').replace(/\s+/g, ' ').trim())
    .then((clean) => (clean && !ERROR_TITLE_RE.test(clean) ? clean : ''))
    .catch(() => '');
}

export function fetchLinkTitle(url: string): Promise<string> {
  const normalized = normalizeExternalUrl(url);
  const key = titleCacheKey(normalized);

  if (!isTitleFetchable(normalized)) {
    return Promise.resolve('');
  }

  const cached = titleCache.get(key);

  if (cached !== undefined) {
    return Promise.resolve(cached);
  }

  const inflight = titleInflight.get(key);

  if (inflight) {
    return inflight;
  }

  const pending = bridgeFetchTitle(normalized).then((safe) => {
    titleCache.set(key, safe);
    titleInflight.delete(key);
    titleSubs.get(key)?.forEach((notify) => notify(safe));

    return safe;
  });

  titleInflight.set(key, pending);

  return pending;
}

export function useLinkTitle(url?: null | string): string {
  const normalized = useMemo(() => (url ? normalizeExternalUrl(url) : ''), [url]);
  const key = useMemo(() => (normalized ? titleCacheKey(normalized) : ''), [normalized]);
  const [title, setTitle] = useState(() => (key ? (titleCache.get(key) ?? '') : ''));

  useEffect(() => {
    setTitle(key ? (titleCache.get(key) ?? '') : '');

    if (!key || !isTitleFetchable(normalized)) {
      return;
    }

    const subs = titleSubs.get(key) ?? new Set<(value: string) => void>();

    subs.add(setTitle);
    titleSubs.set(key, subs);
    void fetchLinkTitle(normalized);

    return () => {
      subs.delete(setTitle);

      if (!subs.size) {
        titleSubs.delete(key);
      }
    };
  }, [key, normalized]);

  return title;
}

export function __resetLinkTitleCache(): void {
  titleCache.clear();
  titleInflight.clear();
  titleSubs.clear();
}
