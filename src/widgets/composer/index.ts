// Composer widget public entry.
export { InputArea } from './ui/InputArea';
export type { ComposerContextChip } from './ui/ContextChipList';
export type { ComposerQueuedTurn } from './ui/StatusNotice';
export { buildComposerMentionItems } from './ui/mentionPresets';
export type { MentionItem, MentionCategory, MentionSource } from './ui/MentionDropdown';
export { buildAdvisoryMentionItems, parseAdvisoryMention } from './model/advisoryMention';
export type {
  AdvisoryAgentId,
  AdvisoryDelegationHint,
  AdvisoryMentionItem,
} from './model/advisoryMention';
export type {
  ComposerSlashCommandItem,
  ComposerWorkspaceFileItem,
} from './model/composerReferences';

export { createEndpointDictation } from './model/endpointDictation';
export type { EndpointDictationController } from './model/endpointDictation';
export {
  abortBrowserDictation,
  getSpeechRecognitionConstructor,
  readFinalSpeechTranscript,
} from './model/browserDictation';
export type { SpeechRecognitionLike } from './model/browserDictation';

export { useDesktopSlashCommandCatalog } from './hooks/useDesktopSlashCommandCatalog';
export { useCompactSlashCompletion } from './hooks/useCompactSlashCompletion';
export { CompactSlashCommandMenu } from './ui/CompactSlashCommandMenu';
export { useComposerGitBranch } from './hooks/useComposerGitBranch';
export { handleComposerRewritePreviewKey, useComposerRewrite } from './hooks/useComposerRewrite';
export { ComposerRewriteFeedback, useComposerRewriteDiscovery } from './ui/ComposerRewriteFeedback';
