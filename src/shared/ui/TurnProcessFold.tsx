import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

export const TURN_QUIET_S = 2;
/** Wait until the current period of inactivity has lasted two seconds. */
export function useTurnQuietWait(waiting: boolean, activity: unknown): boolean {
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    setQuiet(false);
    if (!waiting) return;
    const timer = window.setTimeout(() => setQuiet(true), TURN_QUIET_S * 1000);
    return () => window.clearTimeout(timer);
  }, [waiting, activity]);
  return waiting && quiet;
}

export function TurnProcessFold({
  open,
  onToggle,
  summary,
  children,
  variant = 'details',
  detailsId,
  toolCount,
}: {
  open: boolean;
  onToggle: () => void;
  summary: ReactNode;
  children: ReactNode;
  variant?: 'details' | 'bot';
  detailsId?: string;
  toolCount?: number;
}) {
  if (variant === 'bot')
    return (
      <>
        <button
          type="button"
          className="bot-turn-process-toggle"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={onToggle}
        >
          <ChevronRight size={12} aria-hidden="true" className="bot-turn-process-chevron" />
          {summary}
        </button>
        {open && (
          <div className="bot-turn-process-details" id={detailsId}>
            {children}
          </div>
        )}
      </>
    );
  return (
    <details
      className="group/process mb-2 min-w-0 max-w-full text-[12px] text-text-400"
      data-oria-core-process-block
      data-tool-count={toolCount}
      open={open}
    >
      <summary
        onClick={(event) => {
          event.preventDefault();
          onToggle();
        }}
        className="flex cursor-pointer list-none items-center gap-1.5 truncate rounded-md px-1.5 py-1.5 transition-colors hover:bg-control/30"
      >
        <ChevronRight
          size={12}
          aria-hidden="true"
          className="shrink-0 transition-transform group-open/process:rotate-90"
        />
        {summary}
      </summary>
      <div className="my-1 ml-1.5 min-w-0 space-y-1 overflow-x-auto border-l border-border-subtle pl-3 py-1">
        {children}
      </div>
    </details>
  );
}
