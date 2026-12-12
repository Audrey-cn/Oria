# Attachments

## Responsibility

Provides the main-process local attachment store and converts supported stored
attachments into native model image or PDF parts. The store uses stable
`sha256:<hex>` identifiers so renderer-facing attachment references do not need
the original filesystem path.

## Non-Goals

Does not register IPC, render uploads, authorize session access, extract document
text, or implement the Hermes handoff attachment protocol. Filesystem selection,
clipboard import and browser capture own their respective entry boundaries.

## Public Entry

[`index.ts`](index.ts) exports the functions in [`service.ts`](service.ts):
`getLocalAttachmentStore`, `getLocalAttachmentStoreRoot`,
`storeLocalAttachmentBytes`, `isLocalAttachmentId`,
`collectLocalAttachmentImageParts` and `collectLocalAttachmentFileParts`, plus
the default limits and the test reset helper.

The lazy singleton implements the core `AttachmentStore` port through
[`LocalAttachmentStore`](../../core/adapters/local-attachment-store.ts).
Objects live under `userData/attachments/objects/<sha-prefix>/<sha>` with safe
metadata in `index.json`. An absolute `NEW_CC_E2E_ATTACHMENT_STORE_ROOT` override
is honored only when `NEW_CC_E2E=1`.

The image and file collectors trim and deduplicate references, omit unreadable
or unsupported inputs, and return base64 model parts. The file collector emits
PDFs only; accepting text into the store does not make it a native model file
part. Trusted internal callers can also pass filesystem paths to the collectors.
[`agent-bridge/run-orchestrator.ts`](../agent-bridge/run-orchestrator.ts) uses
both collectors when assembling model input.

## IPC / Events

This module has no registered channels or push events. Its adapters are
[`filesystem.ipc.ts`](../../ipc/filesystem.ipc.ts), which imports selected files
and clipboard bytes through `filesystem:selectFiles` and
`filesystem:saveClipboardFile`, and
[`browser.ipc.ts`](../../ipc/browser.ipc.ts), which stores screenshot evidence.
The agent bridge's renderer request schema accepts local store IDs for
`attachmentPaths`; the collectors' filesystem compatibility path is not a
renderer path authorization API.

## Safety Boundary

`DEFAULT_LOCAL_ATTACHMENT_LIMITS` caps bytes at 16 MiB and image edges at 8192,
with an explicit MIME allowlist. The store inspects bytes before accepting them,
uses content hashes for identity and sanitizes filenames to bounded basenames.
Path-backed collection checks file type, size and inspected content; PDF
collection also re-inspects stored bytes before producing a part.

The store is application-local, with no per-session ownership check in this
module. Callers must establish authorization before reading arbitrary paths.
Stored image collection uses the indexed image metadata; `getBytes` reads the
object without recomputing its hash. The store is therefore not a general
tamper-proof archive or an access-control boundary.

## Verification

From the repository root:

```sh
npx vitest run tests/unit/local-attachment-store.test.ts tests/unit/filesystem-attachment-ipc.test.ts tests/unit/browser-attachment-ipc.test.ts
```

These cover content-addressed persistence, limits, missing objects, import IDs,
model image/PDF parts and browser screenshot references. They do not exercise a
live model provider.
