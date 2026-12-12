# Command Executor

## Responsibility

- Own managed OS process execution for commands that need streaming output, cancellation, timeout, and process tracking.
- Enforce concurrent process limits, default timeout, blocked command patterns, sandbox cwd override, and active Workspace Contract.
- Broadcast command start/output/complete events to subscribed Electron windows.
- Provide cancellation by execution id, including process-group termination on Unix-like systems.

## Non-Goals

- Does not classify tool risk; Tool Registry owns risk classification and approval.
- Does not decide agent workspace boundaries; it consumes Workspace Contract decisions.
- Does not provide an unrestricted shell for renderer code.
- Does not persist command history long term.

## Public Entry

- `service.ts`: `commandExecutorService`, `CommandExecution`, `CommandExecutorConfig`, `CommandExecutionCallbacks`.
- `ipc.ts`: command executor IPC registration.
- `index.ts`: public exports.

## IPC / Events

Preload API: `window.electronAPI.commandExecutor`.

Common channels include:

- reject renderer command execution
- cancel command
- read active/completed execution state
- subscribe to command output and completion events

Renderer event names emitted by the service include:

- `command-executor:on-start`
- `command-executor:on-output`
- `command-executor:on-complete`

## Safety Boundary

- Renderer IPC cannot start commands or change executor configuration; `execute` and `updateConfig` return explicit rejection responses.
- Commands are still shell commands internally (`/bin/sh -c` or `cmd.exe /c`) and therefore must only be reached through approved flows.
- Tool Registry plugin runner uses stricter `safe-command` parsing for plugin tools; do not replace that path with raw Command Executor execution.
- Active Workspace Contract can block command execution based on cwd/tool policy.
- Default blocked commands cover obvious destructive patterns but are not a replacement for approval.

## Verification

- `npm run verify:electron`
- `npx vitest run tests/unit/command-executor-workspace-contract.test.ts tests/unit/agent-kernel-runtime.test.ts`
- `npm run typecheck`
- `npm run check:boundaries`
- `npm run lint`

## Known Gaps

- Long-term command history belongs in a future audit/history feature, not this service.
- If new callers need shell execution, they must document why Tool Registry approval is still enforced.
