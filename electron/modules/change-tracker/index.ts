export { changeTrackerService } from './service';
export { registerChangeTrackerIpc } from './ipc';
export {
  createCheckpoint,
  listCheckpoints,
  restoreCheckpoint,
  deleteCheckpoint,
  type CheckpointManifest,
  type RestoreCheckpointResult,
} from './checkpoint-manager';
export type { ChangeSnapshot, ChangeSummary, FileChange, FileDiffPreview } from './types';
