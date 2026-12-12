import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { AlertCircle, ExternalLink, GitBranch, Terminal, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef } from 'react';
import type { AgentRunEvent, RunState } from '../../../entities/run';
import { runStepSummary, runStepTitle } from '../../../entities/run';
import type { AppSettings } from '../../../types';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import { displayText } from '../../../shared/utils';
import {
  buildProgressItems,
  compactSummary,
  copy,
  formatTime,
  resolveCurrentStep,
  statusDot,
  statusIcon,
  statusLabel,
  statusTone,
} from '../utils';

interface ActiveToolCall {
  sessionId: string;
  toolName: string;
  input: unknown;
}

interface ProgressPopoverProps {
  isOpen: boolean;
  language: AppSettings['language'];
  activeToolCall?: ActiveToolCall | null;
  runState: RunState;
  runEvents: AgentRunEvent[];
  sideOffset?: number;
  onClose: () => void;
  onOpenChanges: () => void;
  onOpenTerminal: () => void;
  onOpenTimeline: () => void;
}

export function ProgressPopover({
  isOpen,
  language,
  activeToolCall,
  runState,
  runEvents,
  sideOffset = 16,
  onClose,
  onOpenChanges,
  onOpenTerminal,
  onOpenTimeline,
}: ProgressPopoverProps) {
  useBrowserViewOcclusion(isOpen);
  const popoverRef = useRef<HTMLDivElement>(null);

  const handleClickOutside = useCallback(
    (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    },
    [onClose]
  );

  useEscapeDismissLayer({ enabled: isOpen, onDismiss: onClose, priority: 40 });

  useEffect(() => {
    if (!isOpen) return;
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, handleClickOutside]);

  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const currentStep = resolveCurrentStep(runState);
  const progressTotal = runState.totalCount || runState.steps.length || 0;
  const currentTitle = currentStep ? runStepTitle(currentStep, language) : t.idle;
  const currentSummary = currentStep
    ? compactSummary(runStepSummary(currentStep, language) || currentStep.detail)
    : t.idleDesc;

  const items = buildProgressItems(runState, runEvents, language === 'zh' ? 'zh' : 'en');

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="progress-popover"
          ref={popoverRef}
          className="fixed top-[60px] z-sticky w-80 max-h-[420px] overflow-hidden overflow-y-auto rounded-lg surface-floating text-text-100 shadow-popover"
          style={{ right: sideOffset }}
          role="dialog"
          aria-label={t.idle}
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.15, ease: [0.23, 1, 0.32, 1] }}
        >
          <div className="flex h-10 items-center justify-between gap-2 border-b border-border-subtle px-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${statusTone(runState.status)}`}
              >
                {statusIcon(runState.status)}
              </span>
              <div className="min-w-0">
                <div className="truncate text-xs font-medium text-text-100">
                  {statusLabel(runState.status, t)}
                </div>
                <div className="truncate text-[10px] text-text-500">
                  {runState.completedCount}/{progressTotal} {t.complete}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1">
              {runState.status === 'running' && (
                <span className="rounded-full border border-warning/25 bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning">
                  {t.live}
                </span>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label={t.close}
                title={t.close}
                className="flex h-7 w-7 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="p-2">
            <section className="rounded-md border border-border bg-panel px-2.5 py-2">
              <div className="flex items-start gap-2">
                <span
                  className={`mt-1 h-1 w-1 shrink-0 rounded-full ${statusDot(currentStep?.status ?? runState.status)}`}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] font-medium uppercase tracking-normal text-text-500">
                    {t.current}
                  </div>
                  <div className="mt-0.5 truncate text-xs font-medium text-text-100">
                    {displayText(currentTitle)}
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-text-400">
                    {displayText(currentSummary)}
                  </div>
                </div>
              </div>
              {activeToolCall && (
                <div className="mt-2 flex items-center gap-1.5 rounded-md bg-control px-2 py-1 text-[11px] text-text-300">
                  <AlertCircle size={12} className="text-warning" />
                  <span className="shrink-0 text-text-500">{t.tool}</span>
                  <span className="truncate">{displayText(activeToolCall.toolName)}</span>
                </div>
              )}
            </section>

            <section className="mt-2">
              <div className="mb-1.5 px-0.5 text-[10px] font-medium uppercase tracking-normal text-text-500">
                {t.recent}
              </div>
              <div className="space-y-0.5">
                {items.length > 0 ? (
                  items.map((item) => (
                    <div
                      key={item.id}
                      className="grid grid-cols-[12px_1fr_auto] items-start gap-1.5 rounded-md px-1.5 py-1.5 hover:bg-control-hover"
                    >
                      <span
                        className={`mt-1.5 h-1.5 w-1.5 rounded-full ${statusDot(item.status)}`}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-[11px] font-medium text-text-200">
                          {displayText(item.title)}
                        </div>
                        {item.summary && (
                          <div className="mt-0.5 truncate text-[10px] text-text-500">
                            {displayText(compactSummary(item.summary))}
                          </div>
                        )}
                      </div>
                      <span className="text-[10px] text-text-500">
                        {formatTime(item.timestamp)}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="rounded-md border border-border bg-panel px-2.5 py-2 text-xs leading-5 text-text-400">
                    {t.idleDesc}
                  </div>
                )}
              </div>
            </section>

            <div className="mt-2 grid grid-cols-3 gap-1">
              <button
                type="button"
                onClick={onOpenTerminal}
                className="inline-flex h-7 items-center justify-center gap-1 rounded-md border border-border-subtle bg-control text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <Terminal size={12} />
                {t.terminal}
              </button>
              <button
                type="button"
                onClick={onOpenChanges}
                className="inline-flex h-7 items-center justify-center gap-1 rounded-md border border-border-subtle bg-control text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <GitBranch size={12} />
                {t.changes}
              </button>
              <button
                type="button"
                onClick={onOpenTimeline}
                className="inline-flex h-7 items-center justify-center gap-1 rounded-md border border-border-subtle bg-control text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
              >
                <ExternalLink size={12} />
                {t.fullActivity}
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
