# WSL Path

## Responsibility

- Convert file paths between Windows (`C:\Users\...`) and WSL (`/mnt/c/Users...`) formats.
- Detect whether a given path is a WSL-style path (UNC `\\wsl$\` or `/mnt/` mount).
- Detect the default WSL distribution by running `wsl.exe -l -q` on Windows.

## Non-Goals

- Does not manage WSL instances, install distros, or execute commands inside WSL.
- Does not handle non-standard WSL mount points (custom `/etc/wsl.conf` mounts).
- Does not provide a terminal or shell integration; that lives in `terminal`.

## Public Entry

- `index.ts`: exports `registerWslPathIpc`, `isWslPath`, `windowsToWsl`, `wslToWindows`, `detectWslDistro`, `convertPath`.
- `service.ts`: all path conversion and detection logic.
- `ipc.ts`: `registerWslPathIpc()` — registers IPC handlers.

## IPC / Events

- `wsl-path:convert` — convert a path to WSL or Windows format.
- `wsl-path:detect-distro` — return the default WSL distribution name (Windows only).
- `wsl-path:is-wsl-path` — check whether a path matches WSL conventions.

## Safety Boundary

- `detectWslDistro` runs `wsl.exe -l -q` with a 5-second timeout and `windowsHide: true` to prevent a console window flash.
- Returns `null` on non-Windows platforms instead of attempting to run a Windows binary.
- Path conversion is pure string manipulation with no filesystem access.

## Verification

- `npm run typecheck`
- `npm run lint`
- Verify `windowsToWsl('C:\\Users\\test')` returns `/mnt/c/Users/test`.
- Verify `wslToWindows('/mnt/c/Users/test')` returns `C:\Users\test`.
- Verify `isWslPath('/mnt/c/foo')` returns `true` and `isWslPath('/home/user')` returns `false`.

## Known Gaps

- Only supports the default `/mnt/<drive>/` WSL mount convention; custom mount points in `/etc/wsl.conf` are not handled.
- `detectWslDistro` parses UTF-16LE output from `wsl.exe` which may include null bytes; the current regex-based trim handles this but is fragile.
- No support for WSL2 UNC paths beyond `\\wsl$\` detection.
