import { i18n } from '../i18n';
import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';

interface ConfirmDialogProps {
  message: string;
  /** 可选标题行（如 Codex 关闭确认 `sideChat.closeConfirmation.title`）。 */
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  /** 提供时渲染复选框（如「不再询问」）；勾选值经 onConfirm 第二参回传。 */
  dontAskAgainLabel?: string;
  onConfirm: (dontAskAgain?: boolean) => void | boolean | Promise<void | boolean>;
  onCancel: () => void;
}

export function ConfirmDialog({
  message,
  title,
  confirmLabel,
  cancelLabel,
  danger = true,
  dontAskAgainLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const actionStartedRef = useRef(false);
  const [isClosing, setIsClosing] = useState(false);
  useBrowserViewOcclusion(!isClosing);
  const [dontAskAgain, setDontAskAgain] = useState(false);

  const handleClose = useCallback(
    (action: 'confirm' | 'cancel') => {
      if (actionStartedRef.current) return;
      actionStartedRef.current = true;
      setIsClosing(true);
      // Restore focus to the element that was active before the dialog opened.
      previousFocusRef.current?.focus();
      if (action === 'confirm') {
        Promise.resolve(onConfirm(dontAskAgainLabel ? dontAskAgain : undefined)).then(
          (confirmed) => {
            if (confirmed === false) {
              actionStartedRef.current = false;
              setIsClosing(false);
            }
          }
        );
      } else onCancel();
    },
    [dontAskAgain, dontAskAgainLabel, onConfirm, onCancel]
  );

  // Focus the first focusable element on mount and trap Tab cycling.
  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const container = dialogRef.current;
    if (!container) return;

    const focusableSelector =
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
    const getFocusable = () =>
      Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter(
        (el) => !el.hasAttribute('disabled') && el.tabIndex !== -1
      );

    // Focus the primary action so plain Enter confirms immediately. Users can
    // still Tab to Cancel and activate it with Enter through native semantics.
    requestAnimationFrame(() => {
      const elements = getFocusable();
      const confirm = container.querySelector<HTMLElement>('[data-confirm-dialog-primary]');
      (confirm ?? elements[0])?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;

      const elements = getFocusable();
      if (elements.length === 0) return;

      const first = elements[0];
      const last = elements[elements.length - 1];

      if (event.shiftKey) {
        if (document.activeElement === first) {
          event.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEscapeDismissLayer({ enabled: true, onDismiss: () => handleClose('cancel'), priority: 300 });

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(event.target as Node)) {
        handleClose('cancel');
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [handleClose]);

  // Enter animation only — no `exit` props and no onExitComplete gating.
  // AnimatePresence's exit presence tracking proved unreliable in this
  // environment: the exit clone lingered in the DOM with pointer-events:auto,
  // blocking all mouse input, and an action deferred to onExitComplete never
  // ran. Actions execute immediately in handleClose; the dialog unmounts
  // instantly on close.
  return createPortal(
    <AnimatePresence>
      {!isClosing && (
        <motion.div
          key="confirm-dialog-scrim"
          className="fixed inset-0 z-modal flex items-center justify-center scrim-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
        >
          <motion.div
            ref={dialogRef}
            className="w-[420px] max-w-[92vw] rounded-2xl border border-border surface-panel-elevated p-5 shadow-modal"
            role="alertdialog"
            aria-modal="true"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
          >
            {title ? <h2 className="mb-2 text-sm font-semibold text-text-100">{title}</h2> : null}
            <p className="mb-4 text-sm leading-relaxed text-text-200">{message}</p>
            {dontAskAgainLabel ? (
              <label
                className="mb-4 flex cursor-pointer items-center gap-2 text-xs text-text-400"
                data-confirm-dialog-dont-ask
              >
                <input
                  type="checkbox"
                  checked={dontAskAgain}
                  onChange={(event) => setDontAskAgain(event.target.checked)}
                  className="h-3.5 w-3.5 accent-current"
                />
                {dontAskAgainLabel}
              </label>
            ) : null}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={isClosing}
                onClick={() => handleClose('cancel')}
                className="h-8 rounded-md bg-control px-3 text-sm text-text-400 transition-colors hover:bg-control-hover hover:text-text-200 disabled:cursor-default disabled:opacity-60"
              >
                {cancelLabel || i18n.t('common.cancel')}
              </button>
              <button
                type="button"
                autoFocus
                data-confirm-dialog-primary
                disabled={isClosing}
                onClick={() => handleClose('confirm')}
                className={`h-8 rounded-md px-3 text-sm transition-colors disabled:cursor-default disabled:opacity-60 ${danger ? 'bg-danger text-accent-fg hover:bg-danger/90' : 'bg-accent text-accent-fg hover:bg-accent-hover'}`}
              >
                {confirmLabel || i18n.t('common.confirm')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
