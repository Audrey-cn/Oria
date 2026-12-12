# Change Tracker

## Responsibility

- Capture file changes before and after Agent runs.
- Provide changed file summaries and single-file diff/preview data.
- Open changed files through the desktop shell.
- Keep or revert single-file changes when the operation can be performed safely.

## Non-Goals

- Does not render diff UI.
- Does not provide multi-file batch accept/revert yet.
- Does not revert non-Git filesystem snapshots because there is no persisted baseline copy yet.

## Public Entry

- `index.ts`

## File Actions

- `openFile`: opens a file inside the selected workspace through Electron `shell.openPath`.
- `acceptFile`: marks the change as kept. This is currently a no-op because file changes already exist in the workspace.
- `revertFile`: uses Git to restore tracked changes, or removes untracked files. It refuses paths outside the selected workspace.

## Verification

- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s build`
