import { ipcMain } from 'electron';
import { z } from 'zod';
import { getDefaultManagedWorktreeService } from './default';
import { windowRegistryService } from '../window-registry';
import { resolveSessionWorkspaceRoot } from '../workspace-fs/root-registry';
import {
  runWorktreeGit as runGit,
  type OriaCoreWorktreeDeleteRequest,
  type OriaCoreWorktreeTaskCoordinator,
} from './oria-core-task-coordinator';

const identity = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine((value) => !/[\0\r\n]/.test(value));
const projectSchema = z
  .object({
    id: identity,
    path: z.string().min(1).max(16_384),
    profile: identity.nullable(),
    isAuto: z.boolean(),
  })
  .strict();
const createSchema = projectSchema.extend({
  skillCreationMode: z.enum(['auto', 'curated']).optional(),
});
const deleteSchema = z
  .object({
    sessionId: identity,
    bindingId: z.string().uuid(),
  })
  .strict();

const pruneSchema = deleteSchema.pick({ sessionId: true });

export type OriaCoreWorktreePruneResult = { ok: boolean; pruned: number; error?: string };

type Event = { sender: { id: number; isDestroyed?: () => boolean } };

function mainWindow(event: Event): boolean {
  return (
    event.sender.isDestroyed?.() !== true &&
    windowRegistryService.getByWebContentsId(event.sender.id)?.type === 'main'
  );
}

function sessionAuthorized(event: Event, sessionId: string): boolean {
  return (
    event.sender.isDestroyed?.() !== true &&
    windowRegistryService.isSessionAuthorized(event.sender.id, sessionId)
  );
}

function safe(operation: () => Promise<unknown>) {
  return operation().catch((error) => ({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  }));
}

export function registerOriaCoreWorktreeIpc(
  coordinator: Pick<
    OriaCoreWorktreeTaskCoordinator,
    'createTask' | 'deleteTask' | 'retryCleanup' | 'reconcile'
  >
): () => void {
  const channels = [
    'oria-core-worktree:create',
    'oria-core-worktree:delete',
    'oria-core-worktree:retry-cleanup',
    'oria-core-worktree:reconcile',
    'oria-core-worktree:list-all',
    'oria-core-worktree:merge',
    'oria-core-worktree:prune',
  ];
  ipcMain.handle('oria-core-worktree:create', async (event, input: unknown) => {
    if (!mainWindow(event)) return { ok: false, error: 'Main window access required.' };
    const parsed = createSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: 'Invalid Oria Core project ref.' };
    const { skillCreationMode, ...project } = parsed.data;
    return safe(() =>
      coordinator.createTask({
        ownerId: event.sender.id,
        project,
        ...(skillCreationMode ? { skillCreationMode } : {}),
      })
    );
  });
  const durableHandler =
    (operation: (request: OriaCoreWorktreeDeleteRequest) => Promise<unknown>) =>
    async (event: Event, input: unknown) => {
      const parsed = deleteSchema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, error: 'Invalid Oria Core worktree delete request.' };
      }
      if (!sessionAuthorized(event, parsed.data.sessionId)) {
        return { ok: false, error: 'Unauthorized session access.' };
      }
      return safe(() => operation({ ownerId: event.sender.id, ...parsed.data }));
    };
  ipcMain.handle(
    'oria-core-worktree:delete',
    durableHandler((request) => coordinator.deleteTask(request))
  );
  ipcMain.handle(
    'oria-core-worktree:retry-cleanup',
    durableHandler((request) => coordinator.retryCleanup(request))
  );
  ipcMain.handle('oria-core-worktree:reconcile', async (event) => {
    if (!mainWindow(event)) return { ok: false, error: 'Main window access required.' };
    return safe(() => coordinator.reconcile(event.sender.id));
  });
  // Codex worktrees 设置页的全量托管工作树清单（ManagedWorktreeService.list）。
  ipcMain.handle('oria-core-worktree:list-all', async (event) => {
    if (!mainWindow(event)) return { ok: false, error: 'Main window access required.' };
    return safe(async () => ({
      ok: true as const,
      bindings: await getDefaultManagedWorktreeService().list(),
    }));
  });
  ipcMain.handle(
    'oria-core-worktree:prune',
    async (event, input: unknown): Promise<OriaCoreWorktreePruneResult> => {
      const parsed = pruneSchema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, pruned: 0, error: 'Invalid Oria Core worktree prune request.' };
      }
      const { sessionId } = parsed.data;
      if (!sessionAuthorized(event, sessionId)) {
        return { ok: false, pruned: 0, error: 'Unauthorized session access.' };
      }
      const root = resolveSessionWorkspaceRoot(event.sender, sessionId);
      if (!root) {
        return { ok: false, pruned: 0, error: 'Session has no authorized repository root.' };
      }
      try {
        // Git writes one removal notice per pruned record to stderr.
        const { stderr } = await runGit(root, ['worktree', 'prune', '--verbose'], {
          ...process.env,
          LC_ALL: 'C',
        });
        const pruned = stderr
          .split('\n')
          .filter((line) => line.startsWith('Removing worktrees/')).length;
        return { ok: true, pruned };
      } catch (error) {
        return {
          ok: false,
          pruned: 0,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );
  // Merge a finished worktree branch back into its base. Refuses dirty or
  // diverged base checkouts instead of guessing; a conflicted merge is aborted.
  ipcMain.handle('oria-core-worktree:merge', async (event, input: unknown) => {
    const parsed = deleteSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: 'Invalid Oria Core worktree merge request.' };
    }
    if (!sessionAuthorized(event, parsed.data.sessionId)) {
      return { ok: false, error: 'Unauthorized session access.' };
    }
    return safe(async () => {
      const binding = (await getDefaultManagedWorktreeService().list()).find(
        (candidate) => candidate.id === parsed.data.bindingId
      );
      if (!binding) return { ok: false, error: 'Worktree binding was not found.' };
      const current = (
        await runGit(binding.repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
      ).stdout.trim();
      if (current === 'HEAD') {
        return { ok: false, error: 'Check out a branch in the base repository before merging.' };
      }
      if (binding.baseRef !== 'HEAD' && current !== binding.baseRef) {
        return {
          ok: false,
          error: `Check out ${binding.baseRef} in the base repository first (currently on ${current}).`,
        };
      }
      if ((await runGit(binding.repoRoot, ['status', '--porcelain'])).stdout.trim()) {
        return { ok: false, error: 'The base checkout has uncommitted changes.' };
      }
      try {
        await runGit(binding.repoRoot, ['merge', '--no-ff', '--no-edit', binding.branch]);
        return { ok: true };
      } catch (error) {
        await runGit(binding.repoRoot, ['merge', '--abort']).catch(() => undefined);
        return {
          ok: false,
          error:
            error instanceof Error
              ? `Merge failed and was aborted: ${error.message}`
              : 'Merge failed.',
        };
      }
    });
  });
  return () => {
    for (const channel of channels) ipcMain.removeHandler(channel);
  };
}
