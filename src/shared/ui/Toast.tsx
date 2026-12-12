import React, { useCallback, useEffect, useId, useState } from 'react';
import { motion } from 'motion/react';
import { X } from 'lucide-react';

type ToastType = 'success' | 'error' | 'warning' | 'info';

interface ToastProps {
  message: string;
  type?: ToastType;
  duration?: number;
  onClose?: () => void;
}

const colorMap: Record<ToastType, string> = {
  success: 'border-success/30 bg-panel-elevated text-success',
  error: 'border-danger/30 bg-panel-elevated text-danger',
  warning: 'border-warning/30 bg-panel-elevated text-warning',
  info: 'border-border bg-panel-elevated text-text-200',
};

export default function Toast({ message, type = 'info', duration = 3000, onClose }: ToastProps) {
  const toastId = useId();
  const [isVisible, setIsVisible] = useState(true);

  // Dismiss immediately — no AnimatePresence exit gating. Exit presence is
  // unreliable in this environment (the exit clone lingered with
  // pointer-events:auto, blocking mouse input) and the deferred onClose
  // (fired from onExitComplete) never ran.
  const dismiss = useCallback(() => {
    setIsVisible(false);
    onClose?.();
  }, [onClose]);

  useEffect(() => {
    const timer = setTimeout(dismiss, duration);

    return () => clearTimeout(timer);
  }, [duration, dismiss]);

  if (!isVisible) return null;

  return (
    <motion.div
      key={toastId}
      id={toastId}
      role="alert"
      aria-live="polite"
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1] }}
      className={`fixed bottom-4 right-4 z-toast flex min-w-[280px] items-center gap-3 rounded-lg border px-4 py-3 text-sm shadow-popover ${colorMap[type]}`}
    >
      <span className="min-w-0 flex-1">{message}</span>
      <button
        onClick={dismiss}
        className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-text-400 transition-colors hover:bg-control-hover hover:text-text-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </motion.div>
  );
}
