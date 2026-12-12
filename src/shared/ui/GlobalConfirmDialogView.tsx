import { i18n } from '../i18n';
import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import { AnimatePresence, motion } from 'motion/react';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { useCallback } from 'react';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';
import { EASE_OUT } from '../motion/config';
import { useConfirmStore } from './GlobalConfirmDialog';

export function GlobalConfirmDialog() {
  const state = useConfirmStore((s) => s.state);
  useBrowserViewOcclusion(Boolean(state));

  const handleClose = useCallback((value: boolean) => {
    const currentState = useConfirmStore.getState().state;
    if (!currentState?.resolve) return;
    // Resolve immediately — the awaiting consumer must not wait on the exit
    // animation (same rationale as ConfirmDialog).
    currentState.resolve(value);
    // Clearing store state unmounts the child. Enter animation only — no
    // `exit` props: AnimatePresence's exit presence tracking proved unreliable
    // in this environment (the exit clone lingered with pointer-events:auto,
    // blocking all mouse input) and anything gated on onExitComplete never ran.
    useConfirmStore.setState({ state: null });
  }, []);

  useEscapeDismissLayer({
    enabled: Boolean(state),
    onDismiss: () => handleClose(false),
    priority: 300,
  });

  return createPortal(
    <AnimatePresence>
      {state && (
        <motion.div
          key="confirm-scrim"
          className="fixed inset-0 z-modal flex items-center justify-center scrim-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25, ease: EASE_OUT }}
        >
          <motion.div
            className="w-[420px] max-w-[92vw] rounded-2xl border border-border surface-panel-elevated p-5 shadow-modal"
            role="alertdialog"
            aria-modal="true"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
          >
            {state?.title ? (
              <p className="mb-2 text-sm font-semibold text-text-100">{state.title}</p>
            ) : null}
            <p className="mb-4 text-sm leading-relaxed text-text-200">{state?.message}</p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => handleClose(false)}
                className="h-8 rounded-md bg-control px-3 text-sm text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
              >
                {state?.cancelLabel || i18n.t('common.cancel')}
              </button>
              <button
                type="button"
                autoFocus
                data-global-confirm-dialog-primary
                onClick={() => handleClose(true)}
                className={`h-8 rounded-md px-3 text-sm transition-colors ${state?.danger !== false ? 'bg-danger text-accent-fg hover:bg-danger/90' : 'bg-accent text-accent-fg hover:bg-accent-hover'}`}
              >
                {state?.confirmLabel || i18n.t('common.confirm')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
