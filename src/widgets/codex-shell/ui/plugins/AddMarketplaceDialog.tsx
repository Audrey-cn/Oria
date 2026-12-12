/**
 * AddMarketplaceDialog — Codex-aligned add marketplace dialog.
 * Extracted from SkillsAndPluginsHub.tsx (CodexAddMarketplaceDialog).
 */

import { useCallback, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X } from 'lucide-react';
import { useEscapeDismissLayer } from '../../../../shared/hooks/useEscapeDismissLayer';
import { SettingsPathPicker } from '../../../../shared/ui/SettingsPathPicker';
import {
  ICON_BUTTON_CLASSES,
  PAGE_BUTTON_CLASSES,
  PRIMARY_BUTTON_CLASSES,
  getPluginPanelCopy,
} from './shared';
import { buildCodexAddMarketplaceDialog } from './plugin-page-presenters';

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

export interface AddMarketplaceValues {
  source: string;
  refName: string;
  sparsePaths: string;
}

export interface AddMarketplaceDialogProps {
  onCancel: () => void;
  onSubmit: (values: AddMarketplaceValues) => void;
  language?: string;
}

export function AddMarketplaceDialog({
  onCancel,
  onSubmit,
  language = 'en',
}: AddMarketplaceDialogProps) {
  const dialog = buildCodexAddMarketplaceDialog();
  const copy = getPluginPanelCopy(language);
  const [values, setValues] = useState({ source: '', refName: '', sparsePaths: '' });
  const [submissionAttempted, setSubmissionAttempted] = useState(false);
  const closeDialog = useCallback(() => onCancel(), [onCancel]);
  useEscapeDismissLayer({ enabled: true, onDismiss: closeDialog, priority: 300 });

  const sourceError =
    submissionAttempted && values.source.trim().length === 0 ? copy.sourceRequired : null;
  const canSubmit = values.source.trim().length > 0;
  const fieldCopy = {
    source: { label: copy.source, placeholder: copy.sourcePlaceholder },
    refName: { label: copy.gitRef, placeholder: copy.gitRefPlaceholder },
    sparsePaths: { label: copy.sparsePaths, placeholder: copy.sparsePathsPlaceholder },
  };

  return (
    <AnimatePresence>
      <motion.div
        data-codex-add-marketplace-dialog
        className="fixed inset-0 z-50 flex items-center justify-center bg-[hsl(var(--scrim-modal))] px-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="codex-add-marketplace-title"
        aria-describedby="codex-add-marketplace-description"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) closeDialog();
        }}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.25, ease: EASE_OUT }}
      >
        <motion.form
          data-codex-dialog-surface
          className="flex max-h-[82vh] w-full max-w-[520px] flex-col overflow-hidden rounded-xl border border-border-subtle bg-bg-100 shadow-xl"
          onSubmit={(event) => {
            event.preventDefault();
            setSubmissionAttempted(true);
            if (values.source.trim().length > 0) onSubmit(values);
          }}
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.18, ease: EASE_OUT }}
        >
          <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border-subtle px-5 py-4">
            <div className="min-w-0">
              <h2 id="codex-add-marketplace-title" className="text-lg font-semibold text-text-100">
                {copy.addMarketplace}
              </h2>
              <p
                id="codex-add-marketplace-description"
                className="mt-1 text-sm leading-5 text-text-500"
              >
                {copy.addMarketplaceSubtitle}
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

          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <div className="flex flex-col gap-3">
              {dialog.fields.map((field) => (
                <div
                  key={field.id}
                  data-codex-add-marketplace-field={field.id}
                  className="flex flex-col gap-1.5 text-sm text-text-400"
                >
                  <label
                    htmlFor={`codex-add-marketplace-${field.id}`}
                    className="flex items-center gap-1.5"
                  >
                    <span>{fieldCopy[field.id].label}</span>
                    {field.required && (
                      <span className="rounded border border-warning/25 bg-warning/10 px-1.5 py-0.5 text-[11px] text-warning">
                        {copy.required}
                      </span>
                    )}
                  </label>
                  {field.multiline ? (
                    <textarea
                      id={`codex-add-marketplace-${field.id}`}
                      value={values[field.id]}
                      onChange={(event) =>
                        setValues((current) => ({ ...current, [field.id]: event.target.value }))
                      }
                      placeholder={fieldCopy[field.id].placeholder}
                      className="min-h-20 resize-y rounded-md border border-border-subtle bg-bg-100 px-2.5 py-1.5 text-sm text-text-100 outline-none placeholder:text-text-500 focus:border-border-strong"
                    />
                  ) : (
                    <div className="flex items-center gap-2">
                      <input
                        id={`codex-add-marketplace-${field.id}`}
                        value={values[field.id]}
                        onChange={(event) =>
                          setValues((current) => ({ ...current, [field.id]: event.target.value }))
                        }
                        aria-invalid={field.id === 'source' && sourceError ? 'true' : undefined}
                        placeholder={fieldCopy[field.id].placeholder}
                        autoFocus={field.id === 'source'}
                        className="h-9 min-w-0 flex-1 rounded-md border border-border-subtle bg-bg-100 px-2.5 text-sm text-text-100 outline-none placeholder:text-text-500 focus:border-border-strong"
                      />
                      {field.id === 'source' && (
                        <SettingsPathPicker
                          purpose="plugin-source"
                          value={values.source}
                          onPick={(source) => setValues({ source, refName: '', sparsePaths: '' })}
                        />
                      )}
                    </div>
                  )}
                  {field.id === 'source' && sourceError && (
                    <span data-codex-add-marketplace-error className="text-xs text-danger">
                      {sourceError}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>

          <footer className="flex shrink-0 justify-end gap-2 border-t border-border-subtle px-5 py-4">
            <button type="button" onClick={onCancel} className={PAGE_BUTTON_CLASSES}>
              {copy.cancel}
            </button>
            <button
              type="submit"
              data-codex-add-marketplace-submit
              data-codex-add-marketplace-submit-state={canSubmit ? 'ready' : 'required'}
              disabled={!canSubmit}
              className={`${PAGE_BUTTON_CLASSES} ${PRIMARY_BUTTON_CLASSES}`}
            >
              {copy.addMarketplace}
            </button>
          </footer>
        </motion.form>
      </motion.div>
    </AnimatePresence>
  );
}
