import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

type ResizeEdge = 'left' | 'right' | 'top';

interface UseEdgeResizeOptions {
  edge: ResizeEdge;
  currentSize: number;
  defaultSize?: number;
  minSize: number;
  maxSize: number;
  closeThreshold?: number;
  onSizeChange?: (size: number) => void;
  onRequestClose?: () => void;
}

interface ResizeState {
  pointerId: number;
  startX: number;
  startY: number;
  startSize: number;
}

function clampSize(size: number, minSize: number, maxSize: number) {
  if (!Number.isFinite(maxSize)) return Math.max(minSize, Math.round(size));
  if (maxSize <= 0) return 0;
  if (maxSize < minSize) return Math.max(0, Math.round(maxSize));
  return Math.min(Math.round(maxSize), Math.max(minSize, Math.round(size)));
}

export function useEdgeResize({
  edge,
  currentSize,
  defaultSize,
  minSize,
  maxSize,
  closeThreshold,
  onSizeChange,
  onRequestClose,
}: UseEdgeResizeOptions) {
  const panelRef = useRef<HTMLElement>(null);
  const resizeHandleRef = useRef<HTMLDivElement>(null);
  const resizeStateRef = useRef<ResizeState | null>(null);
  const resizeFrameRef = useRef<number | null>(null);
  const pendingSizeRef = useRef<number | null>(null);
  const lastRawSizeRef = useRef(currentSize);
  const cleanupResizeRef = useRef<(() => void) | null>(null);
  const stopResizeRef = useRef<(unmounting?: boolean) => void>(() => undefined);
  const resizeStyleRestoreRef = useRef<{
    bodyCursor: string;
    bodyUserSelect: string;
    htmlCursor: string;
  } | null>(null);
  const [isResizing, setIsResizing] = useState(false);

  useEffect(() => {
    lastRawSizeRef.current = currentSize;
  }, [currentSize]);

  const stopResize = useCallback(
    (unmounting = false) => {
      if (!resizeStateRef.current) return;

      const resizeHandle = resizeHandleRef.current;
      const { pointerId } = resizeStateRef.current;
      resizeStateRef.current = null;
      if (resizeFrameRef.current !== null) {
        window.cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = null;
      }
      const pendingSize = pendingSizeRef.current;
      pendingSizeRef.current = null;
      const finishSize = () => {
        if (!unmounting) setIsResizing(false);
        if (pendingSize !== null) onSizeChange?.(clampSize(pendingSize, minSize, maxSize));
      };
      if (unmounting) {
        finishSize();
      } else {
        flushSync(finishSize);
        // Apply the last width while transitions are still disabled.
        void panelRef.current?.offsetWidth;
      }
      delete document.documentElement.dataset.shellResizing;

      cleanupResizeRef.current?.();
      cleanupResizeRef.current = null;

      if (resizeHandle?.releasePointerCapture) {
        try {
          if (resizeHandle.hasPointerCapture?.(pointerId)) {
            resizeHandle.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore browsers/Electron builds that do not fully support pointer capture.
        }
      }

      if (resizeStyleRestoreRef.current) {
        document.body.style.cursor = resizeStyleRestoreRef.current.bodyCursor;
        document.body.style.userSelect = resizeStyleRestoreRef.current.bodyUserSelect;
        document.documentElement.style.cursor = resizeStyleRestoreRef.current.htmlCursor;
        resizeStyleRestoreRef.current = null;
      }

      if (typeof closeThreshold === 'number' && lastRawSizeRef.current < closeThreshold) {
        onRequestClose?.();
      }
    },
    [closeThreshold, maxSize, minSize, onRequestClose, onSizeChange]
  );

  useEffect(() => {
    stopResizeRef.current = stopResize;
  }, [stopResize]);

  const resetToDefaultSize = useCallback(() => {
    stopResizeRef.current();

    const resetSize =
      typeof defaultSize === 'number' && Number.isFinite(defaultSize) ? defaultSize : currentSize;
    onSizeChange?.(clampSize(resetSize, minSize, maxSize));
  }, [currentSize, defaultSize, maxSize, minSize, onSizeChange]);

  const handleResizeStart = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || document.documentElement.dataset.shellResizing === 'true') return;

      event.preventDefault();
      event.stopPropagation();

      if (event.detail >= 2) {
        resetToDefaultSize();
        return;
      }

      const panel = panelRef.current;
      if (!panel) return;

      document.documentElement.dataset.shellResizing = 'true';
      resizeStateRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startSize: currentSize,
      };
      lastRawSizeRef.current = currentSize;
      setIsResizing(true);
      resizeStyleRestoreRef.current = {
        bodyCursor: document.body.style.cursor,
        bodyUserSelect: document.body.style.userSelect,
        htmlCursor: document.documentElement.style.cursor,
      };
      const cursor = edge === 'top' ? 'row-resize' : 'col-resize';
      document.body.style.cursor = cursor;
      document.body.style.userSelect = 'none';
      document.documentElement.style.cursor = cursor;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const currentPanel = panelRef.current;
        const resizeState = resizeStateRef.current;
        if (!currentPanel || !resizeState || moveEvent.pointerId !== resizeState.pointerId) return;

        let rawSize = currentSize;
        if (edge === 'right') {
          rawSize = resizeState.startSize + (moveEvent.clientX - resizeState.startX);
        } else if (edge === 'left') {
          rawSize = resizeState.startSize - (moveEvent.clientX - resizeState.startX);
        } else {
          rawSize = resizeState.startSize - (moveEvent.clientY - resizeState.startY);
        }

        lastRawSizeRef.current = rawSize;
        pendingSizeRef.current = clampSize(rawSize, minSize, maxSize);

        if (resizeFrameRef.current === null) {
          resizeFrameRef.current = window.requestAnimationFrame(() => {
            resizeFrameRef.current = null;
            if (pendingSizeRef.current !== null) {
              onSizeChange?.(pendingSizeRef.current);
              pendingSizeRef.current = null;
            }
          });
        }
      };

      const handlePointerEnd = (endEvent: PointerEvent) => {
        if (!resizeStateRef.current || endEvent.pointerId !== resizeStateRef.current.pointerId)
          return;
        stopResize();
      };
      const handleWindowBlur = () => {
        stopResize();
      };

      cleanupResizeRef.current = () => {
        document.removeEventListener('pointermove', handlePointerMove);
        document.removeEventListener('pointerup', handlePointerEnd);
        document.removeEventListener('pointercancel', handlePointerEnd);
        window.removeEventListener('blur', handleWindowBlur);
      };

      if (event.currentTarget.setPointerCapture) {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Ignore browsers/Electron builds that do not fully support pointer capture.
        }
      }

      document.addEventListener('pointermove', handlePointerMove);
      document.addEventListener('pointerup', handlePointerEnd);
      document.addEventListener('pointercancel', handlePointerEnd);
      window.addEventListener('blur', handleWindowBlur);
    },
    [currentSize, edge, maxSize, minSize, onSizeChange, resetToDefaultSize, stopResize]
  );

  const handleResizeReset = useCallback(
    (event?: React.MouseEvent<HTMLDivElement>) => {
      event?.preventDefault();
      event?.stopPropagation();
      resetToDefaultSize();
    },
    [resetToDefaultSize]
  );

  useEffect(
    () => () => {
      stopResizeRef.current(true);
    },
    []
  );

  return {
    panelRef,
    resizeHandleRef,
    isResizing,
    handleResizeStart,
    handleResizeReset,
  };
}
