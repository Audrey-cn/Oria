import {
  createContext,
  useContext,
  useId,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';
import { CircleAlert, Inbox, Loader2 } from 'lucide-react';

import { cn } from '../utils';

export interface SettingsRowA11yContextValue {
  controlId: string;
  descriptionId?: string;
  labelId: string;
}

export interface SettingsRowControlA11yProps {
  id: string;
  'aria-labelledby': string;
  'aria-describedby'?: string;
}

const SettingsRowA11yContext = createContext<SettingsRowA11yContextValue | null>(null);

export function useSettingsRowA11y() {
  return useContext(SettingsRowA11yContext);
}

export interface SettingsRowProps {
  children: ReactNode | ((props: SettingsRowControlA11yProps) => ReactNode);
  className?: string;
  description?: ReactNode;
  icon?: ReactNode;
  layout?: 'split' | 'stack' | 'responsive' | 'horizontal';
  /** 行级搜索锚点（settings-search 文档索引的跳转目标，契约 §6 B2b）。 */
  rowId?: string;
  size?: 'default' | 'compact' | 'nested';
  title: ReactNode;
}

export function SettingsRow({
  children,
  className,
  description,
  icon,
  layout = 'split',
  rowId,
  size = 'default',
  title,
}: SettingsRowProps) {
  const fieldId = useId();
  const a11y = {
    controlId: `${fieldId}-control`,
    labelId: `${fieldId}-label`,
    descriptionId: description != null ? `${fieldId}-desc` : undefined,
  } satisfies SettingsRowA11yContextValue;
  const control =
    typeof children === 'function'
      ? children({
          id: a11y.controlId,
          'aria-labelledby': a11y.labelId,
          'aria-describedby': a11y.descriptionId,
        })
      : children;
  const sizeClass =
    size === 'compact'
      ? 'min-h-10 gap-4 px-4 py-2'
      : size === 'nested'
        ? 'min-h-10 gap-3 px-4 py-2'
        : 'min-h-[var(--settings-row-min-height)] gap-6 px-4 py-3';
  const layoutClass =
    layout === 'stack'
      ? 'flex flex-col items-stretch'
      : cn(
          'flex items-center justify-between',
          layout !== 'horizontal' && 'max-sm:flex-col max-sm:items-stretch',
          layout === 'responsive' && '@max-[460px]:flex-col @max-[460px]:items-stretch'
        );

  return (
    <SettingsRowA11yContext.Provider value={a11y}>
      <div
        data-settings-row={size}
        data-settings-row-id={rowId}
        className={cn(layoutClass, sizeClass, 'relative', className)}
      >
        <div className="flex min-w-0 items-start gap-3">
          {icon != null ? <span className="mt-0.5 shrink-0 text-text-400">{icon}</span> : null}
          <div className="flex min-w-0 flex-col gap-0.5">
            <div id={a11y.labelId} className="text-base font-medium text-text-100">
              {title}
            </div>
            {description != null ? (
              <p id={a11y.descriptionId} className="text-sm leading-[18px] text-text-400">
                {description}
              </p>
            ) : null}
          </div>
        </div>
        {control != null ? (
          <div className={cn('max-w-full shrink-0', layout === 'stack' && 'w-full')}>{control}</div>
        ) : null}
      </div>
    </SettingsRowA11yContext.Provider>
  );
}

export interface SettingsStateRowProps {
  action?: ReactNode;
  description?: ReactNode;
  state: 'loading' | 'empty' | 'error';
  title: ReactNode;
}

export function SettingsStateRow({ action, description, state, title }: SettingsStateRowProps) {
  const Icon = state === 'loading' ? Loader2 : state === 'error' ? CircleAlert : Inbox;
  const role = state === 'error' ? 'alert' : 'status';

  return (
    <div role={role}>
      <SettingsRow
        size="compact"
        title={
          <span className={state === 'error' ? 'text-danger' : 'font-normal text-text-400'}>
            {title}
          </span>
        }
        description={description}
        icon={
          <Icon
            aria-hidden="true"
            className={cn(
              'icon-xs',
              state === 'loading' && 'animate-spin',
              state === 'error' && 'text-danger'
            )}
          />
        }
      >
        {action ?? null}
      </SettingsRow>
    </div>
  );
}

export interface SettingsSectionProps extends Omit<ComponentPropsWithoutRef<'section'>, 'title'> {
  actions?: ReactNode;
  className?: string;
  subtitle?: ReactNode;
  title?: ReactNode;
}

export function SettingsSection({
  actions,
  children,
  className,
  subtitle,
  title,
  ...props
}: SettingsSectionProps) {
  const hasHeader = title != null || subtitle != null || actions != null;

  return (
    <section
      {...props}
      data-settings-section="true"
      // Codex 分组内容节奏 = b.Content gap-4（16px，契约 §8.1 B3 证据）：
      // 分组标题与卡片/行列表之间的间距逐值对齐。
      className={cn('flex flex-col', hasHeader ? 'gap-4' : 'gap-0', className)}
    >
      {hasHeader ? (
        <div className="flex min-w-0 items-start justify-between gap-4">
          {title != null || subtitle != null ? (
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              {title != null ? (
                <h2 className="text-[16px] font-medium leading-5 text-text-100">{title}</h2>
              ) : null}
              {subtitle != null ? (
                <div
                  data-settings-section-subtitle
                  className="text-[13.5px] leading-[18px] text-text-400"
                >
                  {subtitle}
                </div>
              ) : null}
            </div>
          ) : null}
          {actions != null ? <div className="ml-auto max-w-full shrink-0">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export interface SettingsContainerProps {
  children: ReactNode;
  className?: string;
}

export function SettingsActionGroup({ children, className }: SettingsContainerProps) {
  return (
    <div
      data-settings-action-group="true"
      className={cn('flex max-w-full items-center gap-2', className)}
    >
      {children}
    </div>
  );
}

export function SettingsRowStack({ children, className }: SettingsContainerProps) {
  return (
    <div
      data-settings-row-stack="true"
      className={cn(
        'flex flex-col [&>[data-settings-row]]:relative [&>[data-settings-row]:not(:last-child)]:after:absolute [&>[data-settings-row]:not(:last-child)]:after:bottom-0 [&>[data-settings-row]:not(:last-child)]:after:left-[var(--settings-divider-inset)] [&>[data-settings-row]:not(:last-child)]:after:right-[var(--settings-divider-inset)] [&>[data-settings-row]:not(:last-child)]:after:h-[var(--settings-divider-width)] [&>[data-settings-row]:not(:last-child)]:after:bg-border-subtle [&>[data-settings-row]:not(:last-child)]:after:content-["_"]',
        className
      )}
    >
      {children}
    </div>
  );
}

export interface SettingsCardProps extends ComponentPropsWithoutRef<'div'> {
  children: ReactNode;
  className?: string;
  variant?: 'default' | 'secondary';
}

export function SettingsCard({
  children,
  className,
  variant = 'default',
  ...props
}: SettingsCardProps) {
  return (
    <div
      {...props}
      data-settings-card={variant}
      className={cn(
        'overflow-hidden rounded-[var(--settings-card-radius)] border',
        variant === 'default' ? 'border-border bg-panel' : 'border-border-subtle bg-control/40',
        className
      )}
    >
      {children}
    </div>
  );
}
