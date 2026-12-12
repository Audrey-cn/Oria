/**
 * PluginInstallDialog — Codex-aligned plugin install dialog with required connections.
 * Extracted from SkillsAndPluginsHub.tsx (CodexPluginInstallDialog).
 */

import { useCallback, useState } from 'react';
import { motion } from 'motion/react';
import { Check, ExternalLink, Plus, Puzzle, X } from 'lucide-react';
import type { MarketplacePlugin } from '../../../../features/plugin-management';
import { useEscapeDismissLayer } from '../../../../shared/hooks/useEscapeDismissLayer';
import { buildCodexPluginInstallDialog } from './plugin-page-presenters';
import {
  ICON_BUTTON_CLASSES,
  IconTile,
  PAGE_BUTTON_CLASSES,
  PRIMARY_BUTTON_CLASSES,
  getPluginPanelCopy,
  pluginActionLabel,
  pluginCommonLabel,
} from './shared';

export interface PluginInstallDialogProps {
  plugin: MarketplacePlugin;
  installing: boolean;
  onCancel: () => void;
  onInstall: () => void;
  language?: string;
}

export function PluginInstallDialog({
  plugin,
  installing,
  onCancel,
  onInstall,
  language = 'en',
}: PluginInstallDialogProps) {
  const dialog = buildCodexPluginInstallDialog(plugin);
  const copy = getPluginPanelCopy(language);
  const [personalizationEnabled, setPersonalizationEnabled] = useState(
    dialog.personalizationToggle?.defaultEnabled ?? false
  );
  const [readyConnectionIds, setReadyConnectionIds] = useState<Set<string>>(new Set());
  const EASE_OUT = [0.23, 1, 0.32, 1] as const;
  const closeDialog = useCallback(() => onCancel(), [onCancel]);
  const allRequiredConnectionsReady =
    dialog.requiredConnections.length === 0 ||
    dialog.requiredConnections.every((connection) => readyConnectionIds.has(connection.id));
  const readyConnectionsCount = dialog.requiredConnections.filter((connection) =>
    readyConnectionIds.has(connection.id)
  ).length;
  const requiredConnectionsCount = dialog.requiredConnections.length;
  const setupState = allRequiredConnectionsReady ? 'ready' : 'required';
  const primaryActionLabel =
    dialog.primaryAction === 'Finish setup' && allRequiredConnectionsReady
      ? 'Install'
      : dialog.primaryAction;
  const dialogTitle = `${copy.install} ${dialog.pluginName}`;
  const developerLine = `${copy.developedBy} ${plugin.author}`;
  const personalizationLabel =
    dialog.personalizationToggle?.label ?? copy.personalizationLabel(plugin.name);
  useEscapeDismissLayer({ enabled: true, onDismiss: closeDialog, priority: 300 });

  return (
    <motion.div
      key="plugin-install-dialog"
      data-codex-install-dialog
      className="fixed inset-0 z-50 flex items-center justify-center bg-[hsl(var(--scrim-modal))] px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="codex-plugin-install-title"
      aria-describedby="codex-plugin-install-description codex-plugin-install-progress"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.25, ease: EASE_OUT }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) closeDialog();
      }}
    >
      <motion.div
        data-codex-dialog-surface
        className="flex max-h-[82vh] w-full max-w-[520px] flex-col overflow-hidden rounded-xl border border-border-subtle bg-bg-100 shadow-xl"
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.18, ease: EASE_OUT }}
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border-subtle px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            <IconTile tone="accent">
              <Puzzle size={18} />
            </IconTile>
            <div className="min-w-0">
              <h2
                id="codex-plugin-install-title"
                className="truncate text-lg font-semibold text-text-100"
              >
                {dialogTitle}
              </h2>
              <p id="codex-plugin-install-description" className="mt-1 text-sm text-text-500">
                {developerLine}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={copy.close}
            onClick={onCancel}
            className={ICON_BUTTON_CLASSES}
          >
            <X size={16} />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="flex flex-col gap-5">
            <div
              id="codex-plugin-install-progress"
              data-codex-install-progress={setupState}
              data-codex-install-progress-ready={readyConnectionsCount}
              data-codex-install-progress-total={requiredConnectionsCount}
              className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-bg-200 px-3 py-2.5"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium text-text-100">
                  {setupState === 'ready' ? copy.readyToInstall : copy.setupRequired}
                </div>
                <div className="mt-0.5 truncate text-xs text-text-500">
                  {requiredConnectionsCount === 0
                    ? copy.noRequiredConnections
                    : copy.requiredConnectionsReady(
                        readyConnectionsCount,
                        requiredConnectionsCount
                      )}
                </div>
              </div>
              <span
                data-codex-install-progress-chip
                className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${
                  setupState === 'ready'
                    ? 'border-success/25 bg-success/10 text-success'
                    : 'border-warning/25 bg-warning/10 text-warning'
                }`}
              >
                {setupState === 'ready' ? copy.ready : copy.required}
              </span>
            </div>
            {dialog.sections.map((section) => {
              const sectionTitle = pluginCommonLabel(section.title, copy);
              return (
                <section key={section.title}>
                  <h3 className="mb-2 text-xs font-semibold uppercase text-text-500">
                    {sectionTitle}
                  </h3>
                  {section.title === 'Required apps and extensions' &&
                  dialog.requiredConnections.length > 0 ? (
                    <div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle">
                      {dialog.requiredConnections.map((connection) => (
                        <div
                          key={connection.id}
                          data-codex-required-connection={connection.kind}
                          data-codex-required-connection-status={
                            readyConnectionIds.has(connection.id) ? 'ready' : connection.status
                          }
                          className="flex items-center gap-3 px-3 py-2.5"
                        >
                          <IconTile tone="neutral">
                            <Puzzle size={16} />
                          </IconTile>
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 items-center gap-2">
                              <div className="truncate text-sm font-medium text-text-100">
                                {connection.label}
                              </div>
                              <span
                                data-codex-required-connection-chip
                                className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${
                                  readyConnectionIds.has(connection.id)
                                    ? 'border-success/25 bg-success/10 text-success'
                                    : 'border-warning/25 bg-warning/10 text-warning'
                                }`}
                              >
                                {readyConnectionIds.has(connection.id) ? copy.ready : copy.required}
                              </span>
                            </div>
                            <div className="truncate text-xs text-text-500">
                              {readyConnectionIds.has(connection.id)
                                ? copy.readyForPlugin
                                : copy.requiredBeforeUse}
                            </div>
                          </div>
                          <button
                            type="button"
                            data-codex-connect-required
                            onClick={() =>
                              setReadyConnectionIds((current) =>
                                new Set(current).add(connection.id)
                              )
                            }
                            disabled={readyConnectionIds.has(connection.id)}
                            className={PAGE_BUTTON_CLASSES}
                          >
                            {readyConnectionIds.has(connection.id) ? (
                              <Check size={16} />
                            ) : (
                              <ExternalLink size={16} />
                            )}
                            <span>
                              {readyConnectionIds.has(connection.id)
                                ? copy.ready
                                : pluginActionLabel(connection.actionLabel, copy)}
                            </span>
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {section.items.map((item) => (
                        <span
                          key={`${section.title}-${item}`}
                          className="rounded-md border border-border-subtle bg-bg-200 px-2 py-1 text-sm text-text-300"
                        >
                          {pluginCommonLabel(item, copy)}
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
            {dialog.personalizationToggle && (
              <section>
                <h3 className="mb-2 text-sm font-semibold text-text-100">{copy.personalization}</h3>
                <button
                  type="button"
                  aria-pressed={personalizationEnabled}
                  onClick={() => setPersonalizationEnabled((value) => !value)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-border-subtle px-3 py-2.5 text-left"
                >
                  <span className="text-sm text-text-300">{personalizationLabel}</span>
                  <span
                    className={`flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${
                      personalizationEnabled ? 'bg-accent' : 'bg-control'
                    }`}
                  >
                    <span
                      className={`h-4 w-4 rounded-full bg-white transition-transform ${
                        personalizationEnabled ? 'translate-x-4' : ''
                      }`}
                    />
                  </span>
                </button>
              </section>
            )}
          </div>
        </div>

        <footer className="flex shrink-0 justify-end gap-2 border-t border-border-subtle px-5 py-4">
          <button type="button" onClick={onCancel} className={PAGE_BUTTON_CLASSES}>
            {copy.cancel}
          </button>
          <button
            type="button"
            data-codex-install-primary-state={setupState}
            onClick={onInstall}
            disabled={
              installing ||
              (dialog.primaryAction === 'Finish setup' && !allRequiredConnectionsReady)
            }
            className={`${PAGE_BUTTON_CLASSES} ${PRIMARY_BUTTON_CLASSES}`}
          >
            <Plus size={16} />
            <span>
              {installing ? copy.installing : pluginActionLabel(primaryActionLabel, copy)}
            </span>
          </button>
        </footer>
      </motion.div>
    </motion.div>
  );
}
