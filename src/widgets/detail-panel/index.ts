// Detail panel widget public entry.
export { ChangesTab } from './ui/tabs/ChangesTab';
export { FilesTab } from './ui/tabs/FilesTab';
export { streamLanguageForFile } from './ui/tabs/codeMirrorLanguages';
export type { PreviewTabItem } from './ui/tabs/PreviewTab.types';
export { TerminalTab } from './ui/tabs/TerminalTab';
export type { TerminalTabSessionSummary } from './ui/tabs/TerminalTab';
export { ContextTab } from './ui/tabs/ContextTab';
export { TimelineTab } from './ui/tabs/TimelineTab';
export { ArtifactVersionPreview } from './ui/tabs/preview/ArtifactVersionPreview';
export { WorkspacePiPWidget } from './ui/WorkspacePiPWidget';
export { WorkspacePiPStatusPill } from './ui/WorkspacePiPStatusPill';

// Browser/preview types shared with oria-shell (public entry only).
export type {
  BrowserAnnotationTarget,
  BrowserEvidenceItem,
  BrowserPlaywrightEvent,
  BrowserPlaywrightEventKind,
  BrowserPlaywrightEventStatus,
  BrowserVisualEffect,
  ViewportPreset,
} from './ui/tabs/PreviewTab.types';
export { PreviewToolbar, PreviewBrowserEventStrip } from './ui/tabs/PreviewTabChrome';
export {
  copy as previewCopy,
  viewportPresets,
  evidenceText,
  makeId,
  playwrightEventLabel,
  browserErrorMessage,
  titleFromUrl,
} from './ui/tabs/PreviewTab.utils';

export { useWorkspaceTakeover, type WorkspaceTakeoverState } from './model/useWorkspaceTakeover';
export { WorkspaceTakeoverPiPSlot, WorkspaceTakeoverProvider } from './ui/WorkspaceTakeoverSurface';
