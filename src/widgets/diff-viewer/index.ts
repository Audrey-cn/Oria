export {
  DiffViewer,
  type DiffAnnotation,
  type DiffAIAnchor,
  type DiffScrollTarget,
  type DiffViewMode,
  type HunkStatus,
} from './ui/DiffViewer';
export { DiffStatBadge } from './ui/DiffStatBadge';
export { PatchFileRow } from './ui/PatchFileRow';
export { PatchSummaryList } from './ui/PatchSummaryList';
export { parseUnifiedDiff, formatDiffStats, buildSplitRows, languageForFilePath } from './model';
export type { DiffLine, DiffFile, SplitRow } from './model';
export type { PatchFileStatus } from './ui/PatchFileRow';
export { diffSearchMatches } from './ui/diffViewerUtils';
