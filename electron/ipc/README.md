# IPC Registry

## Responsibility

- Register all main-process IPC handlers from one stable entry.
- Keep base app IPC separate from feature/module IPC.
- Make `main.ts` responsible for lifecycle only, not individual channel wiring.

## Non-Goals

- Does not define renderer preload APIs.
- Does not implement module business logic.
- Does not own BrowserWindow lifecycle.

## Public Entry

- `index.ts`
- `registerIpcHandlers`

## Internal Files

- `app.ipc.ts`: ping, app version, quick message, quick-window toggle.
- `database.ipc.ts`: session/message/project persistence handlers.
- `filesystem.ipc.ts`: workspace and file operation handlers.

## Verification

- `cmd /c npm run -s build:electron`
- `cmd /c npm run -s typecheck`
- `cmd /c npm run -s lint`
