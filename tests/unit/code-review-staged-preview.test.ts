import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  chatCompletion: vi.fn(async () => ({ content: '{"ok":true,"message":"No issues found."}' })),
  runtime: { providerId: 'openai-compatible', modelId: 'review-model' },
  createReviewSession: vi.fn(async () => undefined),
  addReviewFinding: vi.fn(async () => undefined),
  updateReviewSession: vi.fn(async () => undefined),
  listReviewSessionsInternal: vi.fn(async () => []),
  getAllProjects: vi.fn(),
}));

vi.mock('@electron/modules/provider-registry', () => ({
  providerRegistryService: { chatCompletionWithProvider: harness.chatCompletion },
}));

// Production authority touches persisted worktree services; the tests inject a resolver instead.
vi.mock('@electron/modules/workspace-authority/default', () => ({
  getDefaultSessionWorkspaceAuthority: () => ({
    resolve: async () => {
      throw new Error('not configured');
    },
  }),
}));

vi.mock('@electron/services/database', () => ({
  databaseService: {
    createReviewSession: harness.createReviewSession,
    addReviewFinding: harness.addReviewFinding,
    updateReviewSession: harness.updateReviewSession,
    listReviewSessionsInternal: harness.listReviewSessionsInternal,
    getAllProjects: harness.getAllProjects,
  },
}));

import {
  codeReviewService,
  collectCurrentChangesReviewPayload,
  collectStagedReviewMaterial,
  listStagedReviewFiles,
} from '../../electron/modules/code-review/service';
import { modelSettingsService } from '../../electron/modules/model-settings';

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
}

function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'oria-review-staged-'));
  git(root, 'init');
  git(root, 'config', 'user.email', 'test@oria.local');
  git(root, 'config', 'user.name', 'Oria Test');
  writeFileSync(join(root, 'a.txt'), 'base a\n');
  writeFileSync(join(root, 'b.txt'), 'base b\n');
  git(root, 'add', 'a.txt', 'b.txt');
  git(root, 'commit', '-m', 'base');
  return root;
}

