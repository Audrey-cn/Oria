# Oria Core runtime

## Responsibility

Owns the Electron main-process integration with the pinned Oria Core runtime:
gateway and REST sidecar lifecycle, validated RPC/REST adapters, profile and
project bindings, owner-scoped sessions, history and semantic archives, turn
queues, approvals and interactive requests. Projects runtime facts and events
to the desktop without changing the upstream wire contracts.

## Non-Goals

Does not render chat or Settings UI, implement another model execution engine,
or treat renderer-provided session identities and paths as authorization.
The pinned source and approved localizations live under `runtime/`; this module
adapts their contracts rather than maintaining an independent runtime protocol.

## Public Entry

`index.ts` is the module barrel for service, IPC, transport, supervisor,
instance, manifest and history-import exports. `service.ts` preserves
`createOriaCoreRuntimeService` and `createInvalidOriaCoreRuntimeService`;
`service-types.ts` defines the runtime ports and public service contracts.
`ipc.ts` preserves `ORIA_CORE_RUNTIME_CHANNELS`, `registerOriaCoreRuntimeIpc` and
`registerOriaCoreRuntimeAuthorityIpc`.

`supervisor.ts` owns gateway processes, readiness, restart and crash reporting.
`json-rpc-client.ts`, `protocol.ts`, `rest-client.ts` and `rest-sidecar.ts` own
transport and wire parsing. `initialization-gate.ts` guards service calls while
initialization or maintenance is incomplete; `initialization-ipc.ts` exposes
the separate main-window initialization boundary.

## Submodules

`service.ts` composes typed domain factories while retaining session lifecycle,
shared owner/session maps, gateway event routing, profile handoff orchestration,
and interactive request handling. Factories receive the same instance-local
maps and callbacks; archive calls back into the composed service through a
deferred accessor.

| Service submodule                | Responsibility                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `service-models.ts`              | Model selection, provider credentials/authentication, custom providers, profile model copy and session model repair. |
| `service-profiles.ts`            | Profiles, serialized profile mutations, messaging/pairing and project catalog/path bindings.                         |
| `service-archives.ts`            | Archive state, session metadata/export/deletion, semantic search and archive continuation.                           |
| `service-history.ts`             | History pages, anchored history and timelines.                                                                       |
| `service-turn-controls.ts`       | Goals, permission modes and revision-checked turn queues.                                                            |
| `service-capability-hubs.ts`     | Skills, cron, MCP, memory, webhooks, dashboard plugins, toolsets, workspace file listing and configuration adapters. |
| `service-rest.ts`                | Lazy, injected REST endpoint resolution shared by history and capability services.                                   |
| `service-session-targets.ts`     | Durable target type, listed-session identity resolution and turn-queue owner assertion.                              |
| `service-handoff-attachments.ts` | Handoff attachment identity, size and content verification plus serialization.                                       |
| `service-unavailable.ts`         | Invalid-runtime fallback with the same public service surface.                                                       |

`ipc.ts` retains registration/disposal, renderer ownership tracking, session and
workspace handlers, turn/approval handlers, event subscriptions and compatibility
bridge setup. Domain registrars receive the gated service and shared sender or
session authorization callbacks.

| IPC submodule              | Responsibility                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `ipc-schemas.ts`           | Input schemas, schema error mapping and shared main-window validation; re-exported by `ipc.ts`. |
| `ipc-model-handlers.ts`    | Model and provider handlers.                                                                    |
| `ipc-profile-handlers.ts`  | Profile, messaging/pairing and native profile import/export dialogs.                            |
| `ipc-archive-handlers.ts`  | Session archives, semantic archive operations and native conversation export dialogs.           |
| `ipc-hub-handlers.ts`      | Capability hub, dashboard, environment variable, skill, cron, MCP, memory and webhook handlers. |
| `ipc-settings-handlers.ts` | Terminal backend, toolset, runtime configuration and starmap handlers.                          |

## IPC / Events

The renderer uses `electronAPI.oriaCore`, implemented in
`electron/preload-api/oria-engine.ts`. `ORIA_CORE_RUNTIME_CHANNELS` contains
the invoke channels and the `oria-engine:event` / `oria-engine:status`
push channels. The names are checked against `electron/shared/ipc-channels.ts`.
Authority registration is separate from runtime handler registration.

Registrations remain direct `ipcMain.handle(...)` calls so
`tools/verify-ipc-contracts.mjs` can discover every channel statically. The
repository-wide contract check reports counts from the current implementation.
Registration returns a disposer that removes handlers, unsubscribes events,
and releases owner/session workspace resources.

## Safety Boundary

Owner identity comes from `event.sender.id`. Session handlers retain their
window authorization checks, while administrative capability handlers require
a main window. Strict input schemas preserve the existing validation and
error messages before invoking service operations. Session workspace leases
and verified preview readers constrain filesystem access.

The service maintains public/live/stored session mappings, owner generations
and execution generations. Profile mutations and workspace activations retain
their existing serialization; stale asynchronous results cannot bypass the
existing owner and generation checks. Approval and interactive responses retain their session/request checks and
the existing execution-generation fences. Renderer destruction
and explicit disposal release owners through the same service lifecycle.

## Verification

Run the repository checks:

```sh
npm run typecheck
npm run lint
npm run check:boundaries
npm run verify:ipc
npm run oria-core:source:verify
```

Run the focused regressions:

```sh
npx vitest run tests/unit/oria-core-runtime-ipc.test.ts tests/unit/oria-core-runtime-service.test.ts tests/unit/oria-core-runtime-provenance.test.ts tests/unit/oria-core-crash-forensics.test.ts tests/unit/verify-ipc-contracts.test.ts
```

These checks cover service and IPC behavior, provenance, crash forensics and
static IPC discovery. They do not replace packaged Electron or live-provider
verification.
