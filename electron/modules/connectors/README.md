# Connectors

## Responsibility

Owns plugin connector desired state, verified-owner lifecycle and safe runtime
status projections. The broker connects approved package-contained stdio MCP
declarations through the MCP runtime registry, registers discovered tools under
an owner generation, and coordinates disable, replacement, removal and restart
recovery with plugin persistence.

## Non-Goals

Does not parse or install plugin packages, replace the MCP transport registry,
expose raw owner or account records to renderers, implement OAuth, or provide a
general plugin code/hook runner. Trusted App adapters currently project account
status only; an authorized account does not make an App executable or ready.

## Public Entry

[`index.ts`](index.ts) exports the broker, stores, closed stdio policy, provider,
App and Hook adapters, and main-only declaration contracts from
[`types.ts`](types.ts). Composition uses `configureConnectorPersistence`,
`recoverConfiguredConnectorTransaction`, `configureConnectorBroker`,
`connectorToolRegistration` and `shutdownConfiguredConnectorBroker`.
[`app/lifecycle.ts`](../../app/lifecycle.ts) configures persistence under
`userData`, recovers unfinished transactions, supplies verified plugin owners
and the MCP registry, then rehydrates the broker.

`ConnectorBroker` provides `stage`, `activate`, `deactivate`, `replace`,
`rehydrate`, `snapshot`, subscriptions and shutdown. The configured publisher
keeps its own process epoch and increasing revision across broker replacement.

## Submodules

| Source                                                                                                                               | Responsibility                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| [`connector-broker.ts`](connector-broker.ts)                                                                                         | Serialized owner mutations, runtime observations, tool leases and status-driven Hook dispatch.        |
| [`approved-stdio-policy.ts`](approved-stdio-policy.ts)                                                                               | Exact launch templates and package executable integrity checks.                                       |
| [`connector-store.ts`](connector-store.ts)                                                                                           | Desired owners and entries, issued mutation plans, transaction journal and evidence-checked recovery. |
| [`account-store.ts`](account-store.ts)                                                                                               | Shared account metadata and exact owner/digest/App bindings, with version-checked restoration.        |
| [`provider-adapter.ts`](provider-adapter.ts), [`app-adapter.ts`](app-adapter.ts)                                                     | Host-defined provider validation and status-only App projection.                                      |
| [`hook-adapter.ts`](hook-adapter.ts), [`hook-consent-store.ts`](hook-consent-store.ts), [`hook-audit-store.ts`](hook-audit-store.ts) | Closed status notices, exact declaration consent and redacted integrity-checked audit pages.          |

The persistence tuple includes `connector-broker.json`,
`connector-accounts.json`, plugin package/registry state and
`connector-transaction-v1.json`. Hook consent and audit have separate versioned
stores. Unreadable or inconsistent recovery evidence is surfaced instead of
being treated as an empty valid transaction.

## IPC / Events

[`ipc.ts`](ipc.ts) registers `connector:get-snapshot`,
`connector:grant-hook-consent`, `connector:revoke-hook-consent` and
`connector:get-hook-audit`. `connector:snapshot-changed` broadcasts accepted
snapshots only to live main windows. The preload namespace is
`electronAPI.connectors`, implemented by
[`preload-api/connectors.ts`](../../preload-api/connectors.ts).

Requests require a main-window sender. Explicit serializers in
[`shared/connector-snapshot.ts`](../../shared/connector-snapshot.ts) and
[`shared/connector-hook.ts`](../../shared/connector-hook.ts) constrain the
returned DTOs; publisher reduction rejects malformed or regressing snapshots.
IPC accepts public entry/hook IDs, not executable paths, owner generations,
credentials or arbitrary dispatch payloads.

## Safety Boundary

Owners are resolved and verified in main. The stdio policy accepts only its
fixed executable/argument templates, checks declaration provenance and package
inventory, rejects links or path escape, and rechecks the executable before
transport launch. Ready MCP status requires successful tool discovery for the
current owner generation. Missing policy/components and discovery/runtime
failures remain explicit setup or degraded states.

Disable/replacement revokes the old runtime generation and unregisters its tools
before asynchronous transport teardown. Cached tools call through revocable MCP
leases. Recovery validates trusted paths, hashes and store-version evidence
before retaining or rolling back the persistence tuple; it is not permission to
overwrite unrelated concurrent account changes.

Provider identity, resource, issuer and required scopes come from trusted host
adapters. Account records contain credential references and remain main-only;
forgetting an unreferenced account reports local deletion with
`remoteRevoked: false`. Hook consent is bound to the exact owner/version/digests
and declaration. Hook v1 permits only `connector.status.changed` with
`connector.status.read` / `ui.notice.write` and fixed status notices. It is
separate from workspace shell hooks. The broker marks the authorized main-window
consent call as the gesture context; this is not a general renderer-supplied
gesture or execution capability.

## Verification

From the repository root:

```sh
npx vitest run tests/unit/connector-broker-lifecycle.test.ts tests/unit/connector-broker-readiness.test.ts tests/unit/connector-account-bindings.test.ts tests/unit/connector-provider-app-boundary.test.ts tests/unit/connector-composition-epoch.test.ts tests/unit/connector-ipc-redaction.test.ts tests/unit/plugin-hook-consent-scope-audit.test.ts
```

These cover transaction recovery, generation revocation, readiness, account
boundaries, Hook consent/audit and IPC redaction. Desktop coverage also lives in
`tests/electron/connector-broker-lifecycle.spec.ts` and
`tests/electron/connector-broker-packaged.spec.ts`; unit tests do not establish
packaged transport or notification behavior.
