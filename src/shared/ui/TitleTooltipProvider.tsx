import { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface TooltipState {
  text: string;
  left: number;
  top: number;
  placement: 'top' | 'bottom';
  anchorRect: DOMRect;
}

const TOOLTIP_OFFSET = 8;
const VIEWPORT_PADDING = 12;
const MAX_TOOLTIP_WIDTH = 280;
const ESTIMATED_TOOLTIP_HEIGHT = 32;

function tooltipTargetFromEvent(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  return target.closest('[title], [data-tooltip-title]') as HTMLElement | null;
}

function restoreNativeTitle(element: HTMLElement | null) {
  if (!element) return;
  const storedTitle = element.dataset.tooltipTitle;
  if (!storedTitle) return;
  element.setAttribute('title', storedTitle);
  delete element.dataset.tooltipTitle;
}

function calculateTooltipPosition(
  anchorRect: DOMRect,
  size: { width: number; height: number } = {
    width: MAX_TOOLTIP_WIDTH,
    height: ESTIMATED_TOOLTIP_HEIGHT,
  }
): Pick<TooltipState, 'left' | 'top' | 'placement'> {
  const width = Math.min(size.width || MAX_TOOLTIP_WIDTH, window.innerWidth - VIEWPORT_PADDING * 2);
  const height = size.height || ESTIMATED_TOOLTIP_HEIGHT;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const spaceAbove = anchorRect.top - VIEWPORT_PADDING;
  const spaceBelow = viewportHeight - anchorRect.bottom - VIEWPORT_PADDING;

  const left = Math.max(
    VIEWPORT_PADDING,
    Math.min(
      anchorRect.left + anchorRect.width / 2 - width / 2,
      viewportWidth - width - VIEWPORT_PADDING
    )
  );

  if (spaceAbove >= height + TOOLTIP_OFFSET || spaceAbove >= spaceBelow) {
    return {
      left,
      top: Math.max(VIEWPORT_PADDING, anchorRect.top - TOOLTIP_OFFSET - height),
      placement: 'top',
    };
  }

  return {
    left,
    top: Math.min(viewportHeight - height - VIEWPORT_PADDING, anchorRect.bottom + TOOLTIP_OFFSET),
    placement: 'bottom',
  };
}

export function TitleTooltipProvider() {
  const activeTargetRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  useLayoutEffect(() => {
    if (!tooltip || !tooltipRef.current) return;

    const rect = tooltipRef.current.getBoundingClientRect();
    const nextPosition = calculateTooltipPosition(tooltip.anchorRect, {
      width: rect.width,
      height: rect.height,
    });

    if (
      nextPosition.left !== tooltip.left ||
      nextPosition.top !== tooltip.top ||
      nextPosition.placement !== tooltip.placement
    ) {
      setTooltip((current) => (current ? { ...current, ...nextPosition } : current));
    }
  }, [tooltip]);

  useEffect(() => {
    const hideTooltip = () => {
      restoreNativeTitle(activeTargetRef.current);
      activeTargetRef.current = null;
      setTooltip(null);
    };

    const showTooltip = (target: HTMLElement | null) => {
      if (!target || target.dataset.tooltipDisabled === 'true') return;
      const title = target.getAttribute('title') || target.dataset.tooltipTitle;
      const text = title?.trim();
      if (!text) return;

      if (activeTargetRef.current && activeTargetRef.current !== target) {
        restoreNativeTitle(activeTargetRef.current);
      }

      activeTargetRef.current = target;
      target.dataset.tooltipTitle = text;
      target.removeAttribute('title');

      setTooltip({
        text,
        anchorRect: target.getBoundingClientRect(),
        ...calculateTooltipPosition(target.getBoundingClientRect()),
      });
    };

    const handlePointerOver = (event: PointerEvent) => {
      showTooltip(tooltipTargetFromEvent(event.target));
    };

    const handlePointerOut = (event: PointerEvent) => {
      const target = activeTargetRef.current;
      if (!target) return;
      const relatedTarget = event.relatedTarget;
      if (relatedTarget instanceof Node && target.contains(relatedTarget)) return;
      hideTooltip();
    };

    const handleFocusIn = (event: FocusEvent) => {
      showTooltip(tooltipTargetFromEvent(event.target));
    };

    const handleFocusOut = () => {
      hideTooltip();
    };

    document.addEventListener('pointerover', handlePointerOver, true);
    document.addEventListener('pointerout', handlePointerOut, true);
    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('focusout', handleFocusOut, true);
    window.addEventListener('scroll', hideTooltip, true);
    window.addEventListener('resize', hideTooltip);

    return () => {
      document.removeEventListener('pointerover', handlePointerOver, true);
      document.removeEventListener('pointerout', handlePointerOut, true);
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('focusout', handleFocusOut, true);
      window.removeEventListener('scroll', hideTooltip, true);
      window.removeEventListener('resize', hideTooltip);
      restoreNativeTitle(activeTargetRef.current);
    };
  }, []);

  if (!tooltip) return null;

  return (
    <div
      ref={tooltipRef}
      role="tooltip"
      data-placement={tooltip.placement}
      className="pointer-events-none fixed z-tooltip max-w-[280px] rounded-lg surface-floating px-2.5 py-1.5 text-xs leading-4 text-text-300 shadow-popover"
      style={{
        left: tooltip.left,
        top: tooltip.top,
      }}
    >
      <span className="block whitespace-pre-line break-words [overflow-wrap:anywhere]">
        {tooltip.text}
      </span>
    </div>
  );
}
