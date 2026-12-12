export { LazyBotRoutineModal } from './components/LazyBotRoutineModal';
export type { BotShellProps } from './components/BotShell';
export { BotSurfaceVisibleContext } from './components/BotSurfaceVisibleContext';
export { BotOrb } from './components/BotOrb';
export { BotListSidebar, type BotListSidebarProps } from './components/BotListSidebar';
export {
  BotConversationPane,
  type BotConversationPaneProps,
} from './components/BotConversationPane';
export { useBotShell, type BotShellController } from './hooks/useBotShell';
export {
  cancelChiefBotFocus,
  desktopCompanionAppearance,
  cancelChiefPrompt,
  focusChiefBot,
  getChiefCompanionState,
  isChiefPromptReady,
  selectCompanionTarget,
  submitChiefPrompt,
  subscribeChiefCompanion,
} from './model/chiefCompanionBridge';
export { BotTurnProcessRow } from './components/BotTurnProcessRow';
export { BotActivityPopover } from './components/BotActivityPopover';
export { useSettledMotionState } from './hooks/useSettledMotionState';
export { useBotGroups, type BotGroupsController } from './hooks/useBotGroups';
export { BotGroupConversationPane } from './components/BotGroupConversationPane';
export { BotGroupInfoDrawer } from './components/BotGroupInfoDrawer';
export type {
  BotGroupRoom,
  BotGroupState,
  BotGroupEvent,
  BotGroupMember,
  BotGroupMemberInput,
  BotGroupContext,
  BotGroupTask,
  BotGroupCreateInput,
} from './model/groupTypes';
export { BotIdentityPicker, type BotIdentityPickerProps } from './components/BotIdentityPicker';
export {
  botOrbPalette,
  botOrbPalettes,
  getBotAppearance,
  saveBotAppearance,
  randomizeBotAppearance,
  subscribeBotAppearance,
  type BotCustomAppearance,
  type BotOrbPalette,
} from './model/botAppearance';
export {
  useBotShellMode,
  type BotShellModeOptions,
  type UseBotShellModeOptions,
} from './hooks/useBotShellMode';
export { ShellModeTabs, type ShellMode, type ShellModeTabsProps } from './components/ShellModeTabs';
export {
  projectBotCards,
  filterBotCards,
  selectBotThread,
  botProfileKey,
  projectBotHistory,
  isBotGroup,
} from './model/botProjection';
export type {
  BotCardView,
  BotProfile,
  BotSession,
  BotRoutineSummary,
  BotMessage,
  BotToolStep,
  BotLanguage,
  BotInfoTab,
  BotDrawerTab,
  BotModelCatalog,
  BotModelIdentity,
  BotModelState,
  BotScope,
  BotConversationMetadata,
  BotOriaCoreApi,
} from './model/types';

export { CompanionPiPFrame, WorkbenchCompanionActivity } from './components/BotWorkspacePiP';
export { useOptionalBotRuntime } from './context/BotRuntimeContext';
export { hasPendingApproval, useBotTasks } from './hooks/useBotTasks';
export { preloadDefaultCompanionConfig } from './hooks/useBotEnvironment';

export { BotTaskQueuePanel } from './components/BotTaskInboxDrawer';
export { BotGlassModal } from './components/BotGlassModal';
