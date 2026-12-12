import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';
import { EASE_OUT } from '../motion/config';

type ModalSize = 'md' | 'lg' | 'dialog';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children?: React.ReactNode;
  size?: ModalSize;
  /** Hides the header close button (mirrors Codex Dialog showDialogClose: false). */
  showClose?: boolean;
  /** Extra classes merged onto the dialog panel (geometry/theme overrides). */
  className?: string;
  closeLabel?: string;
  placement?: 'center' | 'right';
}

const sizeClasses: Record<ModalSize, string> = {
  md: 'w-[460px] max-w-[92vw]',
  lg: 'w-[560px] max-w-[92vw]',
  dialog: 'w-[460px] max-w-[92vw]',
};

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

export function resolveModalFocusIndex(
  currentIndex: number,
  direction: 'forward' | 'backward',
  total: number
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0) return direction === 'forward' ? 0 : total - 1;
  return direction === 'forward' ? (currentIndex + 1) % total : (currentIndex - 1 + total) % total;
}

export default function Modal({
  isOpen,
  onClose,
  title,
  children,
  size = 'md',
  showClose = true,
  className,
  closeLabel = 'Close',
  placement = 'center',
}: ModalProps) {
  useBrowserViewOcclusion(isOpen);
  useEscapeDismissLayer({ enabled: isOpen, onDismiss: onClose, priority: 300 });
  const dialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    if (!isOpen) return;
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => {
      const firstFocusable = dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (firstFocusable ?? dialogRef.current)?.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      previouslyFocusedRef.current?.focus();
      previouslyFocusedRef.current = null;
    };
  }, [isOpen]);

  const drawer = placement === 'right';

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="modal-scrim"
          className={`fixed inset-0 z-modal flex scrim-modal ${drawer ? 'justify-end' : 'items-center justify-center'}`}
          onClick={onClose}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25, ease: EASE_OUT }}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
            aria-label={title ? undefined : 'Dialog'}
            tabIndex={-1}
            className={`${sizeClasses[size]} ${drawer ? 'h-full overflow-y-auto border-l' : 'rounded-2xl border'} border-border surface-panel-elevated shadow-modal ${className ?? ''}`}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key !== 'Tab') return;
              const focusable = Array.from(
                dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []
              ).filter(
                (element) =>
                  !element.hidden &&
                  element.getAttribute('tabindex') !== '-1' &&
                  element.getAttribute('aria-hidden') !== 'true'
              );
              if (focusable.length === 0) {
                event.preventDefault();
                dialogRef.current?.focus();
                return;
              }
              const nextIndex = resolveModalFocusIndex(
                focusable.indexOf(document.activeElement as HTMLElement),
                event.shiftKey ? 'backward' : 'forward',
                focusable.length
              );
              event.preventDefault();
              focusable[nextIndex]?.focus();
            }}
            initial={drawer ? { x: '100%' } : { opacity: 0, scale: 0.95 }}
            animate={drawer ? { x: 0 } : { opacity: 1, scale: 1 }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
          >
            {title || showClose ? (
              <div className="flex h-12 items-center justify-between border-b border-border-subtle px-5">
                <h2 id={titleId} className="text-text-primary text-sm font-medium">
                  {title}
                </h2>
                {showClose ? (
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label={closeLabel}
                    className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-control-hover hover:text-text-primary"
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="p-5">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
