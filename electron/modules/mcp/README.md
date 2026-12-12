# MCP

## Responsibility

- Own MCP server configuration, source-isolated runtime lifecycle, typed tool discovery, and tool invocation in the Electron main process.
- Support stdio, SSE, and streamable HTTP server configs.
- Persist server config to Electron's active `userData/mcp-settings.json` path.
- Bridge configured MCP tools into Tool Registry via `tool-builder.ts`.
- Own native Streamable HTTP OAuth and manual env/header credentials through the SDK v2 provider contract, main-process callback broker, and shared encrypted vault.

## Non-Goals

- Does not render MCP management UI; `src/features/mcp-config` and plugin hub surfaces own UI.
- Does not decide whether an agent may call a tool; Tool Registry and Agent Bridge own approval/policy.
- Does not store provider API keys for language models.
- Does not expose raw MCP clients to renderer code.

## Public Entry

- `service.ts`: `mcpHostService`
- `runtime-registry.ts`: source-keyed `McpRuntimeRegistry` used by the user-settings facade and the connector broker boundary.
- `ipc.ts`: `registerMcpHostIpc`
- `oauth-manager.ts`: `mcpOAuthManager`
- `static-credential-store.ts`: recoverable migration, mutation, materialization, and reference-aware cleanup for manual MCP credentials.
- `renderer-serialization.ts`: renderer-safe connection serialization.
- `settings-store.ts`: validated, locked, atomic MCP settings persistence.
- `types.ts`: MCP config and connection types.

## SDK baseline

- The host uses the split MCP TypeScript SDK v2 packages at exact version `2.0.0`:
  `@modelcontextprotocol/client` in production and `@modelcontextprotocol/server` for the live
  verification fixture.
- Stdio clients import from `@modelcontextprotocol/client/stdio`; SSE and Streamable HTTP remain
  root client exports.
- Spec requests use the v2 schema-free `request(request, options?)` form. Tool cancellation and
  timeouts keep the existing uncertain-outcome contract through `SdkErrorCode.RequestTimeout`.
- This migration does not configure `versionNegotiation` and therefore does not claim that Oria
  has opted into the complete 2026 protocol surface.

## IPC / Events

Preload API: `window.electronAPI.mcp`.

- `mcp:add-server`
- `mcp:update-server`
- `mcp:remove-server`
- `mcp:restart-server`
- `mcp:toggle-server-disabled`
- `mcp:toggle-tool-auto-approve`
- `mcp:call-tool`
- `mcp:get-connections`
- `mcp:get-tools`
- `mcp:discover-tools`
- `mcp:initiate-oauth`
- `mcp:cancel-oauth`
- `mcp:clear-oauth`
- `mcp:connections-changed` (main-to-renderer, serialized live status snapshot)

## Safety Boundary

