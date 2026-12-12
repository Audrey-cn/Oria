import { useEffect, useSyncExternalStore } from 'react';
import type {
  OriaCoreImportProgress,
  OriaCoreImportSummary,
} from '../../../../electron/shared/oria-initialization';

/**
 * Latest import / reimport run state, held in renderer memory only (never
 * persisted to disk, userData or logs). The store exists because the result
 * used to live in `ImportChoice` component state and was lost on every
 * remount path: Maintenance sub-page switches, the repair-page early return
 * for a crashed runtime, and close/reopen Settings. Like
 * `backupPinErrorStore`, an in-flight run settles into this module even when
 * the component that started it has unmounted, so whichever surface mounts
 * next (settings form or repair page) shows the same latest state.
 *
 * Sanitized by construction: counts, public code tokens, i18n keys and
 * import-root-relative entry names only. Raw error messages, stacks,
 * absolute paths, link targets, helper output, SQL, env values and tokens
 * never enter this store.
 */

/** Capacity refusal numbers (INSUFFICIENT_SPACE); counts only, never paths. */
export interface OriaCoreImportSpaceSummary {
  neededBytes: number;
  availableBytes: number;
}

export type OriaCoreImportRunResult =
  /** Run in flight; `progress` carries copy counts only. */
  | { status: 'running'; progress?: OriaCoreImportProgress }
  /** User cancel honoured (CANCELLED result): not a failure, nothing changed. */
  | { status: 'cancelled' }
  /** Run succeeded; `report` is absent for fresh/deferred starts. */
  | { status: 'success'; report?: OriaCoreImportSummary }
  | {
      status: 'failure';
      /** Public failure code token (e.g. IMPORT_FAILED); never a message. */
      code?: string;
      /** i18n key for the user-facing message; the raw `error` is never kept. */
      errorKey: string;
      /** Sanitized `formatImportDiagnostic` line: stage · reason · entry tokens. */
      diagnostic?: string;
      /** Capacity refusal numbers; counts only, never paths. */
      space?: OriaCoreImportSpaceSummary;
    };

/**
 * Pick the user-facing message key for a failed run. The public `code` alone
 * cannot tell a history cap apart: composition maps every import failure to
 * IMPORT_FAILED, and the shared SIZE_LIMIT reason covers the 10 GiB snapshot
 * window and the instance file/tree caps as well. The sanitized diagnostic
 * reason is the discriminator: `SESSION_LIMIT` = one session exceeds the
 * Hermes-upstream per-session history import cap (5 MiB / 10,000 messages —
 * plus the upstream total caps whenever they bind); `SIZE_LIMIT` (any stage)
 * = a non-history size safety limit.
 */
export function importFailureErrorKey(
  code?: string,
  diagnostic?: { stage?: string; reason?: string }
): string {
  if (diagnostic?.reason === 'SESSION_LIMIT') return 'settings.oriaCoreInit.error.SESSION_LIMIT';
  if (diagnostic?.reason === 'SIZE_LIMIT' || code === 'SIZE_LIMIT')
    return 'settings.oriaCoreInit.error.SIZE_LIMIT';
  return code ? `settings.oriaCoreInit.error.${code}` : 'settings.oriaCoreInit.importFailed';
}

let result: OriaCoreImportRunResult | null = null;
const listeners = new Set<() => void>();

export const getOriaCoreImportResult = () => result;
export function setOriaCoreImportResult(value: OriaCoreImportRunResult | null) {
  if (result === value) return;
  result = value;
  listeners.forEach((listener) => listener());
}
export function subscribeOriaCoreImportResult(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useOriaCoreImportResult() {
  return useSyncExternalStore(
    subscribeOriaCoreImportResult,
    getOriaCoreImportResult,
    getOriaCoreImportResult
  );
}

let unsubscribeProgress: (() => void) | undefined;

/** Subscribe once for the renderer session. Must not be tied to a panel
 *  being mounted: Settings close and sub-page switches unmount ImportChoice,
 *  and the repair page is not always present either. */
export function ensureOriaCoreImportProgressSubscription() {
  if (unsubscribeProgress) return;
  const api =
    typeof window !== 'undefined' ? window.electronAPI?.oriaCoreInitialization : undefined;
  if (!api?.onProgress) return;
  unsubscribeProgress = api.onProgress(recordOriaCoreImportProgress);
}

/** Starting a new import/fresh/reimport replaces the previous result. */
export function beginOriaCoreImportRun() {
  ensureOriaCoreImportProgressSubscription();
  setOriaCoreImportResult({ status: 'running' });
}
/** Late copy-progress events only merge into a run that is still in flight. */
export function recordOriaCoreImportProgress(progress: OriaCoreImportProgress) {
  if (result?.status !== 'running') return;
  setOriaCoreImportResult({ status: 'running', progress });
}
export function recordOriaCoreImportCancelled() {
  setOriaCoreImportResult({ status: 'cancelled' });
}
export function recordOriaCoreImportSuccess(report?: OriaCoreImportSummary) {
  setOriaCoreImportResult(report ? { status: 'success', report } : { status: 'success' });
}
export function recordOriaCoreImportFailure(failure: {
  code?: string;
  errorKey: string;
  diagnostic?: string;
  space?: OriaCoreImportSpaceSummary;
}) {
  setOriaCoreImportResult({ status: 'failure', ...failure });
}
/** Explicit user dismiss (Done / repair-page close). Never implicit. */
export function dismissOriaCoreImportResult() {
  setOriaCoreImportResult(null);
}
export const resetOriaCoreImportResultForTests = () => {
  unsubscribeProgress?.();
  unsubscribeProgress = undefined;
  setOriaCoreImportResult(null);
};

/** Surfaces may call this on mount so a late API still gets a session-lived
 *  listener. The effect itself must not unsubscribe: that is what used to
 *  drop mid-flight progress when Settings closed. */
export function useOriaCoreImportProgressSubscription() {
  useEffect(() => {
    ensureOriaCoreImportProgressSubscription();
  }, []);
}
