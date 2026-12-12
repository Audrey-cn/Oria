import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  readGitDiff: vi.fn(async () => ''),
  readSnapshotFileContent: vi.fn(async () => undefined as string | undefined),
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newcc-change-tracker-verified') },
  shell: { openPath: vi.fn(async () => '') },
}));

vi.mock('@electron/modules/change-tracker/git-client', () => ({
  readGitStatus: vi.fn(async () => new Map()),
  readGitStatusLine: vi.fn(async () => undefined),
  readGitDiff: harness.readGitDiff,
  readGitNumstat: vi.fn(async () => new Map()),
  readGitStageState: vi.fn(async () => ({ staged: false, unstaged: false, untracked: false })),
  restoreGitFile: vi.fn(async () => undefined),
  stageGitFile: vi.fn(async () => undefined),
  unstageGitFile: vi.fn(async () => undefined),
}));

vi.mock('@electron/modules/change-tracker/snapshot-manager', () => ({
  captureFilesystem: vi.fn(async () => new Map()),
  saveSnapshotFiles: vi.fn(async () => undefined),
  restoreSnapshotFile: vi.fn(async () => undefined),
  readSnapshotFileContent: harness.readSnapshotFileContent,
  pruneSnapshots: vi.fn(async () => undefined),
}));

describe('change tracker verified fallback content', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.readGitDiff.mockResolvedValue('');
    harness.readSnapshotFileContent.mockResolvedValue(undefined);
  });

  it('previews an ordinary file from verified bytes without reopening its path', async () => {
    harness.readSnapshotFileContent.mockResolvedValue('inside-content');
    const { changeTrackerService } = await import('@electron/modules/change-tracker/service');

    await expect(
      changeTrackerService.getFileDiff('/workspace', 'notes.txt', {
        verifiedFallbackContent: 'inside-content',
      })
    ).resolves.toEqual({
      filePath: 'notes.txt',
      content: 'inside-content',
      source: 'preview',
    });
  });

  it('preserves deleted and missing-file semantics with verified absence', async () => {
    const { changeTrackerService } = await import('@electron/modules/change-tracker/service');
    harness.readSnapshotFileContent.mockResolvedValueOnce('before\n');
    await expect(
      changeTrackerService.getFileDiff('/workspace', 'deleted.txt', {
        verifiedFallbackContent: null,
      })
    ).resolves.toMatchObject({
      filePath: 'deleted.txt',
      source: 'computed',
      content: expect.stringContaining('-before'),
    });

    harness.readSnapshotFileContent.mockResolvedValueOnce(undefined);
    await expect(
      changeTrackerService.getFileDiff('/workspace', 'missing.txt', {
        verifiedFallbackContent: null,
      })
    ).resolves.toEqual({
      filePath: 'missing.txt',
      content: 'Diff preview is unavailable for this file.',
      source: 'unavailable',
    });
  });

  it('keeps a non-empty Git diff authoritative over fallback content', async () => {
    harness.readGitDiff.mockResolvedValue('diff --git a/notes.txt b/notes.txt\n+changed');
    const { changeTrackerService } = await import('@electron/modules/change-tracker/service');

    await expect(
      changeTrackerService.getFileDiff('/workspace', 'notes.txt', {
        verifiedFallbackContent: 'captured-content',
      })
    ).resolves.toEqual({
      filePath: 'notes.txt',
      content: 'diff --git a/notes.txt b/notes.txt\n+changed',
      source: 'git',
    });
  });
});
