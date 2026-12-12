import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { X } from 'lucide-react';
import { motion } from 'motion/react';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';

interface PopoverPosition {
  top: number;
  left: number;
  placement: 'bottom' | 'top' | 'bottom-left' | 'top-left';
}

interface PopoverProps {
  isOpen: boolean;
  anchorRef?: React.RefObject<HTMLElement | null>;
  children: ReactNode;
  onClose?: () => void;
  className?: string;
  align?: 'left' | 'right' | 'auto';
  showCloseButton?: boolean;
  modal?: boolean;
  ignoreOutsideSelector?: string;
  sideOffset?: number;
  /**
   * Codex 浮层顶缘 inset：固定 top = topInset（`--thread-floating-content-top-inset` = 58px，
   * 契约 §2.2 fws / §2.3），不再锚定 anchor 垂直位置。设置后允许 anchorRef 为 null
   * （CodexShell 传 `{current:null}`），水平位置退化为右缘贴齐。
   */
  topInset?: number;
  viewportPadding?: number;
  /**
   * Bottom edge clamp, decoupled from viewportPadding so the Codex floating
   * surface can keep pe-4 (16px) horizontally while honoring
   * `--thread-floating-content-bottom-inset` (12px). Defaults to viewportPadding.
   */
  bottomPadding?: number;
  surfaceRadius?: number;
  surfaceVariant?: 'default' | 'summary';
  /** Header overlays may span the native browser once it is occluded. */
  viewportBoundary?: 'chat' | 'window';
}

const PADDING = 8;

function getEffectiveViewportWidth(): number {
  const rightPanel = document.querySelector('[data-workspace-placement="right"]');
  if (rightPanel) {
    const rect = rightPanel.getBoundingClientRect();
    if (rect.width > 10) {
      return rect.left;
    }
  }
  return window.innerWidth;
}

function calculatePosition(
  anchor: HTMLElement | null,
  popover: HTMLElement,
  align: 'left' | 'right' | 'auto',
  sideOffset: number,
  viewportPadding: number,
  bottomPadding: number,
  topInset?: number,
  viewportBoundary: 'chat' | 'window' = 'chat'
): PopoverPosition {
  const anchorRect = anchor?.getBoundingClientRect() ?? null;
  const popoverRect = popover.getBoundingClientRect();
  const viewportHeight = window.innerHeight;
  const effectiveWidth =
    viewportBoundary === 'window' ? window.innerWidth : getEffectiveViewportWidth();

  const spaceBelow = anchorRect ? viewportHeight - anchorRect.bottom : 0;
  const spaceAbove = anchorRect ? anchorRect.top : 0;
  const spaceRight = anchorRect ? effectiveWidth - anchorRect.right : 0;

  const needsHeight = popoverRect.height > spaceBelow && popoverRect.height > spaceAbove;

  let placement: PopoverPosition['placement'];
  let top: number;

  if (topInset !== undefined) {
    // Codex 浮层 Root（fws）：top-(--thread-floating-content-top-inset) = 58px
    placement = 'bottom';
    top = topInset;
  } else if (spaceBelow >= popoverRect.height || spaceBelow >= spaceAbove) {
    placement = 'bottom';
    top = (anchorRect?.bottom ?? 0) + sideOffset;
  } else {
    placement = 'top';
    top = (anchorRect?.top ?? 0) - popoverRect.height - sideOffset;
  }

  if (needsHeight && anchorRect) {
    popover.style.maxHeight = `${Math.max(spaceBelow, spaceAbove) - viewportPadding - bottomPadding}px`;
    popover.style.overflowY = 'auto';
  }

  let left: number;
  const resolvedAlign =
    align === 'auto'
      ? anchorRect
        ? spaceRight >= popoverRect.width
          ? 'right'
          : 'left'
        : 'right'
      : align;

  if (resolvedAlign === 'right') {
    left = anchorRect
      ? Math.min(anchorRect.left, effectiveWidth - popoverRect.width - viewportPadding)
      : effectiveWidth - popoverRect.width - viewportPadding;
  } else {
    left = anchorRect
      ? Math.max(viewportPadding, anchorRect.right - popoverRect.width)
      : effectiveWidth - popoverRect.width - viewportPadding;
  }

  left = Math.max(
    viewportPadding,
    Math.min(left, effectiveWidth - popoverRect.width - viewportPadding)
  );
  top = Math.max(
    viewportPadding,
    Math.min(top, viewportHeight - popoverRect.height - bottomPadding)
  );

  return { top, left, placement };
}

