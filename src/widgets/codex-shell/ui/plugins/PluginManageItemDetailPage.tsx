/**
 * PluginManageItemDetailPage — Codex-aligned manage item detail page.
 * Extracted from SkillsAndPluginsHub.tsx (CodexManageItemDetailPageImpl).
 */

import { useCallback, useRef, useState } from 'react';
import { Check, ExternalLink, MoreHorizontal, Package, Plus, Puzzle, Zap } from 'lucide-react';
import type { MarketplacePlugin, PluginItem } from '../../../../features/plugin-management';
import { useEscapeDismissLayer } from '../../../../shared/hooks/useEscapeDismissLayer';
import type { CodexSkillManageRow } from './plugin-page-types';
import { buildCodexManageItemDetail } from './plugin-page-presenters';
import {
  DetailSection,
  ICON_BUTTON_CLASSES,
  InfoRows,
  IconTile,
  PAGE_BUTTON_CLASSES,
  PRIMARY_BUTTON_CLASSES,
  PageHeader,
  PluginMenuActionIcon,
  getPluginPanelCopy,
  pluginActionLabel,
  pluginCommonLabel,
  pluginMenuActionTone,
  pluginMenuActionSeparated,
  pluginMenuItemClasses,
  useDismissableLayer,
  useMenuListFocus,
} from './shared';

export interface PluginManageItemDetailPageProps {
  row: CodexSkillManageRow;
  installed: PluginItem[];
  marketplace: MarketplacePlugin[];
  onBack: () => void;
  onClose: () => void;
  onOpenParent: (pluginId: string) => void;
  onInstall: (pluginId: string) => void;
  onAction: (
    action: 'Open parent plugin' | 'Install' | 'Copy link' | 'Enable' | 'Disable' | 'Uninstall',
    row: CodexSkillManageRow
  ) => void | Promise<void>;
  language?: string;
}

