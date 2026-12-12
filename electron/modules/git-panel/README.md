# Git Panel

## Responsibility

- Own desktop-side Git panel IPC for local repository status, branches, staging, diffs, blame, commit, push, and worktree management.
- Reuse low-level worktree helpers from `change-tracker/git-client.ts`.
- Provide renderer-safe results for Git panel UI and worktree isolation controls.

## Non-Goals

- Does not own change review status; that belongs to `change-tracker`.
- Does not own Agent workspace policy; Agent Bridge Workspace Contract decides agent boundaries.
- Does not silently commit, push, or remove worktrees on behalf of the agent without an explicit IPC call.
- Does not manage remote authentication.

## Public Entry

- `service.ts`: `gitPanelService`
- `ipc.ts`: `registerGitPanelIpc`
- `index.ts`: public exports.

## IPC / Events

Preload API: `window.electronAPI.gitPanel`.

- `git-panel:get-status`
- `git-panel:get-summary`
- `git-panel:commit`
- `git-panel:blame`
- `git-panel:list-branches`
- `git-panel:create-branch`
- `git-panel:switch-branch`
- `git-panel:push`
- `git-panel:stage`
- `git-panel:unstage`
- `git-panel:apply-hunk-patch`
- `git-panel:get-diff`
- `git-panel:get-default-branch`
- `git-panel:list-worktrees`
- `git-panel:list-base-branches`
- `git-panel:scan-repos`
- `git-panel:revert`
- `git-panel:rev-parse`
- `git-panel:ship-info`
- `git-panel:pr-list`
- `git-panel:pr-inbox`
- `git-panel:create-pr`
- `git:list-worktrees`
- `git:add-worktree`
- `git:remove-worktree`

## Safety Boundary

- Git operations run through `git` CLI with `execFile`, not a shell string.
- `applyHunkPatch({ sessionId, patch, action })` accepts one regular text hunk for one file. The main process authorizes the session workspace, validates all patch paths and symlink ancestors, and pipes the patch to `git apply --cached --unidiff-zero` (stage) or `git apply --reverse --unidiff-zero` (revert). Binary, rename, mode-change, multi-file, and multi-hunk patches fail closed.
- `getDiff({ sessionId, staged?, filePath?, patch?: true })` reads exact index/worktree text patches, with literal file paths and external diff/textconv disabled; the default remains a stat summary. Patch paths stay repository-relative even for a nested session workspace.
- Worktree E2E tests use temporary repositories and must not mutate the main app repository.
- Remove-worktree requires the caller to pass the target path explicitly.

## Verification

- `npm run verify:mainline-capabilities`
- `npm run verify:electron`
- `npx vitest run tests/unit/git-client.test.ts`
- `npm run typecheck`
- `npm run check:boundaries`
- `npm run lint`

Focused E2E coverage:

- V-6 in `tools/verify-electron.mjs` creates a temporary Git repo, adds an isolated worktree, verifies it appears in `listWorktrees`, removes it, and verifies cleanup.

## Known Gaps

- Push/remote workflows are intentionally not part of the current Changes review UX.
- Worktree isolation execution policy is owned by Agent Bridge and Workspace Contract, not this module.
