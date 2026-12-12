# Workspace authority

## Responsibility

Resolves a persisted database session to its authoritative project workspace,
including managed worktree bindings and inherited subagent workspaces. Provides
a startup read lease so managed-worktree deletion cannot race a caller starting
work against the resolved workspace.

## Non-Goals

Does not register IPC, choose a workspace from renderer paths, create/delete
worktrees, authorize renderer windows, or own Hermes runtime session cwd
resolution. Hermes workspace bindings and filesystem path confinement use
separate adapters.

## Public Entry

This directory has no barrel. [`service.ts`](service.ts) exports
`SessionWorkspaceAuthority`, its injected store/options, `ResolvedSessionWorkspace`
and `SessionWorkspaceStartupLease`. `resolve(sessionId)` returns a project or
projectless result; `acquireStartupLease(sessionId)` additionally acquires the
managed binding's `WorktreeTaskGate` read lease. Callers release it in `finally`.

[`default.ts`](default.ts) lazily composes the authority with `databaseService`,
`ManagedWorktreeService.reconcileSnapshot`, the shared task gate and durable
removal receipts from `task-coordinator.json`.
[`agent-request.ts`](agent-request.ts) exports
`authoritySessionIdForAgentRequest`, `applyResolvedWorkspaceToAgentRequest` and
`applyAuthoritativeWorkspaceToAgentRequest`: side chat uses its parent session,
the resolved root replaces renderer `projectContext.rootPath`, and projectless
resolution removes project context.

## IPC / Events

This is an internal service with no registered channels or push events.
[`agent-bridge/service.ts`](../agent-bridge/service.ts) uses startup leases before
dispatch. Terminal and change-tracker adapters use the authority for database
sessions when their runtime-specific workspace paths do not apply.
[`filesystem.ipc.ts`](../../ipc/filesystem.ipc.ts) accepts a session ID for
`filesystem:activate-session-workspace`, authorizes the sender, resolves in main
and projects the root into the per-window workspace registry.

## Safety Boundary

Unknown sessions fail. Projectless sessions cannot retain a root or worktree
binding. Project workspaces require a persisted root that resolves to the
persisted project. Managed bindings must exist, be ready or dirty, match both
the project's canonical repository and the session's canonical worktree root,
and have no active durable removal receipt.

Subagents without their own binding walk persisted parents to a root task,
requiring matching project and canonical root at every step. Cycle detection
and a depth bound reject invalid ancestry. The inherited binding does not give
the child ownership of the root task. Startup leases check the process-local
removal gate and recheck durable removal state after acquiring the read lease;
resolution alone does not reserve the workspace.

This authority establishes workspace identity, not permission for an arbitrary
window to use a session or permission for a target path within that workspace.
Those checks remain with IPC and filesystem/execution adapters.

## Verification

From the repository root:

```sh
npx vitest run tests/unit/active-workspace-authority.test.ts tests/unit/agent-workspace-authority.test.ts tests/unit/filesystem-session-workspace.test.ts tests/unit/terminal-ipc-security.test.ts tests/unit/change-tracker-ipc-workspace-security.test.ts
```

These cover persisted-root matching, inherited ancestry, removal/startup races,
renderer-context replacement and caller authorization. They do not validate
every live Hermes runtime workspace path.