export function PluginManageItemDetailPage({
  row,
  installed,
  marketplace,
  onBack,
  onClose,
  onOpenParent,
  onInstall,
  onAction,
  language = 'en',
}: PluginManageItemDetailPageProps) {
  const detail = buildCodexManageItemDetail({ row, installed, marketplace });
  const copy = getPluginPanelCopy(language);
  const [isActionsOpen, setIsActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const closeActions = useCallback(() => setIsActionsOpen(false), []);
  useDismissableLayer(isActionsOpen, closeActions, actionsRef);
  useMenuListFocus(isActionsOpen, closeActions, actionsRef);
  useEscapeDismissLayer({ enabled: true, onDismiss: onBack, priority: 100 });

  if (!detail) return null;
  const DetailKindIcon = detail.kind === 'app' ? Package : detail.kind === 'mcp' ? Puzzle : Zap;
  const localizedCategory = pluginCommonLabel(detail.category, copy);
  const localizedStatus = pluginCommonLabel(detail.statusLabel, copy);
  const informationRows = detail.information.map((item) => ({
    label: pluginCommonLabel(item.label, copy),
    value: pluginCommonLabel(item.value, copy),
  }));
  const includeRows = detail.includes.map((item) => ({
    label: pluginCommonLabel(item.label, copy),
    value: pluginCommonLabel(item.value, copy),
  }));
  const setupItems = localizedManageItemSetupItems({
    enabled: detail.enabled,
    installed: detail.installed,
    kindLabel: localizedCategory,
    language,
    parentPluginName: detail.parentPluginName,
  });
  const statusClasses =
    detail.statusTone === 'ready'
      ? 'border-success/25 bg-success/10 text-success'
      : detail.statusTone === 'disabled'
        ? 'border-border-subtle bg-control text-text-500'
        : detail.statusTone === 'available'
          ? 'border-accent/25 bg-accent/10 text-accent'
          : 'border-warning/25 bg-warning/10 text-warning';

  return (
    <div
      data-codex-manage-item-detail
      data-codex-manage-item-kind={detail.kind}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <PageHeader
        title={detail.title}
        onBack={onBack}
        onClose={onClose}
        labels={{ back: copy.back, backToChat: copy.backToChat }}
      />
      <main className="min-h-0 flex-1 overflow-y-auto px-6 py-5 [scrollbar-gutter:stable]">
        <div
          data-codex-manage-item-detail-shell
          className="mx-auto flex w-full max-w-[920px] flex-col gap-4"
        >
          <header className="flex flex-col gap-4 rounded-lg border border-border-subtle bg-bg-100 p-4 shadow-control sm:flex-row sm:items-start">
            <IconTile tone={detail.installed ? 'neutral' : 'accent'} large>
              <DetailKindIcon size={20} />
            </IconTile>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h1 className="min-w-0 break-words text-[22px] font-medium leading-7 text-text-100">
                  {detail.title}
                </h1>
                <span
                  data-codex-manage-item-status={detail.statusTone}
                  className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${statusClasses}`}
                >
                  {localizedStatus}
                </span>
              </div>
              <p className="mt-1 text-sm text-text-500">
                {localizedCategory} {copy.from} {detail.parentPluginName}
              </p>
              <p className="mt-3 max-w-2xl text-sm leading-5 text-text-400">{detail.description}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2 sm:self-start">
              <button
                type="button"
                data-codex-manage-item-primary={detail.primaryAction}
                onClick={() => {
                  if (detail.primaryAction === 'Install') {
                    onInstall(detail.pluginId);
                    return;
                  }
                  if (detail.primaryAction === 'Enable') {
                    void onAction('Enable', row);
                    return;
                  }
                  onOpenParent(detail.pluginId);
                }}
                className={`${PAGE_BUTTON_CLASSES} ${PRIMARY_BUTTON_CLASSES}`}
              >
                {detail.primaryAction === 'Install' ? (
                  <Plus size={16} />
                ) : detail.primaryAction === 'Enable' ? (
                  <Check size={16} />
                ) : (
                  <ExternalLink size={16} />
                )}
                <span>{pluginActionLabel(detail.primaryAction, copy)}</span>
              </button>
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
                  data-codex-manage-item-actions-menu
                  role="menu"
                  className={`absolute right-0 top-9 z-10 min-w-[180px] rounded-md border border-border-subtle bg-bg-100 p-1 shadow-lg ${
                    isActionsOpen ? '' : 'hidden'
                  }`}
                >
                  {detail.menuActions.map((action, index) => (
                    <button
                      key={action}
                      type="button"
                      role="menuitem"
                      data-codex-manage-item-action={action}
                      data-codex-menu-tone={pluginMenuActionTone(action)}
                      data-codex-menu-separated={
                        pluginMenuActionSeparated(action, detail.menuActions[index - 1])
                          ? 'true'
                          : undefined
                      }
                      onClick={() => {
                        setIsActionsOpen(false);
                        if (action === 'Install') {
                          onInstall(row.pluginId);
                          return;
                        }
                        void onAction(action, row);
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
            <InfoRows rows={includeRows} />
          </DetailSection>
          <DetailSection title={copy.setup}>
            <div className="flex flex-col gap-2 text-sm leading-6 text-text-400">
              {setupItems.map((item) => (
                <p key={item}>{item}</p>
              ))}
            </div>
          </DetailSection>
        </div>
      </main>
    </div>
  );
}

function localizedManageItemSetupItems({
  enabled,
  installed,
  kindLabel,
  language,
  parentPluginName,
}: {
  enabled: boolean;
  installed: boolean;
  kindLabel: string;
  language: string;
  parentPluginName: string;
}) {
  const copy = getPluginPanelCopy(language);
  const isZh = language.toLowerCase().startsWith('zh');
  const normalizedKind = isZh ? kindLabel : kindLabel.toLowerCase();
  if (!installed) {
    return [copy.setupNotInstalled(normalizedKind, parentPluginName)];
  }
  if (!enabled) {
    return [copy.setupNotEnabled(normalizedKind, parentPluginName)];
  }
  return [copy.setupAvailable(normalizedKind, parentPluginName)];
}
