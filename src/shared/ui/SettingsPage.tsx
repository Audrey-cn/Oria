import { ChevronDown } from 'lucide-react';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';

import { cn } from '../utils';
import { SettingsActionGroup, SettingsCard } from './SettingsPrimitives';

export type SettingsPageWidth = 'normal' | 'embedded' | 'wide' | 'full';

export interface SettingsPageProps {
  action?: ReactNode;
  backSlot?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  stickyControls?: ReactNode;
  subtitle?: ReactNode;
  title: ReactNode;
  width?: SettingsPageWidth;
}

const widths: Record<SettingsPageWidth, string> = {
  normal: 'max-w-[var(--settings-page-normal)]',
  embedded: 'max-w-[var(--settings-page-embedded)]',
  wide: 'max-w-[var(--settings-page-normal)]',
  full: 'max-w-none',
};

interface SettingsDisclosureCardProps {
  heading: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  cardClassName?: string;
  contentClassName?: string;
  detailsProps?: ComponentPropsWithoutRef<'details'> & {
    [attribute: `data-${string}`]: string | boolean | undefined;
  };
}

export function SettingsDisclosureCard({
  heading,
  description,
  aside,
  children,
  cardClassName,
  contentClassName,
  detailsProps,
}: SettingsDisclosureCardProps) {
  return (
    <SettingsCard className={cardClassName}>
      <details {...detailsProps} className={cn('group/disclosure', detailsProps?.className)}>
        <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-text-200 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 motion-reduce:transition-none [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            {heading}
            {description ? (
              <span className="mt-0.5 block text-xs font-normal text-text-500">{description}</span>
            ) : null}
          </span>
          <span className="flex shrink-0 items-center gap-2 text-text-500">
            {aside}
            <ChevronDown
              aria-hidden="true"
              className="size-4 transition-transform group-open/disclosure:rotate-180 motion-reduce:transition-none"
            />
          </span>
        </summary>
        <div className={cn('border-t border-border-subtle p-4', contentClassName)}>{children}</div>
      </details>
    </SettingsCard>
  );
}

export function SettingsPage({
  action,
  backSlot,
  children,
  className,
  contentClassName,
  stickyControls,
  subtitle,
  title,
  width = 'normal',
}: SettingsPageProps) {
  return (
    <div data-settings-page={width} className={cn('mx-auto w-full', widths[width], className)}>
      <header data-settings-page-header className="pb-[var(--settings-header-gap)]">
        {backSlot}
        <div className="flex min-w-0 items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1.5">
            <h1 className="min-w-0 break-words text-2xl font-medium leading-[1.2] text-text-100">
              {title}
            </h1>
            {subtitle ? (
              <p data-settings-page-subtitle className="text-base leading-5 text-text-400">
                {subtitle}
              </p>
            ) : null}
          </div>
          {action ? <SettingsActionGroup className="shrink-0">{action}</SettingsActionGroup> : null}
        </div>
        {stickyControls ? <div data-settings-sticky-controls>{stickyControls}</div> : null}
      </header>
      <div
        data-settings-page-content
        className={cn('flex flex-col gap-[var(--settings-section-gap)]', contentClassName)}
      >
        {children}
      </div>
    </div>
  );
}
