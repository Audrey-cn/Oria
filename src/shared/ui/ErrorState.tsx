import { AlertTriangle, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

interface ErrorStateProps {
  title: string;
  description?: string;
  icon?: LucideIcon;
  action?: ReactNode;
  /** Compact inline variant for in-panel errors; default is a centered full block. */
  compact?: boolean;
}

/**
 * Shared error-state primitive, the danger-tone counterpart to EmptyState.
 * Use `compact` for inline/in-panel errors and the default block for
 * full-area failures. Centralizes the error visual so individual surfaces
 * don't hand-roll their own.
 */
export function ErrorState({
  title,
  description,
  icon: Icon = AlertTriangle,
  action,
  compact = false,
}: ErrorStateProps) {
  if (compact) {
    return (
      <div
        data-error-state="compact"
        role="alert"
        className="flex min-w-0 max-w-full items-start gap-2 [overflow-wrap:anywhere] rounded-lg border border-danger/25 bg-danger/5 px-3 py-2"
      >
        <Icon size={14} className="mt-0.5 shrink-0 text-danger" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-danger">{title}</div>
          {description && (
            <div className="mt-0.5 text-[11px] leading-4 text-text-400">{description}</div>
          )}
          {action && <div className="mt-2 flex flex-wrap gap-2">{action}</div>}
        </div>
      </div>
    );
  }

  return (
    <div
      data-error-state="block"
      role="alert"
      className="flex min-w-0 max-w-full flex-col items-center justify-center py-16 text-center [overflow-wrap:anywhere]"
    >
      <div className="mb-4 rounded-full border border-danger/20 bg-danger/10 p-4">
        <Icon size={28} className="text-danger" />
      </div>
      <h2 className="mb-2 text-base font-medium text-text-200">{title}</h2>
      {description && (
        <p className="mb-5 max-w-sm text-sm leading-6 text-text-400">{description}</p>
      )}
      {action && <div className="flex flex-wrap gap-2">{action}</div>}
    </div>
  );
}
