import { useOriaRecoveryTranslation } from '../../../features/oria-engine-recovery';

/**
 * RuntimeStartingNotice — not-ready shell placeholder shown while the
 * runtime is starting or automatically recovering (restart ladder), with an
 * entry into the runtime settings. Extracted from OriaCoreChatShell so the copy
 * can be tested in isolation.
 *
 * Renders only the status block: OriaCoreChatShell must keep wrapping it in the
 * same plain root <div> as the ready tree, so the keyed settings overlay
 * (key="settings") stays mounted across maintenance/backoff transitions.
 */
export function RuntimeStartingNotice({
  language,
  restarting,
  attempt,
  version,
  onOpenRuntimeSettings,
}: {
  language?: string;
  restarting: boolean;
  attempt: number;
  version: string;
  onOpenRuntimeSettings: () => void;
}) {
  const tk = useOriaRecoveryTranslation(language);
  return (
    <div
      data-oria-shell-restarting={restarting || undefined}
      data-oria-shell-loading={!restarting || undefined}
      role="status"
      className="flex h-full flex-col items-center justify-center gap-4 bg-app text-sm text-text-400"
    >
      <p>
        {restarting
          ? tk('shell.oriaCoreRuntime.restarting', { attempt: String(attempt) })
          : tk('shell.oriaCoreRuntime.starting', { version })}
      </p>
      <button
        type="button"
        data-oria-core-open-runtime-settings
        className="rounded bg-control px-3 py-2 text-text-100"
        onClick={onOpenRuntimeSettings}
      >
        {tk('oriaCore.openRuntimeSettings')}
      </button>
    </div>
  );
}
