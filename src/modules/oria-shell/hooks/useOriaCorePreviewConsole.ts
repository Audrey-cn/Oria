import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Preview-console controller.
 *
 * Subscribes to console messages forwarded by the BrowserView service for one
 * preview scope (one chat session's URL preview) and keeps a bounded tail so
 * the docked console panel mirrors the official right-rail console. Levels
 * follow Electron's console-message ordering: 0 log, 1 info, 2 warn, 3 error.
 */

export interface OriaCorePreviewConsoleEntry {
  id: number;
  level: number;
  message: string;
  line: number;
  sourceId: string;
}

export type OriaCoreConsoleLevel = 'log' | 'info' | 'warn' | 'error';

export const ORIA_CORE_PREVIEW_CONSOLE_LIMIT = 200;

export function oriaCoreConsoleLevel(level: number): OriaCoreConsoleLevel {
  if (level >= 3) return 'error';
  if (level === 2) return 'warn';
  if (level === 1) return 'info';
  return 'log';
}

/** One-line text form used by the panel's copy-all action. */
export function formatOriaCoreConsoleEntry(entry: OriaCorePreviewConsoleEntry): string {
  const location = entry.sourceId ? `${entry.sourceId}:${entry.line}` : `:${entry.line}`;
  return `[${oriaCoreConsoleLevel(entry.level)}] ${entry.message} (${location})`;
}

export interface OriaCorePreviewConsoleController {
  entries: OriaCorePreviewConsoleEntry[];
  clear(): void;
}

export function useOriaCorePreviewConsole(
  scopeId: string | null
): OriaCorePreviewConsoleController {
  const [entries, setEntries] = useState<OriaCorePreviewConsoleEntry[]>([]);
  const nextIdRef = useRef(0);

  useEffect(() => {
    setEntries([]);
    nextIdRef.current = 0;
    if (!scopeId) return;
    const api = window.electronAPI.browserView;
    if (!api?.onConsoleMessage) return;
    let disposed = false;
    const unsubscribeConsole = api.onConsoleMessage((event) => {
      if (disposed || event.scopeId !== scopeId) return;
      const entry: OriaCorePreviewConsoleEntry = {
        id: nextIdRef.current++,
        level: event.level,
        message: event.message.slice(0, 4000),
        line: event.line,
        sourceId: event.sourceId.slice(0, 1024),
      };
      setEntries((current) => [...current, entry].slice(-ORIA_CORE_PREVIEW_CONSOLE_LIMIT));
    });
    // Native in-page navigation can happen without the address-bar handler.
    // Keep listening while hidden, but never mix a previous document's errors.
    const unsubscribeUrl = api.onUrlChanged?.((event) => {
      if (!disposed && event.scopeId === scopeId) setEntries([]);
    });
    return () => {
      disposed = true;
      unsubscribeConsole();
      unsubscribeUrl?.();
    };
  }, [scopeId]);

  const clear = useCallback(() => setEntries([]), []);

  return { entries, clear };
}
