# Platform Detect

## Responsibility

- Detect the host operating system (macOS, Windows, Linux), architecture (x64, arm64, ia32), and Linux distribution.
- Detect whether the host is running under Windows Subsystem for Linux (WSL).
- Check availability of key dependencies: Docker, Git, Node.js, Python.
- Provide installation suggestions (command and documentation URL) for missing dependencies.

## Non-Goals

- Does not install dependencies; it only reports what is missing and suggests how to install.
- Does not monitor dependency versions or detect outdated installations.
- Does not detect browser runtimes (Chrome, Chromium) or Playwright versions.
- Does not persist platform info; detection runs fresh on each call.

## Public Entry

- `service.ts`: `detectPlatform`, `checkDependency`, `suggestInstallations`, `PlatformInfo` type.
- `ipc.ts`: `registerPlatformDetectIpc` -- registers all IPC handlers.
- `index.ts`: re-exports all public symbols.

## IPC / Events

IPC handlers registered via `registerPlatformDetectIpc`:

- `platform-detect:info` -- return full `PlatformInfo` for the host system.
- `platform-detect:check-dependency` -- check if a named command is available and return its version.
- `platform-detect:suggest-installations` -- return install commands and URLs for a list of missing dependency names.

## Safety Boundary

- All command checks use `execFile` (not shell execution) with a 5-second timeout to prevent hangs.
- WSL detection reads the kernel release string only; no system modification is performed.
- Only well-known dependency names have install suggestions; unknown names are silently filtered out.

## Verification

- Call `platform-detect:info` on the host machine and verify OS, arch, and dependency flags are correct.
- Call `platform-detect:check-dependency` with `'git'` and verify it returns `{ installed: true, version: '...' }`.
- Call `platform-detect:suggest-installations` with `['docker', 'node']` and verify commands and URLs are returned.
- Run `npm run typecheck` to confirm type safety.

## Known Gaps

- WSL detection relies on `uname -r` containing "microsoft"; newer WSL versions or custom kernels may not match.
- Linux distro detection is minimal (uses `os.release()` kernel version); it does not read `/etc/os-release` for the distribution name.
- Python detection tries `python3` first, then falls back to `python`; on some systems both may be present with different versions.
- Install suggestions use macOS-centric commands (e.g., `brew install`) as defaults; platform-specific suggestions are not yet differentiated.
