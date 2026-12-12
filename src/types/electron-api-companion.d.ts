import type { MainCompanionApi, QuickCompanionApi } from '../../electron/shared/companion';

export type {
  CompanionLayoutState,
  CompanionSendQuickMessageInput,
  CompanionTargetRef,
  CompanionTargetSummary,
} from '../../electron/shared/companion';

declare global {
  interface ElectronAPI {
    openScreenRecordingPrivacy?: () => Promise<void>;
    companion?: MainCompanionApi | QuickCompanionApi;
  }
}