- Renderer receives serialized connection data only, not live MCP client objects.
- `window.electronAPI.mcp.onConnectionsChanged` returns an unsubscribe function; live consumers must dispose it on unmount.
- Renderer-submitted stdio configs intentionally have **no launcher allowlist** (custom binaries and absolute paths are valid MCP servers). The boundary rejects shell-command wrappers (`sh`/`bash`/`zsh`/`fish`/`cmd`/`powershell` with `-c`/`--command`/`/c`/`/k`/encoded forms), newline/NUL in command or args, and high-risk env keys (`PATH`, `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE`, `LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`) before persistence or launch. Credential references are main-process owned and rejected from the renderer. Direct tool execution from the renderer is blocked so Tool Registry approval cannot be bypassed. See `tests/unit/mcp-ipc-security.test.ts`.
- Disabled servers are persisted but not launched.
- Add and rename reject duplicate server names; multi-server imports commit through one locked settings mutation.
- Settings writes use the active Electron `userData` directory, a cross-process lock, validation, atomic replace, and conflict detection. A valid legacy `~/.newcc/mcp-settings.json` is copied once only when the new target does not exist; E2E launches disable this migration.
- Unexpected transport/client close clears stale tools and schedules at most three exponential-backoff reconnect attempts. Settings reloads are serialized, and app shutdown awaits MCP resource closure.
- Runtime identity is `RuntimeKey { sourceKind, sourceId }`. `user-settings` is the only source read from or written to `mcp-settings.json`; in-memory `connector` runtimes never use renderer CRUD or settings persistence. The existing server-centric renderer snapshot contains user settings only.
- Discovery is explicit and typed. A current `{ ok: true, tools: [] }` is a successful zero-tool result; failed, cancelled, timed-out, or stale discovery remains distinguishable and never becomes an internal success sentinel.
- Agent calls retain a factory-private runtime/tool lease. Replacement, reconnect, disable, owner revocation, removal, and shutdown invalidate cached leases before asynchronous resource close, so a stale closure cannot route to a same-name replacement.
- Trusted CUA naming/session behavior requires the exact active built-in ownership source and config. A user or connector display name, including `cua-driver` or `computer-use`, cannot grant that role.
- MCP tool execution is still mediated by Tool Registry when exposed to agents.
- OAuth codes, state, PKCE verifiers, issuer metadata, client registrations and tokens remain in the main process. The callback broker binds an exact random path on `127.0.0.1:0`, consumes a five-minute state once before SDK `finishAuth(searchParams)`, and never accepts callback data through Renderer IPC.
- OAuth and manual env/header records share the existing async `safeStorage` vault, encrypted versioned records, atomic owner-only files, and key-rotation rewrites. Unavailable encryption and Linux `basic_text`/`unknown` backends fail closed; there is no plaintext fallback for new credentials.
- Legacy plaintext env/header configs migrate through a recoverable pending state before settings and CUA ownership ledgers retain only opaque references. A bounded startup compatibility step may transiently materialize active credentials solely to compute process-keyed, non-reversible fingerprints for exact CUA ownership reference reuse; migration binding state retains no plaintext. Outside that startup step, decryption occurs immediately before transport construction, and failures publish a sanitized blocked state.
- Browser authorization is permitted only during `initiateOAuth` and only for an SDK-derived HTTPS URL bound to validated discovery, redirect URI, resource, state and PKCE S256. Background refresh is single-flight and cannot open a browser.
- Linear uses native OAuth at `https://mcp.linear.app/mcp`. GitHub remains PAT-based, but PAT/env/header values are encrypted in the shared MCP vault rather than persisted in settings or CUA ownership state.
- Rename, enable/disable, restart, timeout, and auto-approve edits preserve the static credential reference. URL, transport, or stdio command/args/cwd changes do not forward old credentials without an explicit replacement. Cleanup checks active settings plus shadowed CUA ownership references.
- Rename preserves an opaque credential reference. Resource change rotates it. Clear/remove report local deletion separately from remote revocation; local deletion never claims provider-side revocation.

## Verification

- `npm run verify:mainline-capabilities`
- `npm run verify:electron`
- `npx vitest run tests/unit/mcp-ipc-serialization.test.ts tests/unit/mcp-server-manager.test.tsx tests/unit/mcp-source-parse.test.ts`
- `npx vitest run tests/unit/mcp-oauth-*.test.ts`
- `npm run typecheck`
- `npm run check:boundaries`
- `npm run lint`

Focused E2E coverage:

- V-2 in `tools/verify-electron.mjs` launches `tools/mcp-live-echo-server.mjs`, waits for connection/tool discovery, calls `echo`, verifies result writeback, and removes the server.

## Known Gaps

- Automated tests do not claim a completed Linear account login. Live discovery can run without credentials; account authorization remains an explicit user-approved smoke.
- A legacy `~/.newcc/mcp-settings.json` source is intentionally retained after one-time copy; Oria migrates the active `userData` copy but does not delete the historical source without explicit user authorization.
- Credentials embedded manually in URL query strings or stdio command arguments remain outside this vault boundary.
