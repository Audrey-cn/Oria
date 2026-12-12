# App Protocol

## Responsibility

This module is the versioned backend product-state boundary for the desktop UI and App Server. It
projects persisted sessions and runtime journals together with live kernel diagnostics, approvals,
subagents, active model metadata and capability health.

The key rule is that history never impersonates live state: only the live kernel diagnostic can make
a thread active. `ThreadSnapshot`, `ModelRuntimeProfile` and `CapabilitySnapshot` are safe renderer
DTOs and contain no provider credentials, raw prompts or plugin execution secrets.

## Public API

- `appProtocolService.getAppSnapshot()`
- `appProtocolService.listThreadSnapshots()`
- `appProtocolService.getThreadSnapshot(id)`
- `appProtocolService.getCapabilitySnapshot()`
- IPC/preload namespace: `window.electronAPI.appProtocol`

## Current transport and future direction

The main process publishes strict `AppProtocolEnvelope` snapshots with a process `epoch` and a
monotonic `revision`. Renderer windows subscribe before fetching their initial snapshot, retain the
newest accepted revision, and reject malformed, old-revision, or cross-epoch payloads. Run and model
mutations emit invalidations only; the publisher always recomputes from App Protocol and suppresses
timestamp-only changes. There is no renderer polling loop and no second state model.

The publisher retains a bounded revision history. IPC clients can reconnect with an
`{ epoch, revision }` cursor: retained same-epoch revisions replay in order, while a stale epoch or
expired cursor receives one reset snapshot. Main windows receive the full snapshot; a registered
thread window receives only its own session thread.

The authenticated Local Control API exposes the same allowlisted envelopes as SSE at
`GET /api/events`. It accepts `Last-Event-ID` or the single `cursor` query field, uses
`<epoch>:<revision>` event ids, and follows replay with live revisions. This is a small product
event stream, not an implementation or imitation of Codex JSON-RPC.

## Verification

```sh
npx vitest run tests/unit/app-protocol-thread-snapshot.test.ts tests/unit/app-protocol-publisher.test.ts tests/unit/app-protocol-ipc-boundary.test.ts tests/unit/thread-runtime-subscription.test.ts tests/unit/backend-ui-invariants.test.ts
npm run verify:ipc
```
