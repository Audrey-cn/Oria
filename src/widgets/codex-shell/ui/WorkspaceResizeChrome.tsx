import type { KeyboardEventHandler, PointerEventHandler, RefObject } from 'react';

interface WorkspaceResizeChromeProps {
  isBottomPlacement: boolean;
  isResizing: boolean;
  resizeHandleRef: RefObject<HTMLDivElement | null>;
  resizeTitle: string;
  currentSize: number;
  minSize: number;
  maxSize: number;
  onResizeStart: PointerEventHandler<HTMLDivElement>;
  onResizeReset: () => void;
  onResizeChange?: (size: number) => void;
}

const KEYBOARD_RESIZE_STEP = 10;
const KEYBOARD_RESIZE_LARGE_STEP = 50;

function clampResizeSize(size: number, minSize: number, maxSize: number) {
  return Math.min(Math.round(maxSize), Math.max(Math.round(minSize), Math.round(size)));
}

export function WorkspaceResizeChrome({
  isBottomPlacement,
  isResizing,
  resizeHandleRef,
  resizeTitle,
  currentSize,
  minSize,
  maxSize,
  onResizeStart,
  onResizeReset,
  onResizeChange,
}: WorkspaceResizeChromeProps) {
  const handleResizeKeyDown: KeyboardEventHandler<HTMLDivElement> = (event) => {
    const step = event.shiftKey ? KEYBOARD_RESIZE_LARGE_STEP : KEYBOARD_RESIZE_STEP;
    let nextSize: number | null = null;

    if (event.key === 'Home') nextSize = minSize;
    if (event.key === 'End') nextSize = maxSize;
    if (isBottomPlacement && event.key === 'ArrowUp') nextSize = currentSize + step;
    if (isBottomPlacement && event.key === 'ArrowDown') nextSize = currentSize - step;
    if (!isBottomPlacement && event.key === 'ArrowLeft') nextSize = currentSize + step;
    if (!isBottomPlacement && event.key === 'ArrowRight') nextSize = currentSize - step;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      onResizeReset();
      return;
    }
    if (nextSize === null) return;

    event.preventDefault();
    event.stopPropagation();
    onResizeChange?.(clampResizeSize(nextSize, minSize, maxSize));
  };

  const separatorProps = {
    role: 'separator',
    tabIndex: 0,
    'aria-label': resizeTitle,
    'aria-orientation': isBottomPlacement ? ('horizontal' as const) : ('vertical' as const),
    'aria-valuemin': Math.round(minSize),
    'aria-valuemax': Math.round(maxSize),
    'aria-valuenow': clampResizeSize(currentSize, minSize, maxSize),
    onKeyDown: handleResizeKeyDown,
  };

  return (
    <>
      {isBottomPlacement && (
        <div
          aria-hidden
          className="pointer-events-none absolute left-0 top-0 z-panel h-px w-full workspace-soft-separator opacity-80"
        />
      )}
      {isBottomPlacement ? (
        <div
          {...separatorProps}
          ref={resizeHandleRef}
          data-workspace-resize-handle="bottom"
          className="group absolute -top-2 left-0 z-resize-handle flex h-4 w-full touch-none cursor-row-resize items-center justify-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/15"
          title={resizeTitle}
          onPointerDown={onResizeStart}
          onDoubleClick={onResizeReset}
        >
          <span
            className={`h-[3px] w-full rounded-full transition-colors ${
              isResizing
                ? 'bg-accent/45 opacity-100'
                : 'bg-border-subtle opacity-60 group-hover:bg-accent/30 group-hover:opacity-100'
            }`}
          />
        </div>
      ) : (
        <div
          {...separatorProps}
          ref={resizeHandleRef}
          data-workspace-resize-handle="right"
          className="no-drag group absolute -left-2 top-0 z-resize-handle flex h-full w-4 touch-none cursor-col-resize items-center justify-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/15"
          title={resizeTitle}
          onPointerDown={onResizeStart}
          onDoubleClick={onResizeReset}
        >
          <span
            /* Codex D4a 线（契约 §2.2）：1px 渐变，默认隐藏、hover 显现；
               resize 中（isResizing）保持 accent 实显。 */
            className={`h-full w-px bg-gradient-to-b from-transparent via-[hsl(var(--t9)/0.25)] to-transparent transition-opacity ${
              isResizing ? 'bg-none bg-accent/45 opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          />
        </div>
      )}
      {isResizing && (
        <div
          aria-hidden
          className={`absolute inset-0 z-resize-shield bg-transparent ${isBottomPlacement ? 'cursor-row-resize' : 'cursor-col-resize'}`}
          data-workspace-resize-shield
        />
      )}
    </>
  );
}
