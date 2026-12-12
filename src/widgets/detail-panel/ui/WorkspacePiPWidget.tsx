import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
import type { CSSProperties, ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';

const PIP_OFFSET_KEY = 'oria:pip-offset:v2';
const LEGACY_PIP_OFFSET_KEY = 'newcc:pip-offset:v2';
const PIP_Z_INDEX = 40;

interface PipOffset {
  x: number;
  y: number;
}

function readPipOffset(): PipOffset {
  if (typeof window === 'undefined') return { x: 0, y: 0 };
  try {
    const raw = readMigratedStorageItem(
      PIP_OFFSET_KEY,
      LEGACY_PIP_OFFSET_KEY,
      window.sessionStorage
    );
    if (!raw) return { x: 0, y: 0 };
    const parsed = JSON.parse(raw) as Partial<PipOffset>;
    return {
      x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : 0,
      y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : 0,
    };
  } catch {
    return { x: 0, y: 0 };
  }
}

function writePipOffset(offset: PipOffset): void {
  try {
    writeMigratedStorageItem(
      PIP_OFFSET_KEY,
      JSON.stringify(offset),
      LEGACY_PIP_OFFSET_KEY,
      window.sessionStorage
    );
  } catch {
    // Position memory is a convenience; unavailable storage must not break PiP.
  }
}

/** Keep the dragged frame inside the available space below its top-right anchor. */
function clampPipOffset(offset: PipOffset, width: number, height: number): PipOffset {
  if (typeof window === 'undefined') return offset;
  const margin = 24;
  const maxLeft = Math.max(0, window.innerWidth - width - margin * 2);
  const maxDown = Math.max(0, window.innerHeight - height - 56 - margin);
  return {
    x: Math.min(0, Math.max(-maxLeft, offset.x)),
    y: Math.max(0, Math.min(maxDown, offset.y)),
  };
}

interface WorkspacePiPWidgetProps {
  active: boolean;
  source: 'browser' | 'cua-desktop';
  targetLabel: string;
  actionLabel?: string;
  thumbnailDataUrl?: string;
  desktopPreview?: ReactNode;
  cursor?: { x: number; y: number } | null;
  isRightPanelExpanded: boolean;
  autoPipEnabled?: boolean;
  manual?: boolean;
  onExpand: () => void;
  onTakeOver: () => void;
  onEmergencyStop: () => void;
  onDismiss?: () => void;
  previewOnly?: boolean;
  onToggleAutoPip?: (enabled: boolean) => void;
  language?: 'zh' | 'en';
}

export function WorkspacePiPWidget({
  active,
  source,
  targetLabel,
  actionLabel,
  thumbnailDataUrl,
  desktopPreview,
  cursor,
  isRightPanelExpanded,
  autoPipEnabled = true,
  manual = false,
  onExpand,
  onTakeOver,
  onEmergencyStop,
  onDismiss,
  previewOnly,
  onToggleAutoPip,
  language = 'en',
}: WorkspacePiPWidgetProps) {
  const [isHovering, setIsHovering] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [offset, setOffset] = useState<PipOffset>(() => readPipOffset());
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: PipOffset;
  } | null>(null);

  const isZh = language === 'zh';
  const isCUA = source === 'cua-desktop';

  // Show PiP when active and either (right panel collapsed for browser) or (CUA external)
  const shouldShow = active && (manual || autoPipEnabled) && (!isRightPanelExpanded || isCUA);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        !shouldShow ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        document.querySelector('dialog[open], [role="alertdialog"]')
      )
        return;
      // Escape or Cmd+. triggers emergency stop
      if (e.key === 'Escape' || (e.metaKey && e.key === '.')) {
        e.preventDefault();
        if (previewOnly) onDismiss?.();
        else onEmergencyStop();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [shouldShow, onEmergencyStop, onDismiss, previewOnly]);

  // A resized window must never strand the frame off-screen.
  useEffect(() => {
    const onResize = () => {
      const rect = frameRef.current?.getBoundingClientRect();
      setOffset((current) => clampPipOffset(current, rect?.width || 288, rect?.height || 200));
    };
    if (shouldShow && !isMinimized) onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isHovering, isMinimized, shouldShow]);

  const onDragStart = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      if ((event.target as HTMLElement).closest('button, label, input')) return;
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origin: offset,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [offset]
  );

  const onDragMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rect = frameRef.current?.getBoundingClientRect();
    setOffset(
      clampPipOffset(
        {
          x: drag.origin.x + (event.clientX - drag.startX),
          y: drag.origin.y + (event.clientY - drag.startY),
        },
        rect?.width ?? 288,
        rect?.height ?? 200
      )
    );
  }, []);

  const onDragEnd = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    setOffset((current) => {
      writePipOffset(current);
      return current;
    });
  }, []);

  if (!shouldShow) return null;

  const positionStyle = {
    '--pip-z': PIP_Z_INDEX,
    zIndex: PIP_Z_INDEX,
    transform: `translate(${offset.x}px, ${offset.y}px)`,
  } as CSSProperties;

  if (isMinimized) {
    return (
      <div className="fixed right-6 top-14" style={positionStyle} data-pip-z={PIP_Z_INDEX}>
        <button
          type="button"
          onClick={() => setIsMinimized(false)}
          className="flex h-10 w-10 items-center justify-center rounded-full border border-accent/30 bg-accent/10 shadow-lg backdrop-blur-sm transition-colors hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          title={isZh ? '展开预览' : 'Expand preview'}
        >
          <Maximize2 className="h-4 w-4 text-accent" />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={frameRef}
      data-pip-z={PIP_Z_INDEX}
      className="fixed right-6 top-14 flex cursor-grab touch-none flex-col overflow-hidden rounded-lg border border-accent/20 bg-panel/95 shadow-xl backdrop-blur-sm active:cursor-grabbing"
      style={positionStyle}
      onMouseEnter={() => setIsHovering(true)}
      onMouseLeave={() => setIsHovering(false)}
      onPointerDown={onDragStart}
      onPointerMove={onDragMove}
      onPointerUp={onDragEnd}
      onPointerCancel={onDragEnd}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button, label, input')) return;
        setOffset({ x: 0, y: 0 });
        writePipOffset({ x: 0, y: 0 });
      }}
    >
      {/* Top-left takeover badge */}
      <div className="absolute left-3 top-3 z-20 flex items-center gap-1 rounded-full bg-accent/90 px-2 py-1 text-xs font-semibold text-accent-fg">
        <span className="h-1 w-1 rounded-full bg-accent-fg" aria-hidden="true" />
        <span>
          {previewOnly ? (isZh ? '实时预览' : 'Live preview') : isZh ? 'AI 控制中' : 'AI Active'}
        </span>
      </div>

      {onDismiss && (
        <button
          type="button"
          className="absolute right-2 top-2 z-20 rounded p-1"
          onClick={onDismiss}
          aria-label={isZh ? '关闭画中画' : 'Close picture-in-picture'}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}

      {/* Thumbnail frame */}
      <div className="relative w-72 overflow-hidden bg-surface-inspector pt-9">
        <div className="relative aspect-video w-full overflow-hidden bg-surface-inspector">
          {desktopPreview ??
            (thumbnailDataUrl ? (
              <img
                src={thumbnailDataUrl}
                alt={isZh ? '预览' : 'Preview'}
                className="h-full w-full object-cover"
                draggable={false}
              />
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-text-400">
                {isZh ? '等待捕获...' : 'Awaiting capture...'}
              </div>
            ))}
        </div>

        {/* Live cursor overlay */}
        {cursor && (
          <div
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2"
            style={{ left: cursor.x, top: cursor.y }}
          >
            <div className="relative flex h-3 w-3 items-center justify-center">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-50 motion-reduce:animate-none" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-accent shadow-sm" />
            </div>
          </div>
        )}

        {/* Action label */}
        {actionLabel && (
          <div className="absolute bottom-2 left-2 rounded-md bg-panel/90 px-2 py-1 text-xs text-text-100 backdrop-blur-sm">
            {actionLabel}
          </div>
        )}
      </div>

      {/* Bottom action bar (shown on hover) */}
      {isHovering ? (
        <div className="flex flex-col gap-2 border-t border-accent/10 bg-panel/80 p-2 backdrop-blur-sm">
          <div className="flex items-center gap-2 text-xs text-text-400">
            <div className="flex items-center gap-1">
              {isCUA ? (
                <>
                  <span>🖥</span>
                  <span>{isZh ? '桌面' : 'Desktop'}</span>
                </>
              ) : (
                <>
                  <span>🌐</span>
                  <span>{isZh ? '浏览器' : 'Browser'}</span>
                </>
              )}
            </div>
            <span>·</span>
            <span className="truncate">{targetLabel}</span>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onExpand}
              className="flex-1 rounded-md border border-accent/20 bg-accent/5 px-2 py-1.5 text-xs font-medium text-accent transition-colors hover:bg-accent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
            >
              {isZh ? '展开' : 'Expand'}
            </button>
            <button
              type="button"
              onClick={onTakeOver}
              className="flex-1 rounded-md border border-accent/20 bg-accent/5 px-2 py-1.5 text-xs font-medium text-accent transition-colors hover:bg-accent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
            >
              {isZh ? '接管' : 'Take Over'}
            </button>
            {!previewOnly && (
              <button
                type="button"
                onClick={onEmergencyStop}
                className="flex-1 rounded-md border border-red-400/30 bg-red-400/5 px-2 py-1.5 text-xs font-medium text-red-500 transition-colors hover:bg-red-400/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                title={isZh ? '急停 (Esc 或 ⌘.)' : 'Emergency stop (Esc or ⌘.)'}
              >
                {isZh ? '急停' : 'Stop'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsMinimized(true)}
              className="flex-1 rounded-md border border-accent/20 bg-accent/5 px-2 py-1.5 text-xs font-medium text-accent transition-colors hover:bg-accent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
            >
              {isZh ? '最小化' : 'Min'}
            </button>
          </div>
          {onToggleAutoPip && (
            <label className="flex items-center gap-2 text-xs text-text-400">
              <input
                type="checkbox"
                checked={autoPipEnabled}
                onChange={(e) => onToggleAutoPip(e.target.checked)}
                className="h-3 w-3"
              />
              <span>{isZh ? '自动弹窗' : 'Auto PiP'}</span>
            </label>
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between border-t border-accent/10 bg-panel/80 px-3 py-2 backdrop-blur-sm">
          <div className="text-xs text-text-400">
            {isCUA ? '🖥' : '🌐'} {targetLabel}
          </div>
          <button
            type="button"
            onClick={() => setIsMinimized(true)}
            className="rounded-md p-1 transition-colors hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
            aria-label={isZh ? '最小化' : 'Minimize'}
          >
            <Minimize2 className="h-3 w-3 text-text-400" />
          </button>
        </div>
      )}
    </div>
  );
}
