# Sandbox

## Responsibility

- Provide process or container resource isolation after an execution has been authorized.
- Report structural facts such as sandbox level, Docker availability, and non-empty command/path inputs.
- Require and consume a verified, one-shot execution receipt before spawning a process.

## Non-Goals

- Does not decide whether a command, path, or tool is allowed.
- Does not infer user consent from sandbox configuration.
- Does not own workspace scope, Run Mode, durable grants, or approval prompts.

`NewCcPermissionEngine` is the sole policy authority. Its capability and consent decision happens
before this module receives an execution receipt. Sandbox checks describe whether an authorized
effect can be isolated; they are not a second permission gate.

## Public Entry

- `service.ts`: `sandboxService` configuration, structural validation, receipt-gated process spawn.
- `docker.ts`: Docker availability and container execution helpers.
- `types.ts`: resource-isolation configuration and structural result types.
- `ipc.ts`: configuration and capability inspection. Direct renderer container execution fails
  closed and directs callers through an approved tool.

## Execution Contract

`spawnIsolated` binds the requested command, arguments, working directory, and optional environment
to a permission fingerprint. It executes only when the main-process authorization verifier consumes
a matching terminal receipt. Receipts are opaque, one-shot, and cannot be replayed for another
effect.

The sandbox level controls isolation only:

- `off`: no additional process/container isolation.
- `process`: direct child process with timeout termination.
- `container`: container resource and network isolation when available.

Missing OS capability or container availability is reported as a structural fact. It cannot be
overridden by Run Mode or a user approval.

## Verification

- `npm run typecheck`
- `npx vitest run tests/unit/authorized-execution.test.ts tests/unit/sandbox-service.test.ts`
- `npx vitest run tests/unit/execution-policy-branding.test.ts`
