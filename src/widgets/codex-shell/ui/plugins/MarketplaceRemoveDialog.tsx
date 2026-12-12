/**
 * MarketplaceRemoveDialog — Codex-aligned marketplace removal confirmation dialog.
 * Extracted from SkillsAndPluginsHub.tsx (CodexMarketplaceRemoveDialog).
 */

import { motion } from 'motion/react';
import { Trash2, X } from 'lucide-react';
import type { MarketplaceSource } from '../../../../features/plugin-management';
import { useEscapeDismissLayer } from '../../../../shared/hooks/useEscapeDismissLayer';
import { ICON_BUTTON_CLASSES, PAGE_BUTTON_CLASSES, getPluginPanelCopy } from './shared';

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

export interface MarketplaceRemoveDialogProps {
  marketplace: MarketplaceSource;
  onCancel: () => void;
  onConfirm: () => void;
  language?: string;
}

export function MarketplaceRemoveDialog({
  marketplace,
  onCancel,
  onConfirm,
  language = 'en',
}: MarketplaceRemoveDialogProps) {
  const copy = getPluginPanelCopy(language);
  useEscapeDismissLayer({ enabled: true, onDismiss: onCancel, priority: 300 });

  return (
    <motion.div
      data-codex-remove-marketplace-dialog
      className="fixed inset-0 z-50 flex items-center justify-center bg-[hsl(var(--scrim-modal))] px-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="codex-remove-marketplace-title"
      aria-describedby="codex-remove-marketplace-description codex-remove-marketplace-summary"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.25, ease: EASE_OUT }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <motion.div
        data-codex-dialog-surface
        className="w-full max-w-[420px] overflow-hidden rounded-xl border border-border-subtle bg-bg-100 shadow-xl"
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.18, ease: EASE_OUT }}
      >
        <header className="flex items-start justify-between gap-4 border-b border-border-subtle px-5 py-4">
          <div className="min-w-0">
            <h2 id="codex-remove-marketplace-title" className="text-lg font-semibold text-text-100">
              {copy.marketplaceRemoveTitle(marketplace.name)}
            </h2>
            <p
              id="codex-remove-marketplace-description"
              className="mt-2 text-sm leading-5 text-text-400"
            >
              {copy.marketplaceRemoveBody}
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
          id="codex-remove-marketplace-summary"
          data-codex-danger-summary
          className="border-b border-border-subtle bg-bg-200 px-5 py-3"
        >
          <div className="grid gap-2 text-sm">
            <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-3">
              <span className="text-text-500">{copy.marketplace}</span>
              <span className="min-w-0 truncate text-text-200">{marketplace.name}</span>
            </div>
            <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-3">
              <span className="text-text-500">{copy.effect}</span>
              <span className="min-w-0 text-text-200">{copy.marketplaceRemoveEffect}</span>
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
            data-codex-confirm-remove-marketplace
            onClick={onConfirm}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-danger bg-danger px-2.5 text-[14px] font-medium text-white transition-colors hover:opacity-90"
          >
            <Trash2 size={16} />
            <span>{copy.remove}</span>
          </button>
        </footer>
      </motion.div>
    </motion.div>
  );
}
