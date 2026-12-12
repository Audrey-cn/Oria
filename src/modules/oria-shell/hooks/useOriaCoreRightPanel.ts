import { useCallback, useEffect, useState } from 'react';
import { clampRightPanelWidth } from '../layout/rightPanelLayout';
import {
  clearOriaCoreRightPanelWidthRatio,
  readOriaCoreRightPanelOpen,
  readOriaCoreRightPanelWidthRatio,
  resolveOriaCoreRightPanelWidth,
  writeOriaCoreRightPanelOpen,
  writeOriaCoreRightPanelWidthRatio,
  type OriaCoreWorkspaceTabKind,
} from '../model/oria-core-workspace-topology';

/** Shared width preferences for panel shells with independent open-state management. */
export function useOriaCoreRightPanelWidth(
  activeTabKind?: OriaCoreWorkspaceTabKind,
  maxWidth?: number
) {
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const viewportMax = clampRightPanelWidth(viewportWidth, viewportWidth);
  const oriaCoreRightMaxWidth =
    maxWidth && maxWidth > 0 ? Math.min(viewportMax, maxWidth) : viewportMax;
  const resolveWidth = useCallback(
    (ratio: number | null, currentViewportWidth = viewportWidth) => {
      const preferred = resolveOriaCoreRightPanelWidth(ratio, currentViewportWidth, activeTabKind);
      // Layout is measured after mount. Once available, use the divider's same bounds.
      const clamped = clampRightPanelWidth(preferred, currentViewportWidth);
      return maxWidth && maxWidth > 0 ? Math.min(clamped, maxWidth) : clamped;
    },
    [activeTabKind, maxWidth, viewportWidth]
  );
  const [oriaCoreRightWidth, setOriaCoreRightWidth] = useState(() =>
    resolveWidth(readOriaCoreRightPanelWidthRatio())
  );
  const updateOriaCoreRightWidth = useCallback(
    (nextWidth: number) => {
      const currentViewportWidth = window.innerWidth;
      const actual = resolveWidth(nextWidth / currentViewportWidth, currentViewportWidth);
      setOriaCoreRightWidth(actual);
      if (Number.isFinite(currentViewportWidth) && currentViewportWidth > 0) {
        writeOriaCoreRightPanelWidthRatio(currentViewportWidth, actual);
      }
    },
    [resolveWidth]
  );
  const resetOriaCoreRightWidth = useCallback(() => {
    clearOriaCoreRightPanelWidthRatio();
    setOriaCoreRightWidth(resolveWidth(null, window.innerWidth));
  }, [resolveWidth]);

  useEffect(() => {
    const updateViewportWidth = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', updateViewportWidth);
    return () => window.removeEventListener('resize', updateViewportWidth);
  }, []);

  // A custom ratio survives content switches; reset restores each kind's default.
  useEffect(() => {
    setOriaCoreRightWidth(resolveWidth(readOriaCoreRightPanelWidthRatio()));
  }, [resolveWidth]);

  return {
    oriaCoreRightWidth,
    oriaCoreRightMaxWidth,
    updateOriaCoreRightWidth,
    resetOriaCoreRightWidth,
  };
}

export function useOriaCoreRightPanel(activeTabKind?: OriaCoreWorkspaceTabKind) {
  // Open/collapsed survives reloads; view switches keep the hook mounted.
  const [isRightPanelOpen, setIsRightPanelOpen] = useState(readOriaCoreRightPanelOpen);
  useEffect(() => {
    writeOriaCoreRightPanelOpen(isRightPanelOpen);
  }, [isRightPanelOpen]);
  const [isRightPanelFullWidth, setIsRightPanelFullWidth] = useState(false);
  const closeRightPanel = useCallback(() => {
    // 全宽态随关闭重置（契约 b2 §4）：重开回到窄态 + 持久宽度
    setIsRightPanelFullWidth(false);
    setIsRightPanelOpen(false);
  }, []);
  const toggleRightPanelFullWidth = useCallback(() => {
    setIsRightPanelFullWidth((prev) => !prev);
  }, []);
  const width = useOriaCoreRightPanelWidth(activeTabKind);
  const handleToggleWorkspace = useCallback(() => setIsRightPanelOpen((value) => !value), []);
  return {
    isRightPanelOpen,
    setIsRightPanelOpen,
    isRightPanelFullWidth,
    closeRightPanel,
    toggleRightPanelFullWidth,
    ...width,
    handleToggleWorkspace,
  };
}
