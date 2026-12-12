import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import ReactDOM from 'react-dom';
const { createPortal } = ReactDOM;
import { useCallback, useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';

interface InlineEditProps {
  position: { x: number; y: number };
  initialValue: string;
  placeholder?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export function InlineEdit({
  position,
  initialValue,
  placeholder,
  onSubmit,
  onCancel,
}: InlineEditProps) {
  useBrowserViewOcclusion(true);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, []);

  // Actions run immediately — no AnimatePresence exit gating. Exit presence
  // tracking proved unreliable in this environment (the exit clone lingered
  // with pointer-events:auto, blocking input) and deferred actions never ran.
  const handleClose = useCallback(() => {
    onCancel();
  }, [onCancel]);

  const handleSubmit = useCallback(() => {
    const value = inputRef.current?.value.trim();
    if (value && value !== initialValue) {
      onSubmit(value);
    } else {
      onCancel();
    }
  }, [initialValue, onSubmit, onCancel]);

  useEscapeDismissLayer({ enabled: true, onDismiss: handleClose, priority: 200 });

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (inputRef.current && !inputRef.current.contains(event.target as Node)) {
        handleSubmit();
      }
    };
    const timer = setTimeout(() => document.addEventListener('mousedown', handlePointerDown), 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [handleSubmit]);

  const left = Math.max(8, Math.min(position.x, window.innerWidth - 260 - 8));
  const top = Math.max(8, Math.min(position.y, window.innerHeight - 44 - 8));

  return createPortal(
    <motion.div
      key="inline-edit"
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
      className="fixed z-top-layer flex items-center rounded-[10px] border border-border-subtle surface-floating p-1 shadow-popover"
      style={{ left, top }}
    >
      <input
        ref={inputRef}
        type="text"
        defaultValue={initialValue}
        placeholder={placeholder}
        aria-label={placeholder ?? 'Edit value'}
        className="h-7 w-[240px] rounded-md bg-transparent px-2 text-sm text-text-100 outline-none placeholder:text-text-500"
        onKeyDown={(e) => {
          if (e.key === 'Enter') handleSubmit();
        }}
      />
    </motion.div>,
    document.body
  );
}
