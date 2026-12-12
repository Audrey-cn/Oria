import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useAppStore } from '../../stores/useAppStore';
import { isChatThreadFindClaimed, isSettingsFindClaimed } from '../hooks/thread-find-claim';
import { tLang } from '../i18n';
import { IconButton } from './IconButton';

/** Debounce between the user stopping typing and issuing the native find. */
const FIND_DEBOUNCE_MS = 200;

/**
 * Floating native find-in-page bar (Cmd/Ctrl+F), mounted once at the app
 * root so it works across all shells. Drives Electron's
 * `webContents.findInPage` through the preload trio (`findInPage`,
 * `stopFindInPage`, `onFoundInPage`), so search covers the rendered page —
 * including virtualized transcripts — with native match highlighting.
 *
 * Key handling:
 * - Cmd/Ctrl+F opens and focuses the bar (global capture handler).
 * - Enter / Shift+Enter step to the next / previous match.
 * - Escape closes the bar, clears highlights, and restores focus.
 * - Clearing the input stops the find and clears highlights.
 */
export function FindInPageBar() {
  const language = useAppStore((s) => s.settings.language);
  const { pathname } = useLocation();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeMatch, setActiveMatch] = useState(0);
  const [matchCount, setMatchCount] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const queryRef = useRef(query);
  queryRef.current = query;

  const stopFind = useCallback(() => {
    void window.electronAPI?.stopFindInPage?.();
  }, []);

  const close = useCallback(() => {
    if (!openRef.current) {
      return;
    }
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    setOpen(false);
    setQuery('');
    setActiveMatch(0);
    setMatchCount(0);
    // Clears both the search and the native highlight/selection in the page.
    stopFind();
    const previous = previousFocusRef.current;
    previousFocusRef.current = null;
    if (previous && previous.isConnected) {
      previous.focus();
    }
  }, [stopFind]);

  const openBar = useCallback(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
    // Small delay so the DOM paints the input before we focus.
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, []);

  const step = useCallback((forward: boolean) => {
    const current = queryRef.current;
    if (!current) {
      return;
    }
    void window.electronAPI?.findInPage?.(current, { forward, findNext: true });
  }, []);

  // Global capture handler: Cmd/Ctrl+F opens (or refocuses) the bar; Escape
  // closes it while open. Capture phase so it wins regardless of which
  // element owns focus (composer textarea, panels, ...).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isMod = event.metaKey || event.ctrlKey;
      const isFind = isMod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f';
      if (event.defaultPrevented || ((isFind || event.key === 'Escape') && isSettingsFindClaimed()))
        return;
      if (isFind) {
        // The chat thread owns the chord while its message list is mounted;
        // leave it to the thread find bar.
        if (isChatThreadFindClaimed()) {
          return;
        }
        event.preventDefault();
        if (openRef.current) {
          inputRef.current?.focus();
          inputRef.current?.select();
        } else {
          openBar();
        }
        return;
      }
      if (event.key === 'Escape' && openRef.current && !isMod) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [close, openBar]);

  // Found-in-page results stream. Mount-scoped, NOT tied to `open`: results
  // for an in-flight search must still land if the bar just closed.
  useEffect(() => {
    const unsubscribe = window.electronAPI?.onFoundInPage?.((result) => {
      setActiveMatch(result.activeMatchOrdinal);
      setMatchCount(result.matches);
    });
    return () => unsubscribe?.();
  }, []);

  // Navigating to another route closes the bar and clears the native
  // highlight: findInPage state is per-webContents, not per-route, so
  // without this the highlights and a stale counter would survive onto the
  // next view. Effect cleanup fires on pathname change and on unmount.
  useEffect(() => {
    void pathname;
    return () => close();
  }, [pathname, close]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, []);

  const handleQueryChange = (value: string) => {
    setQuery(value);
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    if (!value) {
      setActiveMatch(0);
      setMatchCount(0);
      stopFind();
      return;
    }
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void window.electronAPI?.findInPage?.(value, { forward: true, findNext: false });
    }, FIND_DEBOUNCE_MS);
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      step(!event.shiftKey);
    }
  };

  if (!open) {
    return null;
  }

  const hasQuery = query.length > 0;
  const noMatches = hasQuery && matchCount === 0;
  // activeMatchOrdinal is 1-indexed and can arrive as 0 between issuing a
  // search and the first match being selected; clamp into [0, matchCount].
  const shownMatch = Math.max(0, Math.min(activeMatch, matchCount));

  return (
    <div
      role="search"
      aria-label={tLang(language, 'findInPage.placeholder')}
      className="fixed right-4 top-3 z-top-layer flex items-center gap-1 rounded-lg border border-border bg-panel-elevated px-2 py-1.5 shadow-popover"
    >
      <input
        ref={inputRef}
        type="text"
        role="searchbox"
        value={query}
        onChange={(event) => handleQueryChange(event.target.value)}
        onKeyDown={handleInputKeyDown}
        placeholder={tLang(language, 'findInPage.placeholder')}
        aria-label={tLang(language, 'findInPage.placeholder')}
        className="h-7 w-56 rounded bg-transparent px-2 text-sm text-text-100 outline-none placeholder:text-text-400 focus:ring-1 focus:ring-accent/40"
      />
      <span
        aria-live="polite"
        className={`min-w-[3.5rem] select-none whitespace-nowrap text-xs tabular-nums ${
          noMatches ? 'text-danger' : 'text-text-400'
        }`}
      >
        {hasQuery
          ? tLang(language, 'findInPage.matchCount', {
              current: String(shownMatch),
              total: String(matchCount),
            })
          : ''}
      </span>
      <IconButton
        label={tLang(language, 'findInPage.previousMatch')}
        onClick={() => step(false)}
        disabled={!hasQuery}
      >
        <ChevronUp className="h-4 w-4" />
      </IconButton>
      <IconButton
        label={tLang(language, 'findInPage.nextMatch')}
        onClick={() => step(true)}
        disabled={!hasQuery}
      >
        <ChevronDown className="h-4 w-4" />
      </IconButton>
      <IconButton label={tLang(language, 'findInPage.close')} onClick={close}>
        <X className="h-4 w-4" />
      </IconButton>
    </div>
  );
}
