import { ipcMain, type WebContents } from 'electron';
import { INVOKE_CHANNELS } from '../../shared/ipc-channels';
import { z } from 'zod';
import { gitPanelService } from './service';
import {
  SessionWorkspaceAccessError,
  withAuthorizedSessionWorkspace,
  type SessionWorkspaceIpcEvent,
} from '../change-tracker/ipc-workspace';
import { windowRegistryService } from '../window-registry';
import { resolveSessionWorkspaceRoot } from '../workspace-fs/root-registry';
import { resolveOriaCoreSessionCwd } from '../oria-engine/session-cwd-resolver';
import { HUNK_PATCH_ACTIONS, MAX_HUNK_PATCH_LENGTH } from './hunk-patch';

type InvokeChannelName = keyof typeof INVOKE_CHANNELS;

const sessionId = z.string().trim().min(1).max(128);
const optionalName = z.string().trim().min(1).max(256).optional();
const baseSchema = z.object({ sessionId }).strict();
const commitSchema = z
  .object({
    sessionId,
    message: z.string().trim().min(1).max(10_000),
    amend: z.boolean().optional(),
  })
  .strict();
const stashDropSchema = baseSchema.extend({ ref: z.string().max(128).optional() });
const blameSchema = z.object({ sessionId, filePath: z.string().trim().min(1).max(4_096) }).strict();
const branchSchema = z
  .object({ sessionId, branchName: z.string().trim().min(1).max(256) })
  .strict();
const pushSchema = z.object({ sessionId, remote: optionalName, branch: optionalName }).strict();
const revertSchema = z
  .object({
    sessionId,
    filePath: z.string().min(1).max(4_096).nullable().optional(),
  })
  .strict();
const revParseSchema = z
  .object({
    sessionId,
    ref: z.string().trim().min(1).max(4_096).optional(),
  })
  .strict();
const prListSchema = z
  .object({
    sessionId,
    branches: z.array(z.string().max(4_096)).max(300).optional(),
    numbers: z.array(z.number().int().positive()).max(300).optional(),
  })
  .strict();
const prInboxSchema = z
  .object({
    // sessionId is optional: pr-inbox is a user-wide GitHub query, not
    // workspace-bound. Main windows are always authorized regardless; thread
    // windows must still present a matching sessionId.
    sessionId: sessionId.optional(),
    view: z.enum(['all', 'reviewing', 'authored']),
    state: z.enum(['ALL', 'OPEN', 'MERGED', 'CLOSED']).optional(),
    repo: z.string().trim().min(1).max(256).optional(),
    query: z.string().trim().max(512).optional(),
    after: z
      .partialRecord(
        z.enum(['userReviewRequested', 'teamReviewRequested', 'reviewed', 'authored', 'results']),
        z.string().trim().min(1).max(512)
      )
      .optional(),
  })
  .strict();
const createPrSchema = z
  .object({
    sessionId,
    title: z.string().trim().min(1).max(256).optional(),
    body: z.string().trim().min(1).max(50_000).optional(),
    draft: z.boolean().optional(),
  })
  .strict();
const pathsSchema = z
  .object({
    sessionId,
    filePaths: z.array(z.string().min(1).max(4_096)).max(10_000).optional(),
  })
  .strict();
const diffSchema = z
  .object({
    sessionId,
    staged: z.boolean().optional(),
    filePath: z.string().min(1).max(4096).optional(),
    patch: z.boolean().optional(),
  })
  .strict();
const hunkPatchSchema = z
  .object({
    sessionId,
    patch: z.string().min(1).max(MAX_HUNK_PATCH_LENGTH),
    action: z.enum(HUNK_PATCH_ACTIONS),
  })
  .strict();
