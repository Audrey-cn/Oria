import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BOTTOM_PANEL_CLOSE_THRESHOLD,
  BOTTOM_PANEL_MAX_HEIGHT_RATIO,
  DEFAULT_BOTTOM_PANEL_HEIGHT,
  DEFAULT_RIGHT_PANEL_WIDTH,
  DEFAULT_SHELL_LAYOUT_SNAPSHOT,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_BOTTOM_PANEL_HEIGHT,
  MAX_RIGHT_PANEL_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_BOTTOM_PANEL_HEIGHT,
  MIN_CENTER_CONTENT_WIDTH,
  MIN_RIGHT_PANEL_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MAX_PROGRESS_DOCK_WIDTH,
  resolveSummaryDockWidth,
  clampPanelSize,
  readShellLayoutSnapshot,
  readSidebarWidth,
  resolveSizeFromRatio,
  RIGHT_PANEL_CLOSE_THRESHOLD,
  SIDEBAR_CLOSE_THRESHOLD,
  sizeToRatio,
  shouldCollapseSidebarForNarrowShell,
  writeShellLayoutSnapshot,
  writeSidebarWidth,
} from '../components/ChatShell.utils';
import { useSwitchFrame } from './useSwitchFrame';
import { resolveSummaryPanelDisplayMode } from '../../../widgets/codex-shell';

export const SHELL_SURFACE_TRANSITION_MS = 260;
export const SHELL_SURFACE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';

