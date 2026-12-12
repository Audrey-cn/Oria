# ADR-0004: Single-main instance and recoverable workspace authority

- Status: Accepted
- Date: 2026-07-30

## Context

NewCC stores database, MCP, automation, terminal, window-registry, and managed-worktree state in one
Electron user-data scope. Starting two main processes against that scope can duplicate IPC and
scheduler initialization or race persistent writes. Managed Worktree deletion also used one
`removing` receipt for two different facts: new readers were fenced, and Git deletion was safe to
replay. A crash could not distinguish those states precisely.

## Decision

### Primary-instance boundary

`electron/main.ts` acquires `app.requestSingleInstanceLock()` before importing any product IPC,
database, dev-server, scheduler, or window composition. A secondary process calls `app.quit()` and
performs no product initialization. The primary registers `second-instance` immediately; events that
arrive before the window module loads are coalesced and replayed after the restore handler is bound.

The primary restores a minimized main window, shows it, and focuses it. New windows are created only
when the previous main window no longer exists. NewCC never calls `releaseSingleInstanceLock`; the
Electron process owns the lock until normal exit or crash, including the complete shutdown-cleanup
period.

Dynamic imports intentionally enforce the startup boundary. Because they allow Rollup to move app
modules into `out/main/chunks`, preload and renderer assets resolve from `app.getAppPath()/out`
instead of a chunk-relative `__dirname`.

### Worktree removal protocol

The durable removal state is:

```text
fenced -> remove-authorized -> worktree-removed -> receipt deleted
   |              |
   |              +-> replay Git removal only after owner/path validation
   +-> recheck readers, Agent, and PTY activity before authorization
```

- `fenced` is saved before checking process-local readers, Agent runs, or PTYs. It prevents new
  workspace readers through the shared journal and process-local gate.
- Active work rolls the journal back before reopening the gate.
- `remove-authorized` is saved only after all active checks pass. It is the only live-path state from
  which Git removal may be attempted or replayed.
- `worktree-removed` records that filesystem/registry removal completed before the session row is
  deleted.
- Every recovery validates the session binding and canonical worktree root. A corrupt journal,
  mismatched or unowned binding, dirty worktree, unexpected Git common directory, or path outside the
  managed root fails closed.

Legacy `removing` receipts are read as `fenced`, forcing the stricter activity and ownership checks
before any removal authorization is written.

## Consequences

- One main process is authoritative for every user-data-scoped runtime and persistent store.
- Secondary launch becomes a focus request rather than a competing application initialization.
- Worktree deletion can resume after crashes without treating a fence as permission to delete.
- Main-process output is code-split, reducing the eager entry chunk while requiring runtime asset
  paths to remain independent of chunk location.
- A corrupt or inconsistent recovery state may require explicit user repair; automatic deletion is
  intentionally unavailable in that condition.

## Verification

- Unit contracts cover secondary zero-initialization, early focus replay, main-window restore,
  chunk-independent asset paths, all three removal stages, active rollback, authorization ordering,
  mismatched ownership, corrupt journals, and dirty/mismatched real Git worktrees.
- `npm run verify:primary-instance` launches two real Electron processes against one temporary
  user-data directory, verifies the secondary exits without adding a window, hard-kills the primary,
  and verifies a clean relaunch reacquires authority.
