import { motion } from 'motion/react';
import { Plus } from 'lucide-react';
import type { MessageSelectionOverlayState } from '../hooks/useMessageSelectionOverlay';

interface MessageSelectionOverlayProps {
  selection: MessageSelectionOverlayState;
  label: string;
  onAdd: () => void;
}

export function MessageSelectionOverlay({ selection, label, onAdd }: MessageSelectionOverlayProps) {
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
      className="absolute z-floating"
      style={{
        left: selection.left,
        top: selection.top,
        transform: 'translate(-50%, -100%)',
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        onClick={onAdd}
        className="inline-flex h-8 items-center gap-1.5 rounded-full surface-floating px-3 text-xs font-medium text-text-200 shadow-popover transition-colors hover:bg-control-hover hover:text-text-100"
        aria-label={label}
        title={label}
      >
        <Plus size={14} />
        {label}
      </button>
    </motion.div>
  );
}