function useAnimatedSurfacePresence(
  isVisible: boolean,
  durationMs = SHELL_SURFACE_TRANSITION_MS,
  sessionKey?: string | null
) {
  const [isMounted, setIsMounted] = useState(isVisible);
  const [isExpanded, setIsExpanded] = useState(isVisible);
  const [isAnimating, setIsAnimating] = useState(false);
  const didRunInitialEffect = useRef(false);
  const previousSession = useRef(sessionKey);
  const previousAnimationSession = useRef(sessionKey);
  const switched = previousSession.current !== sessionKey;
  useLayoutEffect(() => {
    if (!switched) return;
    previousSession.current = sessionKey;
    setIsMounted(isVisible);
    setIsExpanded(isVisible);
    setIsAnimating(false);
  }, [sessionKey, isVisible, switched]);

  useEffect(() => {
    const sessionChanged = previousAnimationSession.current !== sessionKey;
    previousAnimationSession.current = sessionKey;
    if (!didRunInitialEffect.current || sessionChanged) {
      didRunInitialEffect.current = true;
      setIsMounted(isVisible);
      setIsExpanded(isVisible);
      setIsAnimating(false);
      return;
    }

    const frames: number[] = [];
    let timer: number | undefined;
    setIsAnimating(true);

    if (isVisible) {
      setIsMounted(true);
      setIsExpanded(false);
      frames.push(
        window.requestAnimationFrame(() => {
          frames.push(window.requestAnimationFrame(() => setIsExpanded(true)));
        })
      );
      timer = window.setTimeout(() => setIsAnimating(false), durationMs + 80);
    } else {
      setIsExpanded(false);
      timer = window.setTimeout(() => {
        setIsMounted(false);
        setIsAnimating(false);
      }, durationMs + 80);
    }

    return () => {
      frames.forEach((frame) => window.cancelAnimationFrame(frame));
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [durationMs, isVisible, sessionKey]);

  return {
    isAnimating: switched ? false : isAnimating,
    isExpanded: switched ? isVisible : isExpanded,
    isMounted: switched ? isVisible : isMounted,
  };
}

interface UseShellLayoutControllerOptions {
  enabled?: boolean;
  sessionKey?: string | null;
  defaultSidebarOpen?: boolean;
  isRightPanelOpen: boolean;
  isProgressDockOpen: boolean;
  isBottomWorkspaceVisible: boolean;
  onCloseRightSurface: () => void;
  onCloseBottomSurface: () => void;
}

export function useShellLayoutController({
  enabled = true,
  sessionKey,
  defaultSidebarOpen,
  isRightPanelOpen,
  isProgressDockOpen,
  isBottomWorkspaceVisible,
  onCloseRightSurface,
  onCloseBottomSurface,
}: UseShellLayoutControllerOptions) {
  const isSessionSwitching = useSwitchFrame(sessionKey);
  const initialShellLayoutRef = useRef(readShellLayoutSnapshot({ defaultSidebarOpen }));
  const shellRef = useRef<HTMLDivElement>(null);
  const workspaceStackRef = useRef<HTMLDivElement>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(initialShellLayoutRef.current.sidebarOpen);
  /** 侧栏宽：px 方案（Codex s5a：默认 275 / clamp 240..520 / `sidebar-width` 持久化）。 */
  const [sidebarWidthPx, setSidebarWidthPx] = useState(() => {
    const persisted = readSidebarWidth();
    return persisted !== null
      ? clampPanelSize(persisted, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH)
      : DEFAULT_SIDEBAR_WIDTH;
  });
  const hasPersistedSidebarWidthRef = useRef(readSidebarWidth() !== null);
  const legacySidebarRatioRef = useRef(initialShellLayoutRef.current.sidebarWidthRatio);
  const [rightWorkspaceWidthRatio, setRightWorkspaceWidthRatio] = useState(
    initialShellLayoutRef.current.rightPanelWidthRatio
  );
  const [progressDockWidthRatio] = useState(initialShellLayoutRef.current.progressDockWidthRatio);
  const [bottomWorkspaceHeightRatio, setBottomWorkspaceHeightRatio] = useState(
    initialShellLayoutRef.current.bottomPanelHeightRatio
  );
  const [shellWidth, setShellWidth] = useState(0);
  const [shellHeight, setShellHeight] = useState(0);
  const [workspaceStackHeight, setWorkspaceStackHeight] = useState(0);

  const sidebarSurface = useAnimatedSurfacePresence(isSidebarOpen);
  const bottomSurface = useAnimatedSurfacePresence(isBottomWorkspaceVisible);

  const rightBaseMaxWidth = useMemo(
    () => Math.max(0, Math.min(MAX_RIGHT_PANEL_WIDTH, shellWidth - MIN_CENTER_CONTENT_WIDTH)),
    [shellWidth]
  );
  const bottomResizeMaxHeight = useMemo(() => {
    const measuredHeight = Math.max(workspaceStackHeight, shellHeight);
    return Math.max(
      0,
      Math.min(MAX_BOTTOM_PANEL_HEIGHT, measuredHeight * BOTTOM_PANEL_MAX_HEIGHT_RATIO)
    );
  }, [shellHeight, workspaceStackHeight]);
  /** Codex：侧栏上限 = min(520, shellWidth − 240)（主区保留 ≥240，jT clamp 对齐）。 */
  const sidebarResizeMaxWidth = useMemo(
    () => Math.max(0, Math.min(MAX_SIDEBAR_WIDTH, shellWidth - MIN_SIDEBAR_WIDTH)),
    [shellWidth]
  );
  const sidebarWidth = useMemo(
    () => clampPanelSize(sidebarWidthPx, MIN_SIDEBAR_WIDTH, sidebarResizeMaxWidth),
    [sidebarResizeMaxWidth, sidebarWidthPx]
  );
  const rightResizeMaxWidth = useMemo(
    () =>
      Math.max(
        0,
        Math.min(
          rightBaseMaxWidth,
          shellWidth - (isSidebarOpen ? sidebarWidth : 0) - MIN_CENTER_CONTENT_WIDTH
        )
      ),
    [isSidebarOpen, rightBaseMaxWidth, shellWidth, sidebarWidth]
  );
  // A temporarily narrow window does not change the session's saved panel choice.
  const rightPanelFits = !shellWidth || rightResizeMaxWidth >= RIGHT_PANEL_CLOSE_THRESHOLD;
  // Only an explicit workspace request may give the panel priority over the
  // sidebar. Resizing or restoring a session keeps the user's sidebar choice.
  const needsSidebarSpace = !rightPanelFits && rightBaseMaxWidth >= RIGHT_PANEL_CLOSE_THRESHOLD;
  const makeRoomForRightPanel = useCallback(() => {
    if (needsSidebarSpace) setIsSidebarOpen(false);
  }, [needsSidebarSpace]);
  const showRightPanel = isRightPanelOpen && rightPanelFits;
  const rightSurface = useAnimatedSurfacePresence(
    showRightPanel,
    SHELL_SURFACE_TRANSITION_MS,
    sessionKey
  );
  const rightWorkspaceWidth = useMemo(
    () =>
      resolveSizeFromRatio(
        rightWorkspaceWidthRatio,
        shellWidth,
        MIN_RIGHT_PANEL_WIDTH,
        rightResizeMaxWidth,
        DEFAULT_RIGHT_PANEL_WIDTH
      ),
    [rightResizeMaxWidth, rightWorkspaceWidthRatio, shellWidth]
  );
  const mainContentTargetWidth = Math.max(
    0,
    shellWidth - (isSidebarOpen ? sidebarWidth : 0) - (showRightPanel ? rightWorkspaceWidth : 0)
  );
  const summaryDisplayMode = resolveSummaryPanelDisplayMode(mainContentTargetWidth);
  const isPinnedSummaryVisible = isProgressDockOpen && summaryDisplayMode !== 'overlay';
  const progressSurface = useAnimatedSurfacePresence(isPinnedSummaryVisible);
  const progressResizeMaxWidth = useMemo(
    () =>
      Math.max(
        0,
        Math.min(
          MAX_PROGRESS_DOCK_WIDTH,
          shellWidth -
            (isSidebarOpen ? sidebarWidth : 0) -
            (showRightPanel ? rightWorkspaceWidth : 0) -
            MIN_CENTER_CONTENT_WIDTH
        )
      ),
    [showRightPanel, isSidebarOpen, rightWorkspaceWidth, shellWidth, sidebarWidth]
  );
  const progressDockWidth = resolveSummaryDockWidth(progressResizeMaxWidth);
  const bottomWorkspaceHeight = useMemo(
    () =>
      resolveSizeFromRatio(
        bottomWorkspaceHeightRatio,
        workspaceStackHeight,
        MIN_BOTTOM_PANEL_HEIGHT,
        bottomResizeMaxHeight,
        DEFAULT_BOTTOM_PANEL_HEIGHT
      ),
    [bottomResizeMaxHeight, bottomWorkspaceHeightRatio, workspaceStackHeight]
  );

  useEffect(() => {
    if (!enabled) return;
    const shell = shellRef.current;
    const workspaceStack = workspaceStackRef.current;
    if (!shell || !workspaceStack) return;

    const updateShellMetrics = () => {
      if (shell.clientWidth > 0) setShellWidth(shell.clientWidth);
      if (shell.clientHeight > 0) setShellHeight(shell.clientHeight);
      if (workspaceStack.clientHeight > 0) setWorkspaceStackHeight(workspaceStack.clientHeight);
    };

    updateShellMetrics();

    const resizeObserver = new ResizeObserver(updateShellMetrics);
    resizeObserver.observe(shell);
    resizeObserver.observe(workspaceStack);

    return () => resizeObserver.disconnect();
  }, [enabled]);

  const previousShellWidthRef = useRef(0);

  useEffect(() => {
    const previousWidth = previousShellWidthRef.current;
    previousShellWidthRef.current = shellWidth;
    if (!shellWidth || !isSidebarOpen) return;
    if (shouldCollapseSidebarForNarrowShell(previousWidth, shellWidth)) {
      setIsSidebarOpen(false);
    }
  }, [isSidebarOpen, shellWidth]);

  // v3 ratio 快照 → px 迁移（一次性）：无 `sidebar-width` 键且旧 ratio ≠ 默认 0.21
  // （用户拖拽过）时按旧 ratio 换算；默认态直接取 275。
  useEffect(() => {
    if (hasPersistedSidebarWidthRef.current) return;
    if (!shellWidth) return;
    hasPersistedSidebarWidthRef.current = true;
    const ratio = legacySidebarRatioRef.current;
    if (
      Number.isFinite(ratio) &&
      ratio > 0 &&
      Math.abs(ratio - DEFAULT_SHELL_LAYOUT_SNAPSHOT.sidebarWidthRatio) > 0.001
    ) {
      setSidebarWidthPx(
        clampPanelSize(Math.round(ratio * shellWidth), MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH)
      );
    }
  }, [shellWidth]);

  useEffect(() => {
    writeShellLayoutSnapshot({
      sidebarWidthRatio: sizeToRatio(
        sidebarWidthPx,
        shellWidth,
        DEFAULT_SHELL_LAYOUT_SNAPSHOT.sidebarWidthRatio
      ),
      rightPanelWidthRatio: rightWorkspaceWidthRatio,
      progressDockWidthRatio,
      bottomPanelHeightRatio: bottomWorkspaceHeightRatio,
      sidebarOpen: isSidebarOpen,
    });
    // Codex `sidebar-width` px 持久化（s5a onResizeEnd → fYn）。
    writeSidebarWidth(sidebarWidthPx);
  }, [
    bottomWorkspaceHeightRatio,
    progressDockWidthRatio,
    rightWorkspaceWidthRatio,
    sidebarWidthPx,
    shellWidth,
    isSidebarOpen,
  ]);

  // Keep the shared CSS sidebar width token synced with Workbench's live width
  // so switching between Workbench and Bots never shifts the left rail geometry.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const effectiveWidth = sidebarWidth > 0 ? sidebarWidth : sidebarWidthPx;
    if (!Number.isFinite(effectiveWidth) || effectiveWidth <= 0) return;
    document.documentElement.style.setProperty(
      '--oria-sidebar-w',
      `${Math.round(effectiveWidth)}px`
    );
  }, [sidebarWidth, sidebarWidthPx]);

  const updateSidebarWidth = useCallback(
    (nextWidth: number) => {
      if (shellWidth <= 0) return;
      if (sidebarResizeMaxWidth < SIDEBAR_CLOSE_THRESHOLD) {
        setIsSidebarOpen(false);
        return;
      }

      const clampedWidth = Math.min(
        Math.max(nextWidth, Math.min(MIN_SIDEBAR_WIDTH, sidebarResizeMaxWidth)),
        sidebarResizeMaxWidth
      );
      setSidebarWidthPx(clampedWidth);
    },
    [shellWidth, sidebarResizeMaxWidth]
  );

  const updateRightWorkspaceWidth = useCallback(
    (nextWidth: number) => {
      if (shellWidth <= 0) return;
      if (rightResizeMaxWidth < RIGHT_PANEL_CLOSE_THRESHOLD) {
        onCloseRightSurface();
        return;
      }

      const clampedWidth = Math.min(
        Math.max(nextWidth, Math.min(MIN_RIGHT_PANEL_WIDTH, rightResizeMaxWidth)),
        rightResizeMaxWidth
      );
      setRightWorkspaceWidthRatio((current) => sizeToRatio(clampedWidth, shellWidth, current));
    },
    [onCloseRightSurface, rightResizeMaxWidth, shellWidth]
  );

  const updateBottomWorkspaceHeight = useCallback(
    (nextHeight: number) => {
      if (workspaceStackHeight <= 0) return;
      if (bottomResizeMaxHeight < BOTTOM_PANEL_CLOSE_THRESHOLD) {
        onCloseBottomSurface();
        return;
      }

      const clampedHeight = Math.min(
        Math.max(nextHeight, Math.min(MIN_BOTTOM_PANEL_HEIGHT, bottomResizeMaxHeight)),
        bottomResizeMaxHeight
      );
      setBottomWorkspaceHeightRatio((current) =>
        sizeToRatio(clampedHeight, workspaceStackHeight, current)
      );
    },
    [bottomResizeMaxHeight, onCloseBottomSurface, workspaceStackHeight]
  );

  useEffect(() => {
    if (!shellWidth || !isSidebarOpen) return;
    if (sidebarResizeMaxWidth < SIDEBAR_CLOSE_THRESHOLD) {
      setIsSidebarOpen(false);
    }
  }, [isSidebarOpen, shellWidth, sidebarResizeMaxWidth]);

  useEffect(() => {
    if (!shellWidth || !isSidebarOpen) return;
    const rightWidth = isRightPanelOpen ? rightWorkspaceWidth : 0;
    const progressWidth = isPinnedSummaryVisible ? progressDockWidth : 0;
    if (!rightWidth && !progressWidth) return;
    if (shellWidth - sidebarWidth - rightWidth - progressWidth < MIN_CENTER_CONTENT_WIDTH) {
      setIsSidebarOpen(false);
    }
  }, [
    isPinnedSummaryVisible,
    isRightPanelOpen,
    progressDockWidth,
    rightWorkspaceWidth,
    isSidebarOpen,
    shellWidth,
    sidebarWidth,
  ]);

  useEffect(() => {
    if (!workspaceStackHeight || !isBottomWorkspaceVisible) return;
    if (bottomResizeMaxHeight < BOTTOM_PANEL_CLOSE_THRESHOLD) {
      onCloseBottomSurface();
    }
  }, [bottomResizeMaxHeight, isBottomWorkspaceVisible, onCloseBottomSurface, workspaceStackHeight]);

  const handleToggleSidebar = useCallback(() => setIsSidebarOpen((value) => !value), []);

  return {
    isSessionSwitching,
    shellRef,
    workspaceStackRef,
    isSidebarOpen,
    setIsSidebarOpen,
    handleToggleSidebar,
    sidebarSurface,
    rightSurface,
    rightPanelFits,
    makeRoomForRightPanel,
    progressSurface,
    summaryDisplayMode,
    mainContentTargetWidth,
    bottomSurface,
    sidebarWidth,
    rightWorkspaceWidth,
    progressDockWidth,
    bottomWorkspaceHeight,
    sidebarResizeMaxWidth,
    rightResizeMaxWidth,
    progressResizeMaxWidth,
    bottomResizeMaxHeight,
    updateSidebarWidth,
    updateRightWorkspaceWidth,
    updateBottomWorkspaceHeight,
  };
}
