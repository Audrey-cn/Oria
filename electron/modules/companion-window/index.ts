export { companionMissionBridge, registerCompanionWindowIpc } from './ipc';
export {
  cancelCompanionTransitions,
  getCompanionWindow,
  hideCompanionWindow,
  interceptMainWindowClose,
  restoreMainWindowFromCompanion,
  showCompanionFromMainWindowClose,
  toggleCompanionQuickPanel,
  toggleCompanionWindow,
  unregisterCompanionShortcuts,
  updateCompanionShortcut,
} from './window';
export type {
  CompanionApprovalAction,
  CompanionDockState,
  CompanionMissionItem,
  CompanionMissionSnapshot,
  CompanionScreenLookupResult,
} from './types';
