import type { RunMode } from '../../../types';
import type { OriaCorePermissionModeIdView } from './types';

// The app's persisted global workspace mode (RunMode) and the Oria Core session
// permission mode both express the same approval-strictness spectrum. Map them
// consistently so the persisted workspace preference actually drives the Oria Core runtime
// mode the permission selector controls.
//
//   RunMode strict  (always ask)         -> Oria Core default      (manual)
//   RunMode standard (smart approvals)   -> Oria Core accept_edits (smart)
//   RunMode free/full-auto -> Oria Core dont_ask (off); approvals.execution_policy
//   separately controls whether irreversible risk floors remain enabled.
const RUN_MODE_TO_ORIA_CORE: Record<RunMode, OriaCorePermissionModeIdView> = {
  strict: 'default',
  standard: 'accept_edits',
  free: 'dont_ask',
  'full-auto': 'dont_ask',
};

const ORIA_CORE_TO_RUN_MODE: Record<OriaCorePermissionModeIdView, RunMode> = {
  default: 'strict',
  accept_edits: 'standard',
  dont_ask: 'free',
};

export function projectRunModeToPermissionMode(runMode?: RunMode): OriaCorePermissionModeIdView {
  return runMode && runMode in RUN_MODE_TO_ORIA_CORE
    ? RUN_MODE_TO_ORIA_CORE[runMode]
    : 'accept_edits';
}

export function projectPermissionModeToRunMode(
  modeId: OriaCorePermissionModeIdView,
  currentRunMode?: RunMode
): RunMode {
  if (modeId === 'dont_ask' && currentRunMode === 'full-auto') return 'full-auto';
  return ORIA_CORE_TO_RUN_MODE[modeId] ?? 'standard';
}

export function projectRunModeToExecutionPolicy(runMode: RunMode) {
  return (
    { strict: 'strict', standard: 'balanced', free: 'trusted', 'full-auto': 'full-auto' } as const
  )[runMode];
}
