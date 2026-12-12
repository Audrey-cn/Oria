# ADR 0006: Plugin-owned ConnectorBroker and separate runtime sources

- Status: Accepted for implementation
- Date: 2026-07-30

## Context

New CC can install local plugin packages and runs a global MCP host backed by the
user-owned `userData/mcp-settings.json`. Neither is a plugin adapter runtime. Plugin
manifests and marketplace tags are display metadata; they do not verify an executable
declaration, provenance, account, consent, tool discovery, or a live connection. The
global MCP host currently reports `connected` before discovery and catches discovery errors
as an empty list. Workspace hooks deliberately run opt-in project shell commands and do not
have package integrity, consent, scopes, owner lifecycle, or an audit trail.

Treating any of these as a Q6 adapter would let a package mutate user MCP settings, create
an unsupported readiness claim, or execute a third-party command without an explicit trust
decision. Q6 also must not claim Slack, Notion, Gmail, or Google Drive merely because a
plugin name, tag, declaration, sample fixture, or template mentions one.

## Decision

1. Add a main-process `ConnectorBroker` as the sole translation boundary from a verified
   plugin declaration to a runtime request. The plugin registry remains package/enable
   metadata; the marketplace compatibility classifier remains fail-closed presentation.
2. Parse only package-root `.app.json` and `.mcp.json` through a dedicated secure parser
   operating on captured NewCC-managed roots. The parser has per-file byte limits, strict
   UTF-8/JSON/schema limits, lstat/canonical/inode checks before and after reading, a closed
   versioned schema, sanitized errors, deterministic package/declaration digests, and a
   persisted provenance tuple. `.app.json` is the authoritative Hook v1 source through its
   closed `hooks` array; manifest `hooks` remains weak compatibility metadata and never
   executable truth. Persisted `PersistedPluginRecordV2` is main-only and is serialized into
   allowlisted `RendererPluginItem` DTOs for `plugins:list` and details; no internal digest,
   provenance, inventory or owner fields cross either existing IPC. Registry/store versions
   migrate v1 legacy packages as Skill-only/unverified/inactive, reject unknown/corrupt
   future data without overwrite, and permit activation only after managed-root backfill.
3. Extract a source-owned MCP runtime registry. `user-settings` is the only source that
   reads/writes/watches `mcp-settings.json`; `connector` uses broker-owned desired-state
   persistence and memory-owned runtime entries. Its digest-bound owner ID, declaration ID,
   and runtime ID cannot be derived from or collide with a display/server name. Its canonical
   key is `RuntimeKey { sourceKind, sourceId }`; all runtime/reconnect/close state carries a
   monotonic generation and typed `DiscoveryResult`. Agent calls use a factory-private
   generation-bound `RuntimeToolLease` and validate the live runtime/owner/discovery
   generation immediately before invocation. `McpHostService` remains the complete
   backwards-compatible user-settings facade. Only confirmed built-in user-source ownership
   gets the reserved trusted-CUA role; connector names never get CUA semantics.
4. Ship only an approved, package-contained stdio MCP vertical slice. It has canonical
   executable/argument policy and no plugin-provided shell, PATH lookup, `cwd`, env,
   headers, HTTP/SSE, OAuth, or arbitrary command. User MCP stdio validation is not a
   plugin execution policy.
5. Model a revisioned redacted broker snapshot with `disabled`, `needs-setup`,
   `connecting`, `discovering`, `ready`, `degraded`, and `error`. `ready` requires current
   enabled verified ownership, supported policy, required component/account scopes, a live
   transport, and successful current-generation `tools/list`. A connection alone, failed
   discovery, stale discovery, and installation never expose tools or a Ready row. A typed
   current-generation `{ ok: true, tools: [] }` is `ready` with `toolCount: 0` and exposes no
   agent tool; failed/caught/cancelled/timed-out/stale results are never Ready.
