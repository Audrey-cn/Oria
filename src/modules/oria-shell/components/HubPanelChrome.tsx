import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { RefreshCw, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import {
  SegmentedControl,
  SettingsActionGroup,
  SettingsCard,
  SettingsSection,
  SettingsStateRow,
} from '../../../shared/ui';

export interface HubPanelChromeCopy {
  close: string;
  refresh: string;
  loading: string;
  empty: string;
  failed: string;
  retry: string;
}

export interface OriaCoreHubPanelTab {
  label: string;
  value: string;
}

export function HubPanelChrome({
  mode = 'dialog',
  title,
  hideSectionTitle = false,
  subtitle,
  copy,
  refreshing,
  onClose,
  onRefresh,
  tabs,
  activeTab,
  onTabChange,
  marketplaceTab,
  marketplaceDescription,
  controls,
  headerActions,
  flushContent = false,
  children,
}: {
  mode?: 'dialog' | 'embedded';
  title: string;
  hideSectionTitle?: boolean;
  subtitle?: string;
  language: 'zh' | 'en';
  copy: HubPanelChromeCopy;
  refreshing?: boolean;
  onClose(): void;
  onRefresh?(): void;
  tabs?: OriaCoreHubPanelTab[];
  activeTab?: string;
  onTabChange?(value: string): void;
  marketplaceTab?: string;
  marketplaceDescription?: string;
  controls?: ReactNode;
  headerActions?: ReactNode;
  flushContent?: boolean;
  children: ReactNode;
}) {
  const embedded = mode === 'embedded';
  useBrowserViewOcclusion(!embedded);
  const marketplaceActive = Boolean(
    marketplaceTab && marketplaceDescription && activeTab === marketplaceTab
  );
  const activeSubtitle = marketplaceActive ? marketplaceDescription : subtitle;
  useEscapeDismissLayer({
    enabled: !embedded,
    onDismiss: onClose,
    priority: 90,
  });
  return (
    <section
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : 'true'}
      aria-label={title}
      data-oria-core-hub-panel
      data-oria-core-hub-panel-mode={mode}
      className={`flex w-full flex-col overflow-hidden ${embedded ? '' : 'h-full'}`}
    >
      <div className="min-h-0 flex-1 overflow-y-auto">
        <SettingsSection
          title={hideSectionTitle ? undefined : title}
          subtitle={activeSubtitle}
          actions={
            <SettingsActionGroup>
              {headerActions}
              {onRefresh ? (
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={refreshing}
                  aria-label={copy.refresh}
                  title={copy.refresh}
                  className="rounded-md p-1.5 text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 disabled:opacity-50"
                >
                  <RefreshCw size={15} className={refreshing ? 'animate-spin' : undefined} />
                </button>
              ) : null}
              {!embedded ? (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={copy.close}
                  title={copy.close}
                  className="rounded-md p-1.5 text-text-400 transition-colors hover:bg-control-hover hover:text-text-100"
                >
                  <X size={16} />
                </button>
              ) : null}
            </SettingsActionGroup>
          }
        >
          {tabs?.length && activeTab && onTabChange ? (
            <SegmentedControl
              options={tabs}
              value={activeTab}
              onChange={onTabChange}
              size="sm"
              className="self-start"
            />
          ) : null}
          {controls}
          <SettingsCard>
            {flushContent ? children : <div className="p-3">{children}</div>}
          </SettingsCard>
        </SettingsSection>
      </div>
    </section>
  );
}

export function OriaCoreHubLoadingState({ copy }: { copy: HubPanelChromeCopy }) {
  // Content-shaped skeleton rows make a slow first load (e.g. a cold REST
  // sidecar boot) read as "filling in" rather than a frozen single spinner.
  const skeletonWidths = [58, 86, 72, 92, 64, 80, 46];
  return (
    <div data-oria-core-hub-skeleton className="space-y-2.5" role="status">
      <SettingsStateRow state="loading" title={copy.loading} />
      {skeletonWidths.map((width, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="h-4 animate-pulse rounded bg-control"
          style={{ width: `${width}%`, animationDelay: `${index * 120}ms` }}
        />
      ))}
    </div>
  );
}

export function OriaCoreHubEmptyState({ copy }: { copy: HubPanelChromeCopy }) {
  return <SettingsStateRow state="empty" title={copy.empty} />;
}

export function OriaCoreHubErrorState({
  copy,
  error,
  onRetry,
}: {
  copy: HubPanelChromeCopy;
  error: string;
  onRetry(): void;
}) {
  return (
    <SettingsStateRow
      state="error"
      title={copy.failed}
      description={error}
      action={
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md bg-control px-3 py-1.5 text-xs text-text-200 hover:bg-control-hover"
        >
          {copy.retry}
        </button>
      }
    />
  );
}

export function OriaCoreHubDetailState({
  loading,
  error,
  copy,
  children,
}: {
  loading: boolean;
  error: string | null;
  copy: HubPanelChromeCopy;
  children?: ReactNode;
}) {
  if (loading) return <OriaCoreHubLoadingState copy={copy} />;
  if (error) {
    return <SettingsStateRow state="error" title={copy.failed} description={error} />;
  }
  return <>{children}</>;
}
