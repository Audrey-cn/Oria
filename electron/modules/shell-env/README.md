# Shell Env

## Responsibility

- Detect the user's login shell environment (PATH, HOME, LANG, NODE_PATH, etc.) by spawning a login shell and capturing `env` output.
- Load `~/.env` dotenv files and merge them with the shell environment.
- Apply merged environment variables to `process.env` so spawned terminal and tool processes inherit the correct PATH and toolchain paths.
- Cache the resolved environment after first load to avoid repeated shell spawns.

## Non-Goals

- Does not manage or persist environment changes made during a session.
- Does not provide an IPC interface; environment loading is called directly by the main process at startup.
- Does not parse `.zshrc`, `.bashrc`, or other shell rc files beyond what the login shell naturally sources.
- Does not handle Windows-specific environment beyond `COMSPEC` detection.

## Public Entry

- `service.ts`: `preloadShellEnvironment()` — async function that resolves and caches the merged env; `getPreloadedShellEnv()` — returns the cached env or null.

## IPC / Events

None. This module is consumed internally by the main process only.

## Safety Boundary

- Environment variable names are validated against `/^[A-Za-z_][A-Za-z0-9_]*$/` to reject malformed keys.
- Shell capture has an independent 3-second deadline that kills the child and closes its pipes without waiting for the exec callback; failures use the inherited process environment.
- PATH merging prepends the shell-discovered PATH rather than replacing it, so Electron's own PATH is preserved.
- Important keys (`PATH`, `HOME`, `NODE_PATH`, `JAVA_HOME`, `DOCKER_HOST`, etc.) are selectively applied; arbitrary env vars do not overwrite `process.env`.

## Verification

- `npm run typecheck`
- `npm run lint`
- Verify `process.env.PATH` includes paths from the user's shell after `preloadShellEnvironment()` resolves.

## Known Gaps

- macOS/Linux only in practice; Windows uses `cmd.exe /c set` which does not source login profiles.
- `.env` file is only loaded from `~/.env`; project-local `.env` files are not read.
- A timed-out login profile cannot contribute shell variables; inherited process variables remain available.
