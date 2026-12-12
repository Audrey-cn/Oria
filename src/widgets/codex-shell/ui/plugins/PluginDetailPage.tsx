/**
 * PluginDetailPage — Codex-aligned plugin detail page.
 * Extracted from SkillsAndPluginsHub.tsx (CodexPluginDetailPage).
 */

import { useCallback, useRef, useState } from 'react';
import { ExternalLink, MoreHorizontal, Plus, Power } from 'lucide-react';
import { useEscapeDismissLayer } from '../../../../shared/hooks/useEscapeDismissLayer';
import type { CodexPluginSource } from './plugin-page-types';
import { buildCodexPluginDetail } from './plugin-page-presenters';
import {
  DetailSection,
  ICON_BUTTON_CLASSES,
  InfoRows,
  PAGE_BUTTON_CLASSES,
  PRIMARY_BUTTON_CLASSES,
  PageHeader,
  PluginIncludeSections,
  PluginLogo,
  PluginMenuActionIcon,
  PluginStatusBadge,
  getPluginPanelCopy,
  pluginActionLabel,
  pluginCommonLabel,
  pluginMenuActionTone,
  pluginMenuActionSeparated,
  pluginMenuItemClasses,
  useDismissableLayer,
  useMenuListFocus,
} from './shared';
import type { CodexPluginIncludeItemView } from './plugin-page-types';

export type PluginMenuAction =
  'Try it now' | 'Share' | 'Copy link' | 'Edit' | 'Disable' | 'Enable' | 'Uninstall';

export interface PluginDetailPageProps {
  source: CodexPluginSource;
  installing: boolean;
  onBack: () => void;
  onClose: () => void;
  onInstall: () => void;
  onTryInChat: (plugin: { id: string; title: string; description?: string }) => void;
  onPluginAction: (
    action: PluginMenuAction,
    plugin: { id: string; title: string; description?: string; enabled?: boolean }
  ) => void;
  onOpenIncludeItem: (item: CodexPluginIncludeItemView) => void;
  language?: string;
}

