import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { forwardRef } from 'react';

const itemClassName =
  'group/summary-panel-item relative isolate flex min-h-7 w-full min-w-0 items-center gap-1 rounded-sm border-0 bg-transparent px-0 py-1 text-left';
const interactiveClassName =
  "cursor-pointer before:absolute before:inset-y-0 before:-inset-x-2 before:-z-10 before:rounded-sm before:content-[''] hover:before:bg-control-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent";

export function SummaryPanelItem({
  children,
  className = '',
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      data-slot="thread-summary-panel-item"
      className={`${itemClassName} ${className}`}
    >
      {children}
    </div>
  );
}

export const SummaryPanelItemButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement>
>(function SummaryPanelItemButton({ children, className = '', disabled, ...props }, ref) {
  return (
    <button
      {...props}
      ref={ref}
      type={props.type ?? 'button'}
      disabled={disabled}
      data-slot="thread-summary-panel-item-button"
      className={`${itemClassName} ${interactiveClassName} disabled:cursor-not-allowed disabled:text-text-500 disabled:opacity-55 ${className}`}
    >
      {children}
    </button>
  );
});

export const SummaryPanelItemTrigger = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement>
>(function SummaryPanelItemTrigger({ children, className = '', ...props }, ref) {
  return (
    <button
      {...props}
      ref={ref}
      type={props.type ?? 'button'}
      data-slot="thread-summary-panel-item-trigger"
      className={`flex min-w-0 flex-1 self-stretch cursor-pointer items-center border-0 bg-transparent p-0 text-left text-inherit focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent ${className}`}
    >
      {children}
    </button>
  );
});

export function SummaryPanelItemLeading({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      data-slot="thread-summary-panel-item-leading"
      className={`mr-2 flex h-[18px] w-[18px] shrink-0 items-center justify-center text-text-300 [&_svg]:size-full ${className}`}
    >
      {children}
    </span>
  );
}

export function SummaryPanelItemLabel({
  children,
  className = '',
  truncate = true,
}: {
  children: ReactNode;
  className?: string;
  truncate?: boolean;
}) {
  return (
    <span
      data-slot="thread-summary-panel-item-label"
      className={`min-w-0 flex-1 text-base ${truncate ? 'truncate' : ''} ${className}`}
    >
      {children}
    </span>
  );
}

export function SummaryPanelItemMeta({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      data-slot="thread-summary-panel-item-meta"
      className={`flex shrink-0 items-center text-base text-text-500 ${className}`}
    >
      {children}
    </span>
  );
}

export function SummaryPanelSection({
  children,
  className = '',
  divider = true,
  ...props
}: HTMLAttributes<HTMLElement> & { divider?: boolean }) {
  return (
    <section
      {...props}
      data-slot="thread-summary-panel-section"
      className={`relative flex flex-col px-3.5 pb-3 ${
        divider
          ? "after:absolute after:inset-x-3.5 after:bottom-0 after:h-[0.5px] after:bg-border-default after:content-['']"
          : ''
      } last:after:hidden ${className}`}
    >
      {children}
    </section>
  );
}

export function SummaryPanelSectionHeader({
  title,
  actions,
}: {
  title: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      data-slot="thread-summary-panel-section-header"
      className="flex h-7 min-h-7 items-center gap-2 pb-0.5 text-base text-text-500"
    >
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {actions ? (
        <span
          data-slot="thread-summary-panel-section-actions"
          className="ml-auto flex items-center"
        >
          {actions}
        </span>
      ) : null}
    </div>
  );
}