export function Popover({
  isOpen,
  anchorRef,
  children,
  onClose,
  className = '',
  align = 'right',
  showCloseButton = true,
  modal = true,
  ignoreOutsideSelector,
  sideOffset = PADDING,
  topInset,
  viewportPadding = PADDING,
  bottomPadding = viewportPadding,
  surfaceRadius,
  surfaceVariant = 'default',
  viewportBoundary = 'chat',
}: PopoverProps) {
  useBrowserViewOcclusion(isOpen);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<PopoverPosition>({
    top: 0,
    left: 0,
    placement: 'bottom',
  });

  // Render gates directly on `isOpen`. The previous isVisible/isClosing state
  // machine existed only to hold the panel through its exit animation; Animate-
  // Presence's exit clone lingers with pointer-events:auto in this environment
  // and blocked all mouse input after close.
  useEscapeDismissLayer({ enabled: isOpen, onDismiss: () => onClose?.(), priority: 9999 });

  useEffect(() => {
    if (!isOpen || !popoverRef.current) return;
    if (!anchorRef?.current && topInset === undefined) return;

    const updatePosition = () => {
      if (!popoverRef.current) return;
      if (!anchorRef?.current && topInset === undefined) return;
      const pos = calculatePosition(
        anchorRef?.current ?? null,
        popoverRef.current,
        align,
        sideOffset,
        viewportPadding,
        bottomPadding,
        topInset,
        viewportBoundary
      );
      setPosition(pos);
    };

    updatePosition();

    const rightPanel = document.querySelector('[data-workspace-placement="right"]');
    const observers: ResizeObserver[] = [];

    const createObserver = (element: Element | null) => {
      if (!element) return;
      const observer = new ResizeObserver(() => updatePosition());
      observer.observe(element);
      observers.push(observer);
    };

    createObserver(anchorRef?.current ?? null);
    createObserver(rightPanel);

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);

    return () => {
      observers.forEach((o) => o.disconnect());
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [
    isOpen,
    anchorRef,
    align,
    sideOffset,
    topInset,
    viewportPadding,
    bottomPadding,
    viewportBoundary,
  ]);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (ignoreOutsideSelector && target?.closest?.(ignoreOutsideSelector)) return;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(event.target as Node) &&
        anchorRef?.current &&
        !anchorRef.current.contains(event.target as Node)
      ) {
        onClose?.();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, onClose, anchorRef, ignoreOutsideSelector]);

  return createPortal(
    <>
      {isOpen && (
        <motion.div
          key="popover-wrapper"
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25 }}
          style={{ position: 'fixed', inset: 0, zIndex: 9997, pointerEvents: 'none' }}
        >
          {modal && (
            <div
              className="fixed inset-0 z-[9998]"
              onClick={onClose}
              aria-hidden="true"
              style={{ pointerEvents: 'auto' }}
            />
          )}
          <div
            ref={popoverRef}
            data-codex-summary-popover={surfaceVariant === 'summary' ? true : undefined}
            className={`${
              surfaceVariant === 'summary'
                ? 'bg-summary-panel shadow-summary-panel'
                : 'rounded-[10px] border border-border-subtle surface-floating shadow-popover'
            } ${className}`}
            style={{
              position: 'fixed',
              top: `${position.top}px`,
              left: `${position.left}px`,
              zIndex: 9999,
              borderRadius: surfaceRadius,
              pointerEvents: 'auto',
            }}
          >
            {showCloseButton && (
              <button
                type="button"
                onClick={onClose}
                className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
                aria-label="Close"
              >
                <X size={14} />
              </button>
            )}
            {children}
          </div>
        </motion.div>
      )}
    </>,
    document.body
  );
}
