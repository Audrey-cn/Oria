import { X } from 'lucide-react';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';

const toneClasses = {
  info: '[--notice-accent:var(--oria-accent-secondary)]',
  warning: '[--notice-accent:var(--oria-status-warning)]',
  caution: '[--notice-accent:var(--oria-status-danger)]',
  success: '[--notice-accent:var(--oria-status-success)]',
};

type OriaNoticeStripProps = Omit<ComponentPropsWithoutRef<'div'>, 'title' | 'children'> & {
  tone: keyof typeof toneClasses;
  title?: ReactNode;
  children: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
  dismissButtonProps?: {
    [key: `data-${string}`]: string | boolean | undefined;
  };
};

export function OriaNoticeStrip({
  tone,
  title,
  children,
  icon,
  actions,
  onDismiss,
  dismissLabel = 'Dismiss',
  dismissButtonProps,
  className,
  ...props
}: OriaNoticeStripProps) {
  return (
    <div
      {...props}
      className={[
        'relative flex min-w-0 items-start gap-2 rounded-lg border border-[var(--oria-border-subtle)] border-s-2 border-s-[color:var(--notice-accent)] bg-[var(--oria-surface-elevated)] px-3 py-2.5 text-[length:var(--oria-text-ui)] leading-[var(--oria-text-ui-lh)]',
        toneClasses[tone],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {icon && (
        <span className="mt-0.5 shrink-0 text-[var(--notice-accent)]" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        {title && <div className="mb-1 font-medium text-[var(--oria-text-primary)]">{title}</div>}
        <div className="break-words text-[var(--oria-text-secondary)]">{children}</div>
        {actions && (
          <div className="mt-2 flex flex-wrap items-center justify-end gap-1">{actions}</div>
        )}
      </div>
      {onDismiss && (
        <button
          {...dismissButtonProps}
          type="button"
          aria-label={dismissLabel}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2"
          onClick={onDismiss}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
