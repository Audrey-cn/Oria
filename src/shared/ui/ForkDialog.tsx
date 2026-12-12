import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { useCallback, useEffect, useRef, useState } from 'react';
import { GitFork } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';
import { EASE_OUT } from '../motion/config';
import { tLang } from '../i18n';
import { useAppStore } from '../../stores/useAppStore';

// T-7 fork 对话框：从当前会话创建分支
// 镜像自 Codex fork 功能逻辑重写

interface ForkDialogProps {
  open: boolean;
  onClose: () => void;
  /** 当前会话标题（用于展示） */
  sessionTitle?: string;
  onConfirm: () => void | Promise<void>;
}

export function ForkDialog({ open, onClose, sessionTitle, onConfirm }: ForkDialogProps) {
  useBrowserViewOcclusion(open);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const actionStartedRef = useRef(false);
  const [isPending, setIsPending] = useState(false);
  const language = useAppStore((s) => s.settings.language);

  // Actions run immediately — no onExitComplete gating (same rationale as
  // ConfirmDialog: exit presence is unreliable here and deferred actions
  // never ran; the lingering exit clone also blocked mouse input).
  const handleClose = useCallback(
    (action: 'confirm' | 'cancel') => {
      if (actionStartedRef.current) return;
      actionStartedRef.current = true;
      previousFocusRef.current?.focus();
      if (action === 'confirm') {
        (async () => {
          setIsPending(true);
          try {
            await onConfirm();
          } finally {
            setIsPending(false);
          }
        })();
      }
      onClose();
    },
    [onConfirm, onClose]
  );

  // 打开时聚焦第一个可聚焦元素
  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    actionStartedRef.current = false;

    const container = dialogRef.current;
    if (!container) return;

    requestAnimationFrame(() => {
      const confirm = container.querySelector<HTMLElement>('[data-fork-dialog-confirm]');
      confirm?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const focusableSelector = 'button:not([disabled]), [tabindex]:not([tabindex="-1"])';
      const elements = Array.from(container.querySelectorAll<HTMLElement>(focusableSelector));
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
  }, [open]);

  useEscapeDismissLayer({
    enabled: open,
    onDismiss: () => handleClose('cancel'),
    priority: 300,
  });

  // 点击 overlay 关闭
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(event.target as Node)) {
        handleClose('cancel');
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open, handleClose]);

  if (!open) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="fork-dialog-scrim"
          className="fixed inset-0 z-modal flex items-center justify-center scrim-modal"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25, ease: EASE_OUT }}
        >
          <motion.div
            ref={dialogRef}
            key="fork-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-label={tLang(language, 'forkDialog.ariaLabel')}
            className="w-full max-w-sm rounded-[10px] bg-panel-elevated p-4 shadow-modal"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
          >
            {/* 标题行：GitFork icon + Fork */}
            <div className="mb-3 flex items-center gap-2">
              <GitFork className="h-4 w-4 text-text-200" />
              <h2 className="text-sm font-semibold text-text-100">
                {tLang(language, 'forkDialog.title')}
              </h2>
            </div>

            {/* 说明文字 */}
            <p className="mb-1 text-sm leading-relaxed text-text-200">
              {sessionTitle
                ? tLang(language, 'forkDialog.description', { title: sessionTitle })
                : tLang(language, 'forkDialog.descriptionFallback')}
            </p>
            <p className="mb-4 text-xs text-text-400">
              {tLang(language, 'forkDialog.historyNote')}
            </p>

            {/* 按钮行 */}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={isPending}
                onClick={() => handleClose('cancel')}
                className="h-8 rounded-md bg-control px-3 text-sm text-text-400 transition-colors hover:bg-control-hover hover:text-text-200 disabled:cursor-default disabled:opacity-60"
              >
                {tLang(language, 'common.cancel')}
              </button>
              <button
                type="button"
                autoFocus
                data-fork-dialog-confirm
                disabled={isPending}
                onClick={() => void handleClose('confirm')}
                className="h-8 rounded-md bg-accent px-3 text-sm text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-default disabled:opacity-60"
              >
                {isPending
                  ? tLang(language, 'forkDialog.confirmPending')
                  : tLang(language, 'forkDialog.confirm')}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
