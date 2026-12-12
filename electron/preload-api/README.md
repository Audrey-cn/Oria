# Preload API

## Responsibility

- Build the safe `window.electronAPI` object exposed through Electron `contextBridge`.
- Keep each renderer-facing capability in a focused file.
- Preserve browser-window and quick-window preload API shapes.

## Non-Goals

- Does not register `ipcMain` handlers.
- Does not execute application logic.
- Does not expose raw `ipcRenderer` to renderer code.

## Public Entry

- `index.ts`
- `createElectronApi`
- `createQuickApi`

## Type Contracts

- Renderer-facing request/event interfaces should be exported with stable names.
- The Electron project uses TypeScript composite builds, so anonymous exported API shapes can break declaration emit.
- Keep raw `ipcRenderer` types private; only expose safe request payloads, event payloads, and unsubscribe callbacks.

## Internal Files

- `core.ts`: app version, ping, quick-window toggle, quick message entry.
- `agent.ts`: agent message sending and stream/run events.
- `model-settings.ts`: provider settings and model list access.
- `store.ts`: legacy session/settings store facade.
- `tool.ts`: tool approval, canonical Run Mode sync, durable grant management, authority-provided risk metadata, visible capability list, and tool event subscriptions.
- `terminal.ts`: terminal lifecycle and output subscriptions.
- `plugins.ts`: plugin registry facade.
- `automations.ts`: automation registry facade.
- `change-tracker.ts`: file diff preview and single-file open/keep/revert facade.
- `database.ts`: session/message/project persistence facade.
- `filesystem.ts`: workspace and file operations.
- `helpers.ts`: shared event subscription helpers.

## Verification

- `cmd /c npm run -s build:electron`
- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`

## Run Event Notes

- Agent run events include `eventType`, `runId`, `stepId`, and `order`.
- Renderer progress UI should treat `stepId` as the merge key.
- Keep these fields optional on older renderer type surfaces only for backward compatibility; Electron emits them for new runs.

## Permission Policy Notes

- Renderer settings request one canonical mode through `window.electronAPI.tool.setRunMode` and commit only the matching versioned acknowledgement.
- Renderer code can read the current main-process profile through `window.electronAPI.tool.getRunMode`.
- Only the main window may list or revoke durable grants through `listPermissionGrants` and `revokePermissionGrant`.
- Renderer code can preview risk for non-mutating editors through `window.electronAPI.tool.classifyRisk`.
- Approval prompts should use main-process `risk`, `riskCategory`, and `riskReason` values instead of recomputing risk in the renderer.

## Capability Notes

- `window.electronAPI.tool.getCapabilities()` returns the main-process visible capability list.
- Plugin capabilities are manifest metadata only until a future execution adapter registers real tool handlers.
- Settings plugin UI can use this list to show what is visible to the tool registry without owning registry state itself.