const scanReposSchema = z
  .object({
    sessionId,
    roots: z.array(z.string().max(4_096)).max(1_000).optional(),
    options: z
      .object({
        maxDepth: z.number().int().min(0).max(20).optional(),
        enabled: z.boolean().optional(),
        excludePaths: z.array(z.string().max(4_096)).max(1_000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

function failure(
  code: 'git_panel_access_denied' | 'git_panel_invalid_request' | 'git_panel_operation_failed',
  error: unknown
) {
  return {
    ok: false as const,
    code,
    error: error instanceof Error ? error.message : String(error),
  };
}

async function withAuthorizedGitWorkspace<T>(
  event: SessionWorkspaceIpcEvent,
  sessionId: string,
  operation: (workspaceRoot: string) => Promise<T>
): Promise<T> {
  const sender = event.sender;
  if (
    sender?.isDestroyed?.() === true ||
    typeof sender?.id !== 'number' ||
    !windowRegistryService.isSessionAuthorized(sender.id, sessionId)
  ) {
    throw new SessionWorkspaceAccessError('Unauthorized session access.');
  }

  // Hermes project sessions are owned by the runtime rather than the legacy
  // session database. Activating one binds its canonical, owner-scoped root
  // to this exact WebContents; use that authority before the database lease.
  const boundRoot = resolveSessionWorkspaceRoot(sender as WebContents, sessionId);
  if (boundRoot) return operation(boundRoot);

  // Oria Core projectless（最近分区）会话有意不绑定 workspace root，但运行时持其
  // 会话 cwd：在 legacy 数据库 lease 之前退回询问（只解析不绑定，契约
  // docs/codex-alignment/2026-08-25-summary-popup-subagents-projectless.md §3）。
  const oriaCoreCwd = await resolveOriaCoreSessionCwd(sender as WebContents, sessionId);
  if (oriaCoreCwd) return operation(oriaCoreCwd);

  return withAuthorizedSessionWorkspace(event, sessionId, operation);
}

function registerAuthorized<TSchema extends z.ZodTypeAny>(
  channel: string,
  schema: TSchema,
  operation: (workspaceRoot: string, request: z.infer<TSchema>) => Promise<unknown>,
  failureFields?: Record<string, unknown>
): void {
  ipcMain.handle(channel, async (event: SessionWorkspaceIpcEvent, request: unknown) => {
    const parsed = schema.safeParse(request);
    if (!parsed.success) {
      return {
        ...failureFields,
        ...failure('git_panel_invalid_request', new Error('Invalid Git panel request.')),
      };
    }
    try {
      const data = parsed.data as z.infer<TSchema> & { sessionId: string };
      return await withAuthorizedGitWorkspace(event, data.sessionId, (root) =>
        operation(root, data)
      );
    } catch (error) {
      return {
        ...failureFields,
        ...failure(
          error instanceof SessionWorkspaceAccessError
            ? 'git_panel_access_denied'
            : 'git_panel_operation_failed',
          error
        ),
      };
    }
  });
}

export function registerGitPanelIpc(): void {
  registerAuthorized('git-panel:get-summary' satisfies InvokeChannelName, baseSchema, (root) =>
    gitPanelService.getSummary(root)
  );
  registerAuthorized(
    'git-panel:get-status' satisfies InvokeChannelName,
    baseSchema.extend({ includeRecent: z.boolean().optional() }),
    (root, request) =>
      request.includeRecent
        ? gitPanelService.getStatus(root, true)
        : gitPanelService.getStatus(root)
  );
  registerAuthorized(
    'git-panel:commit' satisfies InvokeChannelName,
    commitSchema,
    (root, request) => gitPanelService.commit(root, request.message, request.amend)
  );
  // Internal-only channel: deliberately not in the registry. The registry is
  // preload-surface scoped (preload-api-contract.test.ts §8 enforces every
  // INVOKE_CHANNELS entry has a preload caller; §5 allowlists this one).
  registerAuthorized('git-panel:blame', blameSchema, (root, request) =>
    gitPanelService.blame(root, request.filePath)
  );
  registerAuthorized('git-panel:list-branches' satisfies InvokeChannelName, baseSchema, (root) =>
    gitPanelService.listBranches(root)
  );
  registerAuthorized(
    'git-panel:create-branch' satisfies InvokeChannelName,
    branchSchema,
    (root, request) => gitPanelService.createBranch(root, request.branchName)
  );
  registerAuthorized(
    'git-panel:switch-branch' satisfies InvokeChannelName,
    branchSchema,
    (root, request) => gitPanelService.switchBranch(root, request.branchName)
  );
  registerAuthorized('git-panel:push' satisfies InvokeChannelName, pushSchema, (root, request) =>
    gitPanelService.push(root, request.remote, request.branch)
  );
  registerAuthorized('git-panel:pull' satisfies InvokeChannelName, baseSchema, (root) =>
    gitPanelService.pull(root)
  );
  registerAuthorized('git-panel:fetch' satisfies InvokeChannelName, baseSchema, (root) =>
    gitPanelService.fetch(root)
  );
  registerAuthorized('git-panel:stash-push' satisfies InvokeChannelName, baseSchema, (root) =>
    gitPanelService.stashPush(root)
  );
  registerAuthorized('git-panel:stash-pop' satisfies InvokeChannelName, baseSchema, (root) =>
    gitPanelService.stashPop(root)
  );
  registerAuthorized(
    'git-panel:stash-list',
    baseSchema,
    (root) => gitPanelService.stashList(root),
    { entries: [] }
  );
  registerAuthorized('git-panel:stash-drop', stashDropSchema, (root, request) =>
    gitPanelService.stashDrop(root, request.ref)
  );
  registerAuthorized('git-panel:stage' satisfies InvokeChannelName, pathsSchema, (root, request) =>
    gitPanelService.stage(root, request.filePaths)
  );
  registerAuthorized(
    'git-panel:unstage' satisfies InvokeChannelName,
    pathsSchema,
    (root, request) => gitPanelService.unstage(root, request.filePaths)
  );
  registerAuthorized(
    'git-panel:apply-hunk-patch' satisfies InvokeChannelName,
    hunkPatchSchema,
    (root, request) => gitPanelService.applyHunkPatch(root, request.patch, request.action)
  );
  registerAuthorized(
    'git-panel:get-diff' satisfies InvokeChannelName,
    diffSchema,
    (root, request) =>
      gitPanelService.getDiff(root, request.staged, request.filePath, request.patch)
  );
  registerAuthorized(
    'git-panel:get-default-branch' satisfies InvokeChannelName,
    baseSchema,
    (root) => gitPanelService.getDefaultBranch(root)
  );
  registerAuthorized('git-panel:list-worktrees' satisfies InvokeChannelName, baseSchema, (root) =>
    gitPanelService.listWorktrees(root)
  );
  registerAuthorized(
    'git-panel:list-base-branches' satisfies InvokeChannelName,
    baseSchema,
    (root) => gitPanelService.listBaseBranches(root)
  );
  registerAuthorized(
    'git-panel:revert' satisfies InvokeChannelName,
    revertSchema,
    (root, request) => gitPanelService.revert(root, request.filePath ?? null)
  );
  registerAuthorized(
    'git-panel:rev-parse' satisfies InvokeChannelName,
    revParseSchema,
    (root, request) => gitPanelService.revParse(root, request.ref)
  );
  registerAuthorized('git-panel:ship-info' satisfies InvokeChannelName, baseSchema, (root) =>
    gitPanelService.shipInfo(root)
  );
  registerAuthorized(
    'git-panel:pr-list' satisfies InvokeChannelName,
    prListSchema,
    (root, request) => gitPanelService.prList(root, request.branches, request.numbers)
  );
  registerAuthorized(
    'git-panel:create-pr' satisfies InvokeChannelName,
    createPrSchema,
    (root, request) => gitPanelService.createPr(root, request.title, request.body, request.draft)
  );
  // F-gap PR inbox (campaign 2026-08-24-pr-plugins) is user-wide GitHub state,
  // not workspace-bound: same session-authorization model as scan-repos, no
  // workspace lease.
  ipcMain.handle(
    'git-panel:pr-inbox' satisfies InvokeChannelName,
    async (event: SessionWorkspaceIpcEvent, request: unknown) => {
      const parsed = prInboxSchema.safeParse(request);
      if (!parsed.success) {
        return failure('git_panel_invalid_request', new Error('Invalid Git panel request.'));
      }
      const data = parsed.data as z.infer<typeof prInboxSchema>;
      // pr-inbox is user-wide: main windows are always authorized; thread
      // windows must present a matching sessionId.
      if (
        event?.sender?.isDestroyed?.() === true ||
        typeof event?.sender?.id !== 'number' ||
        !windowRegistryService.isSessionAuthorized(event.sender.id, data.sessionId ?? '')
      ) {
        return failure('git_panel_access_denied', new Error('Unauthorized session access.'));
      }
      try {
        return await gitPanelService.prInbox({
          view: data.view,
          state: data.state,
          repo: data.repo,
          query: data.query,
          after: data.after,
        });
      } catch (error) {
        return failure('git_panel_operation_failed', error);
      }
    }
  );
  // F25 scan-repos is the one gitPanel surface that is not workspace-bound: it
  // scans the renderer-supplied configured roots (home directory by default).
  // Authorization is still session-scoped, but no workspace lease is required.
  ipcMain.handle(
    'git-panel:scan-repos' satisfies InvokeChannelName,
    async (event: SessionWorkspaceIpcEvent, request: unknown) => {
      const parsed = scanReposSchema.safeParse(request);
      if (!parsed.success) {
        return failure('git_panel_invalid_request', new Error('Invalid Git panel request.'));
      }
      const data = parsed.data as z.infer<typeof scanReposSchema> & { sessionId: string };
      if (
        event?.sender?.isDestroyed?.() === true ||
        typeof event?.sender?.id !== 'number' ||
        !windowRegistryService.isSessionAuthorized(event.sender.id, data.sessionId)
      ) {
        return failure('git_panel_access_denied', new Error('Unauthorized session access.'));
      }
      try {
        return await gitPanelService.scanRepos(data.roots ?? [], data.options);
      } catch (error) {
        return failure('git_panel_operation_failed', error);
      }
    }
  );
}
