export { ChatShell } from './components/ChatShell';
export { ChatShellHeaderLayer } from './components/ChatShellHeaderLayer';
export { ChatShellSettingsOverlay, preloadSettingsPanel } from './components/ChatShellOverlays';
export { ChatShellSidebarPane } from './components/ChatShellSidebarPane';
export {
  CHAT_HEADER_HEIGHT,
  MIN_RIGHT_PANEL_WIDTH,
  MIN_SIDEBAR_WIDTH,
  PROGRESS_DOCK_GAP,
  RIGHT_PANEL_CLOSE_THRESHOLD,
  SIDEBAR_CLOSE_THRESHOLD,
} from './components/ChatShell.utils';
export {
  SHELL_SURFACE_EASING,
  SHELL_SURFACE_TRANSITION_MS,
  useShellLayoutController,
} from './hooks/useShellLayoutController';
export type { MessageListProps } from './components/MessageList';
export function loadMessageList() {
  return import('./components/MessageList').then((module) => ({ default: module.MessageList }));
}
export { useChatSessions } from './hooks/useChatSessions';
export { useTerminalSessions } from './hooks/useTerminalSessions';
export type { WorkspaceTarget } from './components/workspaceNavigation';
export { parseWorkspaceFileLink, isWorkspaceTextFile } from './model/workspaceFileLink';
export { MarkdownRenderer } from './components/MarkdownRenderer';
export {
  TurnDisclosureScope,
  TurnDisclosures,
  useTurnDisclosure,
} from './components/TurnDisclosure';
export type { ArtifactKind } from './model/artifact-detect';
export type { ArtifactRecord } from './model/artifact-registry';
export type * from '../../types';

// Cross-slice consumers (oria-shell) access these via the public entry.
export { useKeyboardShortcuts, useActionShortcuts } from './hooks/useKeyboardShortcuts';
export { useSideChat } from './hooks/useSideChat';
export type { UseTerminalSessionsReturn } from './hooks/useTerminalSessions';
export { createBrowserEvidenceChip, withBrowserEvidenceNote } from './components/ChatShell.utils';
export { suggestAllPreviewUrls } from './components/ChatShell.utils';
export type { BrowserEvidenceComposerItem } from './components/ChatShell.utils';
export {
  CodexPlanProgressPill,
  planProgressFromSteps,
  CodexPlanDonut,
  PlanProgressTipContent,
} from './components/CodexPlanProgressPill';

export { shouldOpenQuickLook } from './model/artifactPreviewKind';
export {
  readConversationScroll,
  writeConversationScroll,
} from './components/useMainScrollController';
export { useSwitchFrame } from './hooks/useSwitchFrame';
export { isInternalOriaCoreCallback } from './model/internalOriaCoreCallbacks';
