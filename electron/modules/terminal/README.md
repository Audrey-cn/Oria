# Terminal

## Responsibility

- Own interactive PTY lifecycle, cwd and dimensions through the `TerminalBackend` port.
- Validate renderer IPC payloads and bind every live PTY to an authoritative task session and
  canonical workspace root.
- Keep PTY ownership in the Electron main process, attach authorized renderer subscribers, broadcast
  one sequenced raw event stream to them, and finalize exit/kill exactly once.

## Module boundary

- `backend.ts`: runtime-agnostic PTY port used by the service and test doubles.
- `node-pty-backend.ts`: the only adapter that imports the native `node-pty` runtime.
- `service.ts`: session ownership and lifecycle; it does not inspect interactive input text.
- `ipc.ts`: runtime validation and Electron sender-to-owner binding.

## Reconnect contract

- `terminal:reconnect` accepts only an authoritative `taskSessionId`. Window Registry authorization
  runs before Workspace Authority resolves the canonical root; the service attaches only live PTYs
  whose task and root both match.
- Renderer reload and replacement of the same task's thread window are supported while the original
  Electron main process remains alive. A replacement renderer receives the same PTY ID and retained
  scrollback, and can continue writing to that PTY.
- Every data/exit event has a monotonically increasing per-PTY sequence. Main-process retention is
  bounded to 512 events and 256,000 UTF-16 code units by default. Eviction sets `truncated`; the
  renderer presents an explicit earlier-output-not-retained line and keeps at most 400 display lines.
- Destroying a renderer detaches that subscriber; it does not kill the PTY. Write, resize, rename and
  kill require the caller to be attached to that live PTY.
- App quit or main-process crash ends the native PTY. Relaunching the same profile does **not**
  resurrect its shell, PID or output. An authorized reconnect may return a bounded, non-live
  `exited` tombstone containing only task/root/cwd/name/shell metadata plus an explicit application
  restart notice; write/resize/kill still reject the old ID.
- Restart descriptors are task-owned and canonical-workspace-scoped. Legacy unowned rows are
  discarded, explicit kill/natural exit/task deletion removes the descriptor, and an explicit
  Restart/New terminal creates a different PTY identity. No shell is started automatically.

## Non-Goals

- Does not render xterm; that belongs to `src/widgets/terminal`.
- Does not execute agent-authored one-shot commands; those remain in `CommandExecutor`, including
  their approval and sandbox policy.
- Does not lexically filter user keystrokes. Interactive terminal input is explicitly user-controlled.

## Public Entry

- `index.ts`

## Verification

- `npx vitest run tests/unit/terminal-*.test.ts`
- `npm run typecheck`
- `npm run build`
- `npx playwright test tests/electron/terminal-reconnect.spec.ts --config playwright.electron.config.ts --workers=1`
- `npm run verify:electron` (same-main live reconnect and cross-app interrupted tombstone are
  distinct contracts; cross-task isolation is covered by the real thread-window spec)
