# Device Key

## Responsibility

- Generate and persist a unique device identity key pair (`deviceId`, `deviceKey`, `enrollmentKey`) per installation.
- Encrypt key material at rest using Electron `safeStorage` (platform keychain-backed).
- Provide HMAC-SHA256 payload signing and signature verification using the device key.
- Support key rotation by generating a new key pair that replaces the existing one.

## Non-Goals

- Does not manage user authentication or session tokens; that is the auth/account layer.
- Does not communicate with a server for key enrollment or registration; enrollment key generation is local only.
- Does not handle TLS certificate management or SSH keys.
- Does not implement asymmetric (public/private) cryptography; signing uses symmetric HMAC.

## Public Entry

- `service.ts`: `generateDeviceKey`, `getDeviceKey`, `signPayload`, `verifySignature`, `rotateDeviceKey`, `DeviceKeyPair`.
- `ipc.ts`: `registerDeviceKeyIpc`.
- `index.ts`: barrel export.

## IPC / Events

IPC handlers registered via `registerDeviceKeyIpc()` from `ipc.ts`:

- `device-key:get` — retrieve device identity metadata (deviceId, createdAt, lastUsedAt); key material is never sent to the renderer.
- `device-key:generate` — generate a new device key pair if none exists.
- `device-key:rotate` — replace the existing key pair with a new one.
- `device-key:sign` — sign a payload string using HMAC-SHA256 and the device key.

## Safety Boundary

- Key material (`deviceKey`, `enrollmentKey`) is encrypted via `safeStorage` before writing to disk; plaintext keys never leave the main process.
- The `device-key:get` IPC handler returns metadata only, never the raw key bytes.
- `safeStorage` requires OS keychain availability; if unavailable, key generation and reading both throw rather than falling back to plaintext.
- Signing happens in the main process; the renderer provides the payload but never holds the signing key.
- `device-key:generate`, `device-key:rotate` and `device-key:sign` accept only the registered main window; thread and quick windows are rejected before the key service runs.

## Verification

- `npm run typecheck`
- `npm run lint`
- Manual: call `device-key:generate`, then `device-key:get` to confirm metadata, then `device-key:sign` with a test payload and verify the returned hex string.

## Known Gaps

- `rotateDeviceKey` simply calls `generateDeviceKey`, which overwrites the existing file; there is no backup or migration path for the old key.
- `verifySignature` is exported but has no IPC handler; it is only usable from main-process code.
- `lastUsedAt` is updated on every `signPayload` call, causing a file write per signature; high-frequency signing may benefit from debounced persistence.
