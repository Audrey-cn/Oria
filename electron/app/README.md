# Electron App Shell

## Responsibility

- Own Electron application lifecycle orchestration.
- Create and track the main application window.
- Bind window-dependent services to the current main window.
- Register app-level lifecycle cleanup such as shortcuts and terminal shutdown.

## Non-Goals

- Does not register IPC handlers directly.
- Does not expose preload APIs.
- Does not implement feature/module business logic.

## Public Entry

- `index.ts`
- `bootstrapElectronApp`
- `createMainWindow`
- `getMainWindow`
- `restorePrimaryWindow`

## Internal Files

- `environment.ts`: renderer URLs and dev/prod mode flags.
- `instance-authority.ts`: pre-initialization single-instance lock and queued restore requests.
- `main-window.ts`: BrowserWindow creation, renderer loading, and service-window binding.
- `runtime-assets.ts`: chunk-independent preload and production renderer paths.
- `lifecycle.ts`: app ready/activate/will-quit/window-all-closed handling.

## Path Rules

Main-process dynamic imports may compile into `out/main/chunks`. Preload and production renderer paths
must therefore resolve from `app.getAppPath()/out`, never from a module-relative `__dirname`.

## Verification

- `npm run verify:primary-instance`
- `npm run typecheck`
- `npm run lint`
- `npm run build`