6. Broker desired state and the plugin package/registry commit under one durable journalled
   lifecycle boundary. Disable first unregisters agent tools and hook dispatch, then closes
   runtimes. Update invalidates consent and removes the old owner before activating the new
   digest owner. Remove affects only that owner and leaves same-name user MCP entries and
   shared accounts alone. Startup initializes user MCP storage/host before broker rehydrate;
   durable transaction (`prepared`, `package-swapped`, `registry-written`, `broker-written`,
   `bindings-written`, `committed`, `cleanup-complete`) and startup recovery runs before
   broker rehydrate. Shutdown serially awaits broker revoke/deactivate/store flush before
   closing the MCP registry/watcher.
7. Expose broker status only through authorized main-window IPC/preload snapshots. The exact
   API is `connector:get-snapshot`, `connector:snapshot-changed`,
   `electronAPI.connectors.getSnapshot()` and `onSnapshotChanged()`, with a process-lifetime
   `{ epoch, revision }` envelope and opaque persisted random `entryId`. Before configuration
   the only valid response is `{ epoch: 'bootstrap', revision: 0, entries: [] }`; subscribe
   precedes fetch and the renderer may adopt its first non-bootstrap publisher epoch exactly
   once, then accepts only equal/higher revisions in that epoch and rejects bootstrap or every
   different epoch. It must
   exclude executable data, transport/client, env/headers, paths, digests, credential
   references/tokens, raw account identifiers, audit payloads and raw errors. Renderer
   derives no connector state from names/tags/installation and ignores stale revisions.
8. Make connector accounts user-owned broker records and bindings owner-owned references.
   A trusted implemented provider, not marketplace JSON, defines provider identity and
   credential reference. Disable/update/remove delete bindings but retain shared accounts;
   explicit zero-reference forget is separate and claims only confirmed local/remote work.
9. Keep plugin hooks distinct from workspace hooks. Hook v1 permits only
   `connector.status.changed`, scopes `connector.status.read` and `ui.notice.write`, and the
   `show-status-notice` action with code `connector-ready|connector-degraded`. Consent is an
   authorized explicit `{ entryId, hookId }` gesture resolved to a digest-bound internal key.
   A 0600 append-only, fsynced, versioned audit log has redacted cursor pagination and
   journalled 10,000-record/30-day retention. Before a separate declarative adapter
   exists they are parsed only for `needs-setup` reporting and never dispatched. That adapter
   must require digest-bound explicit consent, deny-by-default scopes, no shell/process or
   sensitive payload access, and ordered append-only redacted audit events.

## Consequences

- Positive: user MCP persistence remains sovereign; plugin ownership and cleanup are
  deterministic; runtime truth reaches the renderer without secret leakage; account lifetime
  and Hook consent have explicit models.
- Cost: extracting the current MCP host is an API/IPC-sensitive change, and package,
  registry, broker desired state, account bindings, tool registry, and runtime transitions
  need compensation and Electron verification.
- Limitation: Q6 cannot claim generic App execution, generic provider integration, generic
  stdio commands, or a plugin Hook runtime until their own real adapter evidence ships.

## Rejected alternatives

- Persist plugin MCP entries in `mcp-settings.json` or call public add/remove IPC: rejected;
  settings reload/removal would violate user-server ownership and allow name collisions.
- Promote `connected`, a failed/caught/cancelled/timed-out/stale discovery result, or an
  untyped empty sentinel to Ready: rejected. Only the typed current-generation success
  `{ ok: true, tools: [] }` is Ready, with zero exposed tools.
- Treat `.app.json`/`.mcp.json` observed in another product as a supported schema: rejected;
  Q6 owns and closes its v1 schema.
- Reuse workspace hooks: rejected; their project-local shell execution trust model is
  incompatible with marketplace package execution.
- Delete an account with its plugin: rejected; accounts may be shared and are user-owned.

## Verification

The implementation must pass adversarial managed-root/parser tests; source-isolation and
exact lifecycle compensation tests; broker readiness/current-generation/stale-owner tests;
main-window IPC, redaction and revision tests; renderer semantic tests; account reference
and Hook consent/scope/audit tests where implemented; a real Electron enable →
connecting/discovering → ready → disable/remove flow; type/lint/boundary/IPC checks;
`git diff --check`; and packaged runtime proof if a main/preload adapter ships.
