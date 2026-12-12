# Desktop Bridge

## Responsibility

- Provide renderer-friendly runtime status from the Electron preload API.
- Hide optional Electron API checks from feature modules.
- Keep renderer modules safe in browser preview mode.

## Non-Goals

- Does not define preload APIs.
- Does not register Electron IPC handlers.
- Does not own app window lifecycle.

## Public Entry

- `index.ts`
- `useDesktopRuntime`
- `DesktopRuntime`

## Dependencies

- `window.electronAPI` from `src/vite-env.d.ts`.
- Runtime API is assembled in `electron/preload-api`.

## Usage

```ts
import { useDesktopRuntime } from '../desktop-bridge';

const runtime = useDesktopRuntime();
```

## Verification

- `npm.cmd run typecheck`
- `npm.cmd run check:boundaries`
- `npm.cmd run build`
