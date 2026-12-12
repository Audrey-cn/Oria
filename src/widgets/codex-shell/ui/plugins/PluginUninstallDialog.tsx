/**
 * PluginUninstallDialog — Codex-aligned uninstall confirmation dialog.
 * Extracted from SkillsAndPluginsHub.tsx (CodexPluginUninstallDialog).
 */

import { AnimatePresence, motion } from 'motion/react';
import { Trash2, X } from 'lucide-react';
import { useEscapeDismissLayer } from '../../../../shared/hooks/useEscapeDismissLayer';
import { ICON_BUTTON_CLASSES, PAGE_BUTTON_CLASSES, getPluginPanelCopy } from './shared';

export interface PendingUninstallPlugin {
  id: string;
  title: string;
  source: 'bundled-reference' | 'local' | 'marketplace' | 'builtin';
}

export interface PluginUninstallDialogProps {
  plugin: PendingUninstallPlugin;
  onCancel: () => void;
  onConfirm: () => void;
  language?: string;
}

export function PluginUninstallDialog({
  plugin,
  onCancel,
  onConfirm,
  language = 'en',
}: PluginUninstallDialogProps) {
  const copy = getPluginPanelCopy(language);
  const isBundled = plugin.source === 'bundled-reference' || plugin.source === 'builtin';
  const title = isBundled
    ? copy.removeBundledPluginTitle(plugin.title)
    : copy.uninstallPluginTitle(plugin.title);
  const body = isBundled ? copy.removeBundledPluginBody : copy.uninstallPluginBody;
  const confirmLabel = isBundled ? copy.removeFromCodex : copy.uninstall;
  useEscapeDismissLayer({ enabled: true, onDismiss: onCancel, priority: 300 });

  return (
    <AnimatePresence>
      <motion.div
        key="plugin-uninstall-overlay"
        data-codex-uninstall-dialog
        className="fixed inset-0 z-50 flex items-center justify-center bg-[hsl(var(--scrim-modal))] px-4"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="codex-plugin-uninstall-title"
        aria-describedby="codex-plugin-uninstall-description codex-plugin-uninstall-summary"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.25 }}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) onCancel();
        }}
      >
        <motion.div
          key="plugin-uninstall-surface"
          data-codex-dialog-surface
          className="w-full max-w-[420px] overflow-hidden rounded-xl border border-border-subtle bg-bg-100 shadow-xl"
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
        >
          <header className="flex items-start justify-between gap-4 border-b border-border-subtle px-5 py-4">
            <div className="min-w-0">
              <h2 id="codex-plugin-uninstall-title" className="text-lg font-semibold text-text-100">
                {title}
              </h2>
              <p
                id="codex-plugin-uninstall-description"
                className="mt-2 text-sm leading-5 text-text-400"
              >
                {body}
              </p>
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
          <div
            id="codex-plugin-uninstall-summary"
            data-codex-danger-summary
            className="border-b border-border-subtle bg-bg-200 px-5 py-3"
          >
            <div className="grid gap-2 text-sm">
              <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-3">
                <span className="text-text-500">{copy.plugin}</span>
                <span className="min-w-0 truncate text-text-200">{plugin.title}</span>
              </div>
              <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-3">
                <span className="text-text-500">{copy.effect}</span>
                <span className="min-w-0 text-text-200">
                  {isBundled ? copy.disablesInCodex : copy.removeFromCodexEffect}
                </span>
              </div>
            </div>
          </div>
          <footer className="flex justify-end gap-2 px-5 py-4">
            <button type="button" onClick={onCancel} className={PAGE_BUTTON_CLASSES}>
              {copy.cancel}
            </button>
            <button
              type="button"
              autoFocus
              data-codex-confirm-uninstall
              onClick={onConfirm}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-red-600 bg-red-600 px-2.5 text-[14px] font-medium text-white transition-colors hover:bg-red-700"
            >
              <Trash2 size={16} />
              <span>{confirmLabel}</span>
            </button>
          </footer>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
