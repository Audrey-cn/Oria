import type { ComposerDesktopParityCapabilities } from '../../../shared/types/product-shell-capabilities';
import { tLang } from '../../../shared/i18n';
import { formatOriaCoreComposerError } from '../../../shared/lib/oria-core/composer-errors';

export interface ComposerErrorRecoveryProps {
  error: string;
  language: string;
  recovery: ComposerDesktopParityCapabilities['errorRecovery'];
  onRetry?: () => void;
  onRunDiagnostics?: () => void;
  onOpenSettings?: () => void;
}

/** Recovery actions stay interactive in the floating composer rail. */
export function ComposerErrorRecovery({
  error,
  language,
  recovery,
  onRetry,
  onRunDiagnostics,
  onOpenSettings,
}: ComposerErrorRecoveryProps) {
  // Shared with the sidebar project list (R12-D03) so every surface shows the
  // same friendly copy for the same raw cause.
  const message = formatOriaCoreComposerError(error, language);
  return (
    <div
      data-oria-shell-error
      role="status"
      aria-live="polite"
      className="pointer-events-auto mx-auto flex w-full max-w-[var(--thread-content-max-width)] flex-wrap items-center gap-3 px-4 text-xs text-danger"
    >
      <span className="min-w-0 flex-1 basis-48 break-words [overflow-wrap:anywhere]">
        {message}
      </span>
      {recovery.retry && onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md px-1.5 py-0.5 text-text-300 hover:bg-control-hover hover:text-text-100"
        >
          {tLang(language, 'oriaCore.composer.error.action.retry')}
        </button>
      ) : null}
      {recovery.diagnostics && onRunDiagnostics ? (
        <button
          type="button"
          onClick={onRunDiagnostics}
          className="rounded-md px-1.5 py-0.5 text-text-300 hover:bg-control-hover hover:text-text-100"
        >
          {tLang(language, 'oriaCore.composer.error.action.diagnostics')}
        </button>
      ) : null}
      {recovery.settings && onOpenSettings ? (
        <button
          type="button"
          onClick={onOpenSettings}
          className="rounded-md px-1.5 py-0.5 text-text-300 hover:bg-control-hover hover:text-text-100"
        >
          {tLang(language, 'oriaCore.composer.error.action.settings')}
        </button>
      ) : null}
    </div>
  );
}
