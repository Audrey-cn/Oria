import {
  OriaEngineStoppedPanel,
  useOriaRecoveryTranslation,
} from '../../../features/oria-engine-recovery';

import type { OriaCoreRuntimeStatusView } from '../model/types';

/**
 * RuntimeStoppedNotice — durable "gateway is stopped" shell placeholder,
 * so a stopped runtime never looks like a start in progress. Shows the shared
 * stopped panel (status, restore-failed reason and the start / restore-another
 * actions) plus the runtime-settings entry. Mirrors RuntimeStartingNotice:
 * only the status block — OriaCoreChatShell must keep wrapping it in the same
 * plain root <div> as the ready tree, so the keyed settings overlay
 * (key="settings") stays mounted across stopped/starting transitions.
 */
export function RuntimeStoppedNotice({
  language,
  status,
  onOpenRuntimeSettings,
}: {
  language?: string;
  status: OriaCoreRuntimeStatusView;
  onOpenRuntimeSettings: () => void;
}) {
  const tk = useOriaRecoveryTranslation(language);
  return (
    <div
      data-oria-shell-stopped
      className="flex h-full flex-col items-center justify-center gap-4 bg-app px-6 text-sm text-text-400"
    >
      <OriaEngineStoppedPanel language={language} stopReason={status.stopReason} />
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
