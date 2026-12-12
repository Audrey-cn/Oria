// B8 批3（契约 §6.1/§6.3）：Codex `Ao`（Radix rich variant tooltip）的 NC 重写（R3）。
// Codex 用 Radix Tooltip：delayDuration 0 / interactive / side top / sideOffset 8（plan pill）或 4
// （diff pill）/ tooltipMaxWidth `min(24rem, var(--radix-tooltip-content-available-width),
// calc(100vw - 16px))`；NC 无 Radix → 自绘：portal 到 body + fixed 定位 + hover 门控（150ms 宽限）
// + Escape 关闭。几何/文案按 docs/codex-alignment/2026-08-24-b8-topbar-contract.md §6.3/§6.4 值级。
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;

const VIEWPORT_PADDING = 8;

/** Ao interactive hover 宽限：指针离开触发面/Tooltip 后仍短暂停留（Radix hover-out 类似语义）。 */
const HOVER_CLOSE_GRACE_MS = 150;

interface CodexHoverTooltipProps {
  content: ReactNode;
  children: ReactNode;
  /** Ao sideOffset：plan pill 8 / diff pill 4（契约 §6.4）。 */
  sideOffset?: number;
  /** Ao tooltipMaxWidth 值级（NC 无 Radix available-width 变量 → calc(100vw - 16px)）。 */
  maxWidth?: string;
  /** Ao interactive=true：content 纳入 hover 门控（子内容可交互）。 */
  interactive?: boolean;
  /** 内容根类（SO 逐字类由此传入，含 vertical-scroll-fade-mask 内层）。 */
  contentClassName?: string;
  disabled?: boolean;
}

interface TooltipPosition {
  top: number;
  left: number;
}

function calculatePillTooltipPosition(
  anchorRect: DOMRect,
  size: { width: number; height: number },
  sideOffset: number
): TooltipPosition {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(size.width, viewportWidth - VIEWPORT_PADDING * 2);
  const height = Math.min(size.height, viewportHeight - VIEWPORT_PADDING * 2);

  // side top 优先（Ao side: top）；上方空间不足则翻转到下方（Radix flip 行为值级）
  const spaceAbove = anchorRect.top - VIEWPORT_PADDING;
  const spaceBelow = viewportHeight - anchorRect.bottom - VIEWPORT_PADDING;
  const top =
    spaceAbove >= height + sideOffset || spaceAbove >= spaceBelow
      ? anchorRect.top - sideOffset - height
      : Math.min(viewportHeight - height - VIEWPORT_PADDING, anchorRect.bottom + sideOffset);

  // align 居中（Ao 默认），钳制在视口内
  const left = Math.max(
    VIEWPORT_PADDING,
    Math.min(
      anchorRect.left + anchorRect.width / 2 - width / 2,
      viewportWidth - width - VIEWPORT_PADDING
    )
  );

  return { top: Math.max(VIEWPORT_PADDING, top), left };
}

export function CodexHoverTooltip({
  content,
  children,
  sideOffset = 8,
  maxWidth = 'min(24rem, calc(100vw - 16px))',
  interactive = true,
  contentClassName = '',
  disabled = false,
}: CodexHoverTooltipProps): ReactNode {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState<TooltipPosition>({ top: 0, left: 0 });

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => setIsOpen(false), HOVER_CLOSE_GRACE_MS);
  }, [clearCloseTimer]);

  const open = useCallback(() => {
    clearCloseTimer();
    setIsOpen(true);
  }, [clearCloseTimer]);

  useLayoutEffect(() => {
    if (!isOpen || !triggerRef.current || !contentRef.current) return;

    const updatePosition = () => {
      const anchor = triggerRef.current;
      const content = contentRef.current;
      if (!anchor || !content) return;
      setPosition(
        calculatePillTooltipPosition(
          anchor.getBoundingClientRect(),
          { width: content.offsetWidth, height: content.offsetHeight },
          sideOffset
        )
      );
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen, sideOffset]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  useLayoutEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  const triggerProps = {
    onPointerEnter: disabled ? undefined : open,
    onPointerLeave: disabled ? undefined : scheduleClose,
    onFocus: disabled ? undefined : open,
    onBlur: disabled ? undefined : scheduleClose,
  };

  return (
    <>
      <span ref={triggerRef} className="inline-flex" {...triggerProps}>
        {children}
      </span>
      {isOpen &&
        createPortal(
          <div
            ref={contentRef}
            role="tooltip"
            data-codex-rich-tooltip
            className="animate-menu-enter overflow-hidden rounded-xl border border-border-subtle surface-floating shadow-popover"
            style={{
              position: 'fixed',
              top: position.top,
              left: position.left,
              maxWidth,
              zIndex: 200,
            }}
            onPointerEnter={interactive ? open : undefined}
            onPointerLeave={interactive ? scheduleClose : undefined}
          >
            <div className={`${contentClassName} ${interactive ? '' : 'pointer-events-none'}`}>
              {content}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
