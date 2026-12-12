# ADR 0005: Main-process native MCP OAuth

- Status: Accepted for implementation
- Date: 2026-07-30

## Context

New CC supports MCP SDK v2 HTTP transports but currently fails OAuth closed, exposes a placeholder renderer completion method, and stores no usable SDK provider state. OAuth codes, state, PKCE verifiers, client registrations, refresh tokens and discovery metadata form one security boundary. Splitting completion across Renderer IPC would let untrusted renderer data choose callback parameters and would bypass the SDK's preferred issuer-validation path.

## Decision

1. OAuth orchestration, callback handling, credential persistence and external authorization opening are main-process only.
2. Credentials are stored under a random credential reference in a versioned vault encrypted with Electron 43 asynchronous safeStorage. Unavailable encryption and Linux weak/unknown backends fail closed; plaintext fallback is forbidden.
3. Each record is bound to the canonical MCP resource and validated authorization-server issuer. Tokens and client registrations are issuer-partitioned; SDK issuer validation remains enabled.
4. The callback broker listens on ephemeral `127.0.0.1`, validates and consumes a high-entropy state before calling `finishAuth(URLSearchParams)`, and expires after five minutes.
5. Browser authorization requires a short-lived permit created only by `initiateOAuth` from the authorized main window. Background 401 may refresh but never opens a browser.
6. A successful callback always reconnects through a fresh SDK client and transport. Failed auth transports are not promoted into the live connection.
7. Renderer receives only a sanitized state machine and capabilities. The `completeOAuth(code,state)` IPC/preload surface is deleted.
8. Rename preserves the credential reference; resource/issuer change requires a new one. Clear/remove use atomic vault writes and compensating settings mutations and distinguish local deletion from remote revocation.
9. Linear is the first OAuth template because its live MCP endpoint exposes protected-resource metadata, strict issuer metadata, PKCE S256, dynamic registration and refresh. GitHub remains PAT-based until it has an explicit registered-client design.
10. The same vault and strong-storage policy also encrypt all manual MCP env/header values. Settings and built-in CUA ownership ledgers retain only opaque references after a recoverable pending migration; runtime resolution is one-way immediately before transport creation.
11. Static references survive rename and operational toggles, but URL, transport, or stdio executable identity changes require replacement or clearing. Deletion checks active settings and shadowed ownership references before removing ciphertext.

## Consequences

- Positive: authorization codes and tokens never traverse Renderer; SDK state/issuer/resource behavior stays authoritative; background failures cannot surprise-open a browser; restart and refresh are testable.
- Cost: the main process gains a callback server and encrypted persistence module; cross-file settings/vault mutations require compensation tests; Linux support is conservatively unavailable on unprovable weak backends.
- Limitation: automated fixtures can prove the complete protocol lifecycle, while a real Linear account completion still requires explicit user participation and cannot be silently automated.

## Rejected alternatives

- Renderer receives callback code/state and calls completion IPC: rejected because state/issuer validation and secrets cross the trust boundary.
- Store OAuth data in existing plaintext MCP settings: rejected because 0600 permissions do not encrypt tokens at rest.
- Open any provider-supplied URL through generic `openExternal`: rejected because discovery data is network input and needs OAuth-specific validation.
- Reuse the pre-auth transport after callback: rejected because a fresh transport provides a clean protocol/session boundary.
- Enable Linux plaintext fallback: rejected because it would misrepresent encrypted credential storage.

## Verification

- Unit/integration: encrypted vault, key rotation, fail-closed backends, state single-use, issuer/resource binding, guarded opener, refresh and mutation compensation.
- Real Electron: callback broker and fresh live transport lifecycle using a standards-complete local OAuth/MCP fixture.
- Live provider: Linear challenge and discovery are repeatable without credentials; account authorization requires a separate user-approved smoke.
- Release: packaged Electron repeats the fixture lifecycle before Q5 is declared complete.
