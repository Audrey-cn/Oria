import { ArrowDown } from 'lucide-react';

interface MessageJumpToLatestButtonProps {
  bottom: number;
  hasUnseenLatest: boolean;
  jumpLabel: string;
  newOutputLabel: string;
  onClick: () => void;
}

export function MessageJumpToLatestButton({
  bottom,
  hasUnseenLatest,
  jumpLabel,
  newOutputLabel,
  onClick,
}: MessageJumpToLatestButtonProps) {
  const label = hasUnseenLatest ? newOutputLabel : jumpLabel;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="absolute right-5 z-overlay inline-flex h-8 items-center gap-1.5 rounded-full surface-floating px-3 text-xs text-text-300 shadow-popover transition-colors hover:bg-control-hover hover:text-text-100"
      style={{ bottom }}
    >
      <ArrowDown size={14} />
      {label}
    </button>
  );
}
