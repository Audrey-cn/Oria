import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { MoreHorizontal, RefreshCw } from 'lucide-react';
import { useEscapeDismissLayer } from '../../../../../shared/hooks/useEscapeDismissLayer';

const PAGE_MORE_MENU_ITEM_CLASSES =
  'flex h-8 w-full items-center gap-2 rounded px-2 text-left text-sm text-text-200 hover:bg-control-hover hover:text-text-100';

function useDismissableLayer(
  open: boolean,
  onClose: () => void,
  ref: RefObject<HTMLElement | null>
) {
  useEscapeDismissLayer({ enabled: open, onDismiss: onClose, priority: 400 });

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (ref.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [onClose, open, ref]);
}

export function SkillsMoreMenu({
  onRefresh,
  isRefreshing,
}: {
  onRefresh: () => void;
  isRefreshing: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismissableLayer(open, close, ref);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-100"
      >
        <MoreHorizontal size={16} />
      </button>
      <div
        className={`absolute right-0 top-9 z-10 min-w-[140px] rounded-md border border-border-subtle bg-bg-100 p-1 shadow-lg ${
          open ? '' : 'hidden'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            onRefresh();
            setOpen(false);
          }}
          disabled={isRefreshing}
          className={PAGE_MORE_MENU_ITEM_CLASSES}
        >
          <RefreshCw size={15} className={isRefreshing ? 'animate-spin' : ''} />
          <span>{isRefreshing ? '刷新中' : '刷新'}</span>
        </button>
      </div>
    </div>
  );
}
