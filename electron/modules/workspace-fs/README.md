# Workspace filesystem roots

## Responsibility

Maintains main-process filesystem capabilities per Electron `WebContents`:
an active workspace root and session-specific roots. Resolves requested paths
against these roots and rejects canonical paths that escape them, including
paths reached through external symlinks.

## Non-Goals

Does not register IPC, persist project/session identity, read or mutate files,
implement execution-policy approval, or replace the session/worktree authority.
Binding a root is a trusted caller action; this registry does not independently
verify a binding's project or session ownership.

## Public Entry

[`root-registry.ts`](root-registry.ts) is the only source entry. It exports
`bindSessionWorkspaceRoot`, `bindActiveWorkspaceRoot`, `clearActiveWorkspaceRoot`,
`unbindSessionWorkspaceRoot`, `releaseWorkspaceRoots` and
`resolveSessionWorkspaceRoot`, plus the active/session path validators.

State lives in a `WeakMap<WebContents, ...>` and is not restored across process
restart. Binding requires an absolute path to a real directory and stores its
canonical root. Session binding also makes that session/root active. Clearing
the active root preserves other session bindings; releasing a sender drops all
its bindings.

## IPC / Events

There are no module-owned channels or events. Adapters in
[`filesystem.ipc.ts`](../../ipc/filesystem.ipc.ts) establish/clear active roots
through native workspace selection and authorized session activation.
[`oria-engine/ipc.ts`](../oria-engine/ipc.ts) binds session roots and
releases them on session/window lifecycle changes. Filesystem, app open/reveal,
binary-read, terminal, git-panel and change-tracker handlers consume these
helpers rather than accepting renderer roots as authority.

## Safety Boundary

`validateActiveWorkspacePath` and `validateSessionWorkspacePath` resolve through
the nearest existing ancestor, allowing a missing child only when its canonical
path remains inside the root. Session validation prefers the sender's bound
root and otherwise awaits `resolveOriaCoreSessionCwd`, which owns the runtime
session lookup. These helpers return canonical paths or `null`; they do not
perform the filesystem operation.

`validateActiveWorkspaceDeletePath` validates both parent and target. For an
allowed symlink leaf it returns the link path so deletion affects the link;
external leaf targets and escaping parent links are denied.

`validateSessionAccessiblePathDetailed` additionally permits paths recorded as
tool-written by the Hermes runtime for that session, after the workspace check.
Before consulting that allowlist it checks the sender's session authorization,
and preserves `allowed`, `missing` and `denied` outcomes. The simpler wrapper
returns an allowed path or `null`. This exception supports session products,
not arbitrary renderer-supplied allow flags. Window authorization and safe use
of a validated path remain caller responsibilities; validation is not an open
file handle or an atomic filesystem operation.

## Verification

From the repository root:

```sh
npx vitest run tests/unit/filesystem-session-workspace.test.ts tests/unit/filesystem-attachment-ipc.test.ts tests/unit/session-tool-written-paths.test.ts tests/unit/binary-read.test.ts tests/unit/filesystem-trash-rename.test.ts
```

These cover per-window scoping, activation, symlink and missing-path behavior,
tool-written path ownership and downstream read/delete/rename boundaries.
