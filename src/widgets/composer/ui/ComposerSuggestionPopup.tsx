import { AnimatePresence, motion } from 'motion/react';
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

interface ComposerSuggestionPopupProps {
  visible: boolean;
  anchorRef?: RefObject<HTMLElement | null>;
  anchorRect?: DOMRect | null;
  kind: 'mention' | 'slash' | 'file';
  label?: string;
  children: ReactNode;
}

const EDGE = 8;
const GAP = 4;
const LIST_HEIGHT = 240;

export function ComposerSuggestionPopup({
  visible,
  anchorRef,
  anchorRect,
  kind,
  label,
  children,
}: ComposerSuggestionPopupProps) {
  const popup = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const mention = kind === 'mention';

  useLayoutEffect(() => {
    const surface = popup.current;
    const scroller = list.current;
    if (!visible || !surface || !scroller) return;
    const anchor = anchorRef?.current;
    function place() {
      const rect = anchor?.getBoundingClientRect() ?? anchorRect;
      if (!surface || !scroller || !rect) return;
      const width = Math.min(mention ? 280 : 320, Math.max(0, window.innerWidth - EDGE * 2));
      const above = rect.top - EDGE - GAP;
      const below = window.innerHeight - rect.bottom - EDGE - GAP;
      const openAbove = above >= below;
      const available = openAbove ? above : below;
      surface.style.width = width + 'px';
      surface.style.left =
        Math.max(EDGE, Math.min(rect.left, window.innerWidth - EDGE - width)) + 'px';
      surface.style.top = openAbove ? 'auto' : rect.bottom + GAP + 'px';
      surface.style.bottom = openAbove ? window.innerHeight - rect.top + GAP + 'px' : 'auto';
      scroller.style.maxHeight = Math.max(0, Math.min(LIST_HEIGHT, available - 2)) + 'px';

      // Only move the suggestion list. scrollIntoView also scrolls overflow-hidden
      // ancestors, which can push the entire composer out of the viewport.
      const active = scroller.querySelector(
        '[data-mention-selected="true"], [data-completion-selected="true"]'
      );
      if (!active) return;
      const row = active.getBoundingClientRect();
      const viewport = scroller.getBoundingClientRect();
      if (row.top < viewport.top) scroller.scrollTop += row.top - viewport.top;
      else if (row.bottom > viewport.bottom) scroller.scrollTop += row.bottom - viewport.bottom;
    }
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (anchor) observer?.observe(anchor);
    window.addEventListener('resize', place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
    };
  });

  // A filtered or transformed composer card establishes its own fixed-position
  // containing block. The textarea's DOMRect is relative to the viewport.
  const content = (
    <AnimatePresence>
      {visible && (
        <motion.div
          key={kind}
          ref={popup}
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
          className="fixed z-popover overflow-hidden rounded-[10px] border border-border-subtle surface-floating shadow-popover"
          onMouseDown={(event) => event.preventDefault()}
        >
          <div
            ref={list}
            role={mention ? undefined : 'listbox'}
            aria-label={label}
            data-composer-completion-drawer={mention ? undefined : kind}
            className="max-h-[240px] overflow-y-auto overscroll-contain p-1"
          >
            {children}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
