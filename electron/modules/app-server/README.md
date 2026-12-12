# App Server

## Responsibility

- Run an authenticated HTTP server on `127.0.0.1` by default.
- Expose health/status, authoritative thread snapshots, thread detail, model settings and plugin
  registry data.
- Delegate mutations to explicit command ports; never manufacture a successful result.

## Public routes

- `GET /api/status`, `GET /api/health`
- `GET /api/events` (App Protocol SSE with revision cursor replay)
- `GET /api/threads`, `GET /api/threads/:id`
- `POST /api/threads/:id/messages`
- `GET/PATCH /api/settings`
- `GET /api/plugins`
- `POST /api/plugins/:id/enable|disable`

Threads come from `app-protocol`; settings and plugins come from their owning services. A missing
command capability returns `503 Capability unavailable`, missing threads return `404`, and invalid
JSON/body size returns `400/413`.

## Safety boundary

- A random 256-bit bearer token is generated when no token is supplied; auth fails closed.
- Bearer comparison is timing-safe and request bodies are capped at 1 MiB.
- CORS echoes only an exact configured origin or an explicitly configured localhost port pattern.
- The server does not expose provider secrets, raw context prompts or internal plugin provenance.

## Current limits and future direction

- Configuration is process-memory only; the SSE route sends full revisioned envelopes rather than
  deltas and retains a bounded process-local replay window.
- Shutdown has no forced timeout and port conflicts are not retried.
- Next: consume the App Protocol revision stream, add cursor-based events and bounded graceful
  shutdown. These additions must preserve bearer auth and DTO allowlists.

## Verification

```sh
npx vitest run tests/unit/app-server-real-state.test.ts
npm run verify:ipc
```