describe('staged review scope', () => {
  let repo: string;

  beforeEach(async () => {
    repo = makeRepo();
    harness.chatCompletion.mockReset();
    harness.chatCompletion.mockResolvedValue({
      content: '{"ok":true,"message":"No issues found."}',
    });
    harness.createReviewSession.mockClear();
    vi.spyOn(modelSettingsService, 'get').mockResolvedValue({
      theme: 'auto',
      modelProvider: 'custom-vllm',
      modelName: 'default-model',
      temperature: 0.2,
      maxTokens: 4096,
      modelIntelligence: 'standard',
      modelSpeed: 'standard',
      modelThinkingMode: 'auto',
      providers: {},
    });
    vi.spyOn(modelSettingsService, 'getRuntimeConfig').mockResolvedValue(harness.runtime as never);
    harness.getAllProjects.mockResolvedValue([{ id: 'proj-1', root_path: repo, name: 'repo' }]);
    codeReviewService.setWorkspaceResolverForTests({
      resolve: async (sessionId: string) => ({
        sessionId,
        projectId: 'proj-1',
        workspaceKind: 'project' as const,
        workspaceRoot: repo,
      }),
    });
  });

  afterEach(() => {
    codeReviewService.setWorkspaceResolverForTests(undefined);
    vi.restoreAllMocks();
  });

  it('reviews only staged content: A staged then modified, B and untracked C stay out', async () => {
    // Legacy current-changes still carries all four markers.
    writeFileSync(join(repo, 'a.txt'), 'base a\nSTAGED_A\n');
    git(repo, 'add', 'a.txt');
    writeFileSync(join(repo, 'a.txt'), 'base a\nSTAGED_A\nWORKTREE_A\n');
    writeFileSync(join(repo, 'b.txt'), 'base b\nUNSTAGED_B\n');
    writeFileSync(join(repo, 'c.txt'), 'UNTRACKED_C\n');

    const legacy = await collectCurrentChangesReviewPayload(repo);
    expect(legacy).toContain('STAGED_A');
    expect(legacy).toContain('WORKTREE_A');
    expect(legacy).toContain('UNSTAGED_B');
    expect(legacy).toContain('UNTRACKED_C');

    const staged = await collectStagedReviewMaterial(repo);
    expect(staged?.text).toContain('STAGED_A');
    expect(staged?.text).not.toContain('WORKTREE_A');
    expect(staged?.text).not.toContain('UNSTAGED_B');
    expect(staged?.text).not.toContain('UNTRACKED_C');
    expect(staged?.files).toEqual(['a.txt']);
    await expect(listStagedReviewFiles(repo)).resolves.toEqual(['a.txt']);
  });

  it('staged counts all 121 files and the change list is no longer capped at 120', async () => {
    for (let i = 0; i < 121; i += 1) {
      writeFileSync(join(repo, `f${String(i).padStart(3, '0')}.txt`), `new ${i}\n`);
    }
    git(repo, 'add', '.');
    const files = await listStagedReviewFiles(repo);
    expect(files).toHaveLength(121);
  });

  it('previewOnly does not call the model and reports recipient, files and omissions', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base a\nSTAGED_A\n');
    git(repo, 'add', 'a.txt');
    const result = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'staged',
      previewOnly: true,
      workspaceSessionId: 'sess-1',
      modelId: 'review-model',
    });
    expect(result.ok).toBe(true);
    expect(result.preview).toMatchObject({
      files: ['a.txt'],
      recipient: 'review-model (openai-compatible)',
      partial: false,
      omitted: [],
    });
    expect(result.preview?.snapshotId).toMatch(/^[0-9a-f]{64}$/);
    expect(harness.chatCompletion).not.toHaveBeenCalled();
    expect(harness.createReviewSession).not.toHaveBeenCalled();
  });

  it('rejects a send when the staged content changed after the preview', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base a\nSTAGED_A\n');
    git(repo, 'add', 'a.txt');
    const preview = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'staged',
      previewOnly: true,
      workspaceSessionId: 'sess-1',
    });
    writeFileSync(join(repo, 'a.txt'), 'base a\nSTAGED_A\nMORE\n');
    git(repo, 'add', 'a.txt');
    const send = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'staged',
      snapshotId: preview.preview!.snapshotId,
      workspaceSessionId: 'sess-1',
    });
    expect(send.ok).toBe(false);
    expect(send.error).toMatch(/changed/);
    expect(harness.chatCompletion).not.toHaveBeenCalled();
  });

  it('sends after a matching snapshot and shows the actual model', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base a\nSTAGED_A\n');
    git(repo, 'add', 'a.txt');
    const preview = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'staged',
      previewOnly: true,
      workspaceSessionId: 'sess-1',
      modelId: 'review-model',
    });
    const send = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'staged',
      snapshotId: preview.preview!.snapshotId,
      workspaceSessionId: 'sess-1',
      modelId: 'review-model',
    });
    expect(send.ok).toBe(true);
    expect(send.outcome).toBe('no-issues');
    expect(send.session?.modelId).toBe('review-model');
    expect(send.model).toBe('review-model');
    expect(harness.chatCompletion).toHaveBeenCalledTimes(1);
  });

  it('rejects a workspace session whose project root differs from the review root', async () => {
    writeFileSync(join(repo, 'a.txt'), 'base a\nSTAGED_A\n');
    git(repo, 'add', 'a.txt');
    codeReviewService.setWorkspaceResolverForTests({
      resolve: async (sessionId: string) => ({
        sessionId,
        projectId: 'other',
        workspaceKind: 'project' as const,
        workspaceRoot: repo,
      }),
    });
    const result = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'staged',
      previewOnly: true,
      workspaceSessionId: 'sess-1',
    });
    expect(result.ok).toBe(false);
    expect(harness.chatCompletion).not.toHaveBeenCalled();
    codeReviewService.setWorkspaceResolverForTests({
      resolve: async (sessionId: string) => ({
        sessionId,
        workspaceKind: 'project' as const,
        workspaceRoot: tmpdir(),
      }),
    });
    const outside = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'staged',
      workspaceSessionId: 'sess-1',
    });
    expect(outside.ok).toBe(false);
  });

  it('marks truncated staged material as partial and never reports parse failure as zero issues', async () => {
    for (let i = 0; i < 6; i += 1) {
      writeFileSync(join(repo, `big${i}.txt`), `${'x'.repeat(3000)}\n`);
    }
    git(repo, 'add', '.');
    const staged = await collectStagedReviewMaterial(repo, 4_000);
    expect(staged?.partial).toBe(true);
    expect(staged?.omitted.length).toBeGreaterThan(0);
    expect(staged?.files).toHaveLength(6);

    harness.chatCompletion.mockResolvedValue({ content: 'Sorry, I cannot review this.' });
    const result = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'staged',
      workspaceSessionId: 'sess-1',
    });
    expect(result.ok).toBe(true);
    expect(result.outcome).toBe('partial');
    expect(result.preview?.partial).toBe(true);
    expect(result.problems?.length).toBeGreaterThan(0);
    expect(result.session?.totalFindings).toBe(0);

    // Verify an unparseable response independently of the omitted files above.
    git(repo, 'commit', '-m', 'large changes');
    writeFileSync(join(repo, 'b.txt'), 'small change\n');
    harness.chatCompletion.mockResolvedValue({ content: '<html>garbage</html>' });
    const unparsed = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'current-changes',
      sessionTitle: 'unparsed',
    });
    expect(unparsed.outcome).toBe('unparsed');
    expect(unparsed.problems?.length).toBeGreaterThan(0);
  });

  it('keeps legacy current-changes calls without preview fields unchanged', async () => {
    writeFileSync(join(repo, 'b.txt'), 'base b\nUNSTAGED_B\n');
    const result = await codeReviewService.startReview({
      rootPath: repo,
      scope: 'current-changes',
      modelId: 'review-model',
    });
    expect(result.ok).toBe(true);
    expect(result.outcome).toBe('no-issues');
    expect(harness.chatCompletion).toHaveBeenCalledTimes(1);
  });
});
