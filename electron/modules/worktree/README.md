# Managed worktrees

## Responsibility

Owns application-managed Git worktree bindings and task lifecycle coordination.
It creates isolated worktrees under `userData/managed-worktrees`, tracks their
Git/filesystem identity, and coordinates session ownership, startup leases,
deletion and recoverable cleanup for both database-backed and Hermes tasks.

## Non-Goals

Does not manage arbitrary user worktrees, expose renderer-controlled removal
paths/force flags, merge task branches, execute task agents, or provide automatic
retention cleanup. Ordinary task removal preserves its branch. Cleanup of a
failed generated creation has a separate guarded branch rollback path.

## Public Entry

This directory has no barrel. [`service.ts`](service.ts) exports
`ManagedWorktreeService`: `create`, `list`, `bindOwner`, `remove`,
`rollbackCreation`, `finalizeMissingRemoval`, `reconcile` and the bounded cached
`reconcileSnapshot`. Contracts and states are in [`types.ts`](types.ts).
[`default.ts`](default.ts) supplies the application singleton and managed root.

## Submodules

| Source                                                                                                           | Responsibility                                                                                              |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [`registry.ts`](registry.ts)                                                                                     | Validated `registry.json` bindings and optional Hermes durable owner/project identity.                      |
| [`task-coordinator.ts`](task-coordinator.ts), [`task-default.ts`](task-default.ts)                               | Database task creation claims, session persistence/finalization, deletion and record-cleanup recovery.      |
| [`oria-core-task-coordinator.ts`](oria-core-task-coordinator.ts), [`oria-core-default.ts`](oria-core-default.ts) | Canonical Hermes project resolution, managed session creation, durable owner binding and cleanup/reconcile. |
| [`task-gate.ts`](task-gate.ts)                                                                                   | Process-local read/removal leases shared with workspace startup.                                            |
| [`task-journal.ts`](task-journal.ts)                                                                             | Validated creation/removal receipts in `task-coordinator.json`.                                             |
| [`ipc.ts`](ipc.ts), [`oria-core-ipc.ts`](oria-core-ipc.ts)                                                       | Task-level renderer boundaries.                                                                             |

Database tasks use `beginCreate`, an exact persistence claim and `finalizeCreate`;
`abortCreate` removes an unclaimed worktree. Hermes creation resolves the project
in main, creates a branch using the configured prefix (default `oria/task-<suffix>`) from `HEAD`, creates a managed
session, then binds its profile/stored-session and project identities. Failed
compensation retains recovery information where available.

## IPC / Events

`registerWorktreeIpc` registers `worktree-task:` invokes `begin-create`,
`finalize-create`, `abort-create`, `delete`, `retry-cleanup` and `reconcile`.
`registerOriaCoreWorktreeIpc` registers `oria-core-worktree:` invokes `create`,
`delete`, `retry-cleanup`, `reconcile` and `list-all`, and returns a disposer.
The preload namespace is `electronAPI.worktree`, with a nested `hermes` adapter
in [`preload-api/worktree.ts`](../../preload-api/worktree.ts). There are no
module-owned push events.

Creation/abort/reconcile and the Hermes full listing require a main window;
finalize/delete/retry require session authorization. Hermes owner IDs come from
`event.sender.id`; durable owners are resolved through the Hermes service.
The Hermes registration is composed and disposed by
[`oria-engine/ipc.ts`](../oria-engine/ipc.ts).

## Safety Boundary

Git runs through `execFile` with argument arrays, bounded output and timeout.
Creation validates the repository root, branch and commit base, generates the
managed location, then verifies canonical containment and Git common-directory
identity. Removal accepts a binding UUID and rechecks the exact generated path,
repository/common directory and clean status. Main worktrees, external paths,
symlink bindings and dirty worktrees are rejected. Normal removal does not use
Git's force flag. `rollbackCreation` only considers generated `codex/` branches
and deletes a branch ref only if it still points to the recorded head.

Task deletion persists `fenced`, then `remove-authorized`, then
`worktree-removed` receipts around the side effect. The shared gate blocks new
startup readers, and usage checks reject active agents/session trees or
terminals. Session deletion follows worktree removal; partial cleanup keeps a
receipt for retry. Missing-path finalization checks exact binding/path identity
instead of treating any absent directory as successful authorized removal.

Reconcile reports ready, dirty, missing, orphaned or removing resources and
preserves uncertain ownership/creation evidence. Hermes reconciliation can
complete an already authorized missing removal and durable-session cleanup;
unowned or mismatched creations remain explicit recovery states. `list` reads
the registry, while `reconcile` refreshes Git/filesystem facts. The gate and
operation queues are process-local; durable recovery is carried by the files.

## Verification

From the repository root:

```sh
npx vitest run tests/unit/worktree-service.test.ts tests/unit/worktree-task-coordinator.test.ts tests/unit/worktree-task-gate.test.ts tests/unit/worktree-task-journal.test.ts tests/unit/worktree-task-ipc.test.ts tests/unit/worktree-ipc.test.ts tests/unit/oria-core-worktree-task-coordinator.test.ts tests/unit/oria-core-worktree-ipc.test.ts tests/unit/oria-core-worktree-default.test.ts
```

Service tests use temporary Git repositories; coordinator/IPC tests cover claims,
fences, owner checks, restart receipts and partial cleanup. The desktop path is
covered separately by `tests/electron/oria-core-project-worktree-actions.spec.ts`;
unit tests do not replace packaged Electron verification.