export function PluginDetailPage({
  source,
  installing,
  onBack,
  onClose,
  onInstall,
  onTryInChat,
  onPluginAction,
  onOpenIncludeItem,
  language = 'en',
}: PluginDetailPageProps) {
  const detail = buildCodexPluginDetail(source);
  const copy = getPluginPanelCopy(language);
  const informationRows = detail.information.map((row) => ({
    label: pluginCommonLabel(row.label, copy),
    value: pluginCommonLabel(row.value, copy),
  }));
  const [isActionsOpen, setIsActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const closeActions = useCallback(() => setIsActionsOpen(false), []);
  useDismissableLayer(isActionsOpen, closeActions, actionsRef);
  useMenuListFocus(isActionsOpen, closeActions, actionsRef);
  useEscapeDismissLayer({ enabled: true, onDismiss: onBack, priority: 100 });

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PageHeader
        title={detail.title}
        onBack={onBack}
        onClose={onClose}
        labels={{ back: copy.back, backToChat: copy.backToChat }}
      />
      <main className="min-h-0 flex-1 overflow-y-auto px-6 py-5 [scrollbar-gutter:stable]">
        <div
          data-codex-plugin-detail-shell
          className="mx-auto flex w-full max-w-[920px] flex-col gap-4"
        >
          <header
            data-codex-plugin-detail-header
            className="flex flex-col gap-4 rounded-lg border border-border-subtle bg-bg-100 p-4 shadow-control sm:flex-row sm:items-start"
          >
            <PluginLogo icon={detail.icon} large />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h1
                  id="codex-plugin-detail-title"
                  className="min-w-0 break-words text-[22px] font-medium leading-7 text-text-100"
                >
                  {detail.title}
                </h1>
                <PluginStatusBadge
                  installed={detail.installed}
                  enabled={detail.enabled}
                  labels={{
                    available: copy.available,
                    enabled: copy.enabled,
                    disabled: copy.disabled,
                  }}
                />
              </div>
              <p className="mt-1 text-sm text-text-500">
                {copy.developedBy} {detail.developer}
              </p>
              <p className="mt-3 max-w-2xl text-sm leading-5 text-text-400">{detail.description}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2 sm:self-start">
              {detail.primaryAction === 'Needs adapter' ? (
                <div
                  data-codex-detail-unavailable="true"
                  role="status"
                  className="flex max-w-xs flex-col gap-1 text-sm text-text-400"
                >
                  <span className="font-medium text-text-200">
                    {pluginActionLabel(detail.primaryAction, copy)}
                  </span>
                  <p>{copy.adapterUnavailable(detail.unavailableCapabilities ?? [])}</p>
                </div>
              ) : detail.installed ? (
                <button
                  type="button"
                  data-codex-detail-primary={detail.primaryAction}
                  onClick={() => {
                    if (detail.primaryAction === 'Enable') {
                      onPluginAction('Enable', {
                        id: detail.id,
                        title: detail.title,
                        description: detail.description,
                        enabled: detail.enabled,
                      });
                      return;
                    }
                    onTryInChat({
                      id: detail.id,
                      title: detail.title,
                      description: detail.description,
                    });
                  }}
                  className={`${PAGE_BUTTON_CLASSES} ${PRIMARY_BUTTON_CLASSES}`}
                >
                  {detail.primaryAction === 'Enable' ? (
                    <Power size={16} />
                  ) : (
                    <ExternalLink size={16} />
                  )}
                  <span>{pluginActionLabel(detail.primaryAction, copy)}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-codex-detail-install
                  onClick={onInstall}
                  disabled={installing}
                  className={`${PAGE_BUTTON_CLASSES} ${PRIMARY_BUTTON_CLASSES}`}
                >
                  <Plus size={16} />
                  <span>
                    {installing ? copy.installing : pluginActionLabel(detail.primaryAction, copy)}
                  </span>
                </button>
              )}
              <div ref={actionsRef} className="relative">
                <button
                  type="button"
                  aria-label={`${detail.title} ${copy.manage}`}
                  aria-haspopup="menu"
                  aria-expanded={isActionsOpen}
                  onClick={() => setIsActionsOpen((value) => !value)}
                  className={ICON_BUTTON_CLASSES}
                >
                  <MoreHorizontal size={16} />
                </button>
                <div
                  data-codex-detail-actions-menu
                  role="menu"
                  className={`absolute right-0 top-9 z-10 min-w-[150px] rounded-md border border-border-subtle bg-bg-100 p-1 shadow-lg ${
                    isActionsOpen ? '' : 'hidden'
                  }`}
                >
                  {detail.menuActions.map((action, index) => (
                    <button
                      key={action}
                      type="button"
                      role="menuitem"
                      data-codex-detail-action={action}
                      data-codex-menu-tone={pluginMenuActionTone(action)}
                      data-codex-menu-separated={
                        pluginMenuActionSeparated(action, detail.menuActions[index - 1])
                          ? 'true'
                          : undefined
                      }
                      onClick={() => {
                        setIsActionsOpen(false);
                        onPluginAction(action as PluginMenuAction, {
                          id: detail.id,
                          title: detail.title,
                          description: detail.description,
                          enabled: detail.enabled,
                        });
                      }}
                      className={pluginMenuItemClasses(action, detail.menuActions[index - 1])}
                    >
                      <PluginMenuActionIcon action={action} />
                      <span>{pluginActionLabel(action, copy)}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </header>

          <DetailSection title={copy.description}>
            <p className="text-sm leading-6 text-text-300">{detail.description}</p>
          </DetailSection>
          <DetailSection title={copy.information}>
            <InfoRows rows={informationRows} />
          </DetailSection>
          <DetailSection title={copy.includes}>
            <PluginIncludeSections
              items={detail.includeItems}
              labels={copy}
              onOpenItem={onOpenIncludeItem}
            />
          </DetailSection>
          <DetailSection title={copy.setup}>
            <p className="text-sm leading-6 text-text-400">{copy.noAdditionalSetup}</p>
          </DetailSection>
        </div>
      </main>
    </div>
  );
}
