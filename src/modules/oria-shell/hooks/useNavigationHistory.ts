// NC 特有功能（不参与镜像对账）：hermes 壳 per-window 会话导航栈。
// 镜像 Codex Desktop 窗口行 back/forward 行为（in-memory，不持久化）。

import { useCallback, useEffect, useRef, useState } from 'react';

const MAX_HISTORY = 50;

export function useNavigationHistory(activeSessionId: string | null): {
  canGoBack: boolean;
  canGoForward: boolean;
  goBack: () => string | null;
  goForward: () => string | null;
} {
  const historyRef = useRef<string[]>([]);
  const pointerRef = useRef<number>(-1);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);

  // Sync navigation capability flags from refs.
  const syncFlags = useCallback(() => {
    const ptr = pointerRef.current;
    const hist = historyRef.current;
    setCanGoBack(ptr > 0);
    setCanGoForward(ptr < hist.length - 1);
  }, []);

  // Push activeSessionId onto the history stack when it changes.
  useEffect(() => {
    if (activeSessionId == null) return;

    const hist = historyRef.current;
    let ptr = pointerRef.current;
    const currentId = ptr >= 0 ? hist[ptr] : null;

    // Same id as current position — nothing to do.
    if (currentId === activeSessionId) return;

    // Truncate forward branch when pointer is not at the tail.
    if (ptr < hist.length - 1) {
      hist.splice(ptr + 1);
    }

    // Push the new id.
    hist.push(activeSessionId);

    // Enforce stack cap: shift oldest entries and keep pointer aligned.
    if (hist.length > MAX_HISTORY) {
      const excess = hist.length - MAX_HISTORY;
      hist.splice(0, excess);
      ptr -= excess;
    }

    // Move pointer to the new tail.
    pointerRef.current = hist.length - 1;

    syncFlags();
  }, [activeSessionId, syncFlags]);

  const goBack = useCallback((): string | null => {
    const ptr = pointerRef.current;
    if (ptr <= 0) return null;
    pointerRef.current = ptr - 1;
    syncFlags();
    return historyRef.current[ptr - 1];
  }, [syncFlags]);

  const goForward = useCallback((): string | null => {
    const ptr = pointerRef.current;
    const hist = historyRef.current;
    if (ptr >= hist.length - 1) return null;
    pointerRef.current = ptr + 1;
    syncFlags();
    return hist[ptr + 1];
  }, [syncFlags]);

  return { canGoBack, canGoForward, goBack, goForward };
}
