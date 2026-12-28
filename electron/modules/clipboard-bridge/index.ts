import { crc32 } from 'node:zlib';
/**
 * Pure helpers for the clipboard trio bridge (F8).
 *
 * The renderer writes/reads the OS clipboard and downloads a remote image to
 * a user-chosen file over IPC. Main owns the clipboard, the network fetch,
 * the native save dialog, and the atomic write; the renderer only sees
 * `{ ok, ... }` envelopes. Everything decision-critical lives here as pure
 * logic over injected ports so string coercion, URL scheme validation, the
 * size cap, filename derivation, and the saved/canceled outcome can be
 * unit-tested without touching the real clipboard, network, dialog, or disk
 * (a prior slice's OS-dependent tests were flaky — these stay deterministic);
 * the Electron/`node:` wiring and IPC registration live in `./ipc.ts`.
 *
 * Ported from the official Hermes Desktop implementation
 * (`runtime/oria-engine/apps/desktop/electron/main.ts` ~L11159-11187 for the
 * `oria-core:writeClipboard` / `oria-core:readClipboard` / `oria-core:saveImageFromUrl`
 * handlers and ~L4913 for `saveImageFromUrl`, plus ~L4547/4514 for
 * `filenameFromUrl` / `extensionForMimeType`): same `String(text || '')`
 * write coercion, same dialog title and default-filename derivation.
 *
 * Hardened relative to the official: the official fetches `data:` / `file:` /
 * http(s) URLs alike. This bridge only fetches `http:`/`https:` and fails
 * closed on every other scheme so the fetch path cannot be pointed at local
 * files (`file:`) or inline payloads to exfiltrate them through the save
 * dialog. Downloads are also bounded by a fixed size cap (the official has
 * none). `saveClipboardImage` (official preload L160) is OUT of scope for
 * this slice.
 */

/** Envelope style used across the New CC typed bridge. */
export type ClipboardBridgeOk<T> = { ok: true } & T;
export type ClipboardBridgeError = { ok: false; code: string; error: string };
export type ClipboardBridgeResult<T> = ClipboardBridgeOk<T> | ClipboardBridgeError;

/**
 * Fixed download cap for `saveImageFromUrl`. Reuses the official default
 * data-URL read bound (16 MB — `binary-read` `DATA_URL_READ_DEFAULT_MAX_MB`,
 * itself the official ship default) as a sane single-image budget. The
 * official desktop imposes no cap; this is a New CC hardening.
 */
export const SAVE_IMAGE_MAX_BYTES = 16 * 1024 * 1024;

/** Official save-dialog title (main.ts `saveImageFromUrl`). */
export const SAVE_IMAGE_DIALOG_TITLE = 'Save Image';

/**
 * Official MIME → extension map (main.ts `extensionForMimeType`). Anything
 * unmapped yields `''`, in which case the caller falls back to `.png`.
 */
const MIME_TO_EXTENSION: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
};

/**
 * Official extension resolution (main.ts `extensionForMimeType`): strip any
 * `;` parameters, trim/lower-case, then map. Unmapped types return `''`.
 */
export function extensionForMimeType(mimeType: unknown): string {
  const type = String(mimeType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  return MIME_TO_EXTENSION[type] ?? '';
}

/** Basename of a URL pathname (`/`-separated), decoded. */
function urlPathBasename(pathname: string): string {
  const normalized = (pathname || '').replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

/**
 * Official default-filename derivation (main.ts `filenameFromUrl`): the
 * decoded URL pathname basename when it contains a `.`, else `fallback`.
 * Parse failures also fall back.
 */
export function filenameFromUrl(rawUrl: unknown, fallback = 'image'): string {
  try {
    const parsed = new URL(String(rawUrl || ''));
    const base = urlPathBasename(decodeURIComponent(parsed.pathname || ''));

    return base && base.includes('.') ? base : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Official write coercion (main.ts `oria-core:writeClipboard`): `String(text ||
 * '')` — null/undefined/empty collapse to `''`. Wrapped so a pathological
 * input whose `toString` throws can never escape across IPC (fail-closed to
 * `''`, matching the official intent of "write something, never crash").
 */
export function coerceClipboardText(text: unknown): string {
  try {
    return String(text || '');
  } catch {
    return '';
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

// ─── Ports ────────────────────────────────────────────────────────────────

/** OS clipboard read/write. Real binding: Electron `clipboard`. */
export interface ClipboardPort {
  writeText(text: string): void;
  readText(): string | Promise<string>;
}

/** Fetch a URL into a buffer + MIME type. Real binding: http/https. */
export interface FetchImagePort {
  fetch(url: string): Promise<{ buffer: Uint8Array; mimeType: string }>;
}

/** Native save dialog. Real binding: Electron `dialog.showSaveDialog`. */
export interface SaveDialogPort {
  showSave(options: {
    title: string;
    defaultPath: string;
  }): Promise<{ canceled: boolean; filePath: string | null }>;
}

/** Atomic file write (temp + rename, no partial file). Real binding: fs. */
export interface FileWritePort {
  writeAtomic(filePath: string, data: Uint8Array): Promise<void>;
}

/** The three ports `saveImageFromUrl` needs (clipboard is separate). */
export interface SaveImagePorts {
  fetch: FetchImagePort;
  saveDialog: SaveDialogPort;
  fileWrite: FileWritePort;
}

// ─── Results ──────────────────────────────────────────────────────────────

export type ClipboardWriteResult = { ok: true } | ClipboardBridgeError;
export type ClipboardReadResult = ClipboardBridgeResult<{ text: string }>;

export interface SaveImageSaved {
  ok: true;
  saved: true;
  filePath: string;
}
export interface SaveImageCanceled {
  ok: true;
  saved: false;
}
export type SaveImageFromUrlSuccess = SaveImageSaved | SaveImageCanceled;
export type SaveImageFromUrlResult = SaveImageFromUrlSuccess | ClipboardBridgeError;

/**
 * Independent Oria-native PNG save result. The renderer hands the main
 * process a self-contained PNG payload (already validated on both sides); the
 * caller never names a write path — the native dialog does.
 */
export interface SavePngSaved {
  ok: true;
  saved: true;
  filePath: string;
}
export interface SavePngCanceled {
  ok: true;
  saved: false;
}
export type SavePngDataUrlResult = SavePngSaved | SavePngCanceled | ClipboardBridgeError;

/**
 * Byte budget for `clipboard:savePngDataUrl`. A captured page screenshot is
 * far smaller than the 16 MB remote-download cap; this bounds the IPC payload
 * and the write before the dialog is even shown.
 */
export const SAVE_PNG_MAX_BYTES = 4 * 1024 * 1024;

/** Official save-dialog title reused for the native PNG dialog. */
export const SAVE_PNG_DIALOG_TITLE = SAVE_IMAGE_DIALOG_TITLE;

/** Default dialog stem for a screenshot without a usable page title. */
export const SAVE_PNG_FALLBACK_NAME = 'browser-screenshot';

/**
 * Safe filename stem from a page title (mirrors `safeScreenshotName` in
 * `browser.ipc.ts`): illegal filename characters collapse to `-`, whitespace
 * runs collapse, leading/trailing dots and dashes drop, hard length cap. The
 * `.png` suffix is appended by the caller.
 */
export function pngFilenameStem(title: unknown): string {
  const stem = Array.from(String(title || ''))
    .map((char) => (char.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(char) ? '-' : char))
    .join('')
    .replace(/\s+/g, '-')
    .replace(/[-–—]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 48);
  return stem || SAVE_PNG_FALLBACK_NAME;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

// Parse the chunk lengths instead of matching an IEND suffix. The final
// four bytes are the checksum, not the chunk name.
export function isValidPngBuffer(buffer: Uint8Array): boolean {
  if (buffer.byteLength > SAVE_PNG_MAX_BYTES || !PNG_MAGIC.every((byte, i) => buffer[i] === byte))
    return false;
  const data = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let image = false;
  for (let pos = 8; pos + 12 <= data.length;) {
    const length = data.readUInt32BE(pos);
    const end = pos + 8 + length;
    if (end + 4 > data.length || crc32(data.subarray(pos + 4, end)) !== data.readUInt32BE(end))
      return false;
    const type = data.toString('latin1', pos + 4, pos + 8);
    if (pos === 8) {
      if (type !== 'IHDR' || length !== 13 || !data.readUInt32BE(16) || !data.readUInt32BE(20))
        return false;
    } else if (type === 'IHDR') return false;
    if (type === 'IDAT' && length > 0) image = true;
    if (type === 'IEND') return image && length === 0 && end + 4 === data.length;
    pos = end + 4;
  }
  return false;
}

const PNG_DATA_PREFIX = 'data:image/png;base64,';

function withoutBase64Padding(value: string): string {
  if (value.endsWith('==')) return value.slice(0, -2);
  return value.endsWith('=') ? value.slice(0, -1) : value;
}

/**
 * Decode a `data:image/png;base64,…` payload (unknown-typed so malformed IPC
 * input fails closed instead of throwing). Returns `null` unless the MIME is
 * exactly `image/png`, the base64 is well-formed, and the decoded bytes pass
 * the structural PNG gate within the size cap.
 */
export function decodePngDataUrl(dataUrl: unknown): Uint8Array | null {
  const raw = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  if (raw.length > Math.ceil(SAVE_PNG_MAX_BYTES / 3) * 4 + PNG_DATA_PREFIX.length) return null;
  if (raw.slice(0, PNG_DATA_PREFIX.length).toLowerCase() !== PNG_DATA_PREFIX) return null;
  // Avoid retaining a regexp capture over a multi-megabyte string. The
  // canonical round trip rejects ignored characters and internal padding.
  const payload = withoutBase64Padding(raw.slice(PNG_DATA_PREFIX.length));
  const binary = Buffer.from(payload, 'base64');
  if (binary.byteLength === 0 || binary.byteLength > SAVE_PNG_MAX_BYTES) return null;
  if (withoutBase64Padding(binary.toString('base64')) !== payload) return null;
  if (!isValidPngBuffer(binary)) return null;
  return binary;
}

// ─── Clipboard write / read ───────────────────────────────────────────────

/**
 * Write text to the OS clipboard (official `oria-core:writeClipboard` semantics
 * over an injected port). Coerces exactly like the official and never throws;
 * a port failure returns an error envelope.
 */
export function writeClipboardViaPort(
  text: unknown,
  clipboard: ClipboardPort
): ClipboardWriteResult {
  const value = coerceClipboardText(text);

  try {
    clipboard.writeText(value);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      code: 'clipboard-write-failed',
      error: `Clipboard write failed: ${errorMessage(error)}`,
    };
  }
}

/**
 * Read text from the OS clipboard (official `oria-core:readClipboard` semantics
 * over an injected port). Returns the text in an envelope; a port failure
 * returns an error envelope rather than throwing across IPC.
 */
export async function readClipboardViaPort(clipboard: ClipboardPort): Promise<ClipboardReadResult> {
  try {
    return { ok: true, text: await clipboard.readText() };
  } catch (error) {
    return {
      ok: false,
      code: 'clipboard-read-failed',
      error: `Clipboard read failed: ${errorMessage(error)}`,
    };
  }
}

// ─── saveImageFromUrl ─────────────────────────────────────────────────────

export type SavableUrlParseResult =
  { ok: true; url: URL } | { ok: false; code: 'invalid-url' | 'blocked-url-scheme'; error: string };

/**
 * Validate a `saveImageFromUrl` target (fail-closed). Only non-empty,
 * parseable `http:`/`https:` URLs pass; every other scheme — including
 * `file:` and `data:` — is refused so the fetch path cannot be aimed at local
 * files or inline payloads to exfiltrate them through the save dialog.
 */
export function parseSavableImageUrl(rawUrl: unknown): SavableUrlParseResult {
  const value = String(rawUrl || '').trim();

  if (!value) {
    return {
      ok: false,
      code: 'invalid-url',
      error: 'Save image failed: a URL is required.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return {
      ok: false,
      code: 'invalid-url',
      error: 'Save image failed: the URL could not be parsed.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      code: 'blocked-url-scheme',
      error: `Save image failed: URL scheme "${parsed.protocol}" is not allowed (http/https only).`,
    };
  }

  return { ok: true, url: parsed };
}

/**
 * Download a remote image and save it to a user-chosen file (official
 * `saveImageFromUrl` semantics over injected ports, hardened). Fail-closed at
 * every step: a blocked/invalid URL, a fetch failure, an oversize download,
 * or a write failure all return error envelopes; a canceled dialog returns
 * `{ ok: true, saved: false }`; nothing throws across IPC and the atomic
 * write leaves no partial file behind on failure.
 */
export async function saveImageFromUrlViaPort(
  rawUrl: unknown,
  ports: SaveImagePorts
): Promise<SaveImageFromUrlResult> {
  const parsed = parseSavableImageUrl(rawUrl);
  if (!parsed.ok) return parsed;

  let buffer: Uint8Array;
  let mimeType: string;
  try {
    ({ buffer, mimeType } = await ports.fetch.fetch(parsed.url.href));
  } catch (error) {
    return {
      ok: false,
      code: 'fetch-failed',
      error: `Save image failed: ${errorMessage(error)}`,
    };
  }

  if (buffer.byteLength > SAVE_IMAGE_MAX_BYTES) {
    return {
      ok: false,
      code: 'image-too-large',
      error: `Save image failed: image is too large (${buffer.byteLength} bytes; limit ${SAVE_IMAGE_MAX_BYTES} bytes).`,
    };
  }

  const fallbackName = filenameFromUrl(
    parsed.url.href,
    `image${extensionForMimeType(mimeType) || '.png'}`
  );

  let decision: { canceled: boolean; filePath: string | null };
  try {
    decision = await ports.saveDialog.showSave({
      title: SAVE_IMAGE_DIALOG_TITLE,
      defaultPath: fallbackName,
    });
  } catch (error) {
    return {
      ok: false,
      code: 'dialog-failed',
      error: `Save image failed: ${errorMessage(error)}`,
    };
  }

  if (decision.canceled || !decision.filePath) {
    return { ok: true, saved: false };
  }

  try {
    await ports.fileWrite.writeAtomic(decision.filePath, buffer);
  } catch (error) {
    return {
      ok: false,
      code: 'write-failed',
      error: `Save image failed: ${errorMessage(error)}`,
    };
  }

  return { ok: true, saved: true, filePath: decision.filePath };
}

/**
 * Save a self-contained PNG screenshot to a user-chosen file. Independent of
 * `saveImageFromUrl` (which stays http/https-only and is never loosened):
 * this path accepts no URL and no caller-supplied write path — the native
 * dialog owns the destination. Fail-closed at every step: a non-PNG or
 * oversized payload is refused before the dialog opens, a canceled dialog
 * returns `{ ok: true, saved: false }` without touching disk, and a write
 * failure returns a coded envelope with no partial file left behind.
 */
export async function savePngDataUrlViaPort(
  dataUrl: unknown,
  title: unknown,
  ports: Pick<SaveImagePorts, 'saveDialog' | 'fileWrite'>
): Promise<SavePngDataUrlResult> {
  const png = decodePngDataUrl(dataUrl);
  if (!png) {
    return {
      ok: false,
      code: 'invalid-png',
      error: `Save image failed: expected PNG image data within ${SAVE_PNG_MAX_BYTES} bytes.`,
    };
  }

  let decision: { canceled: boolean; filePath: string | null };
  try {
    decision = await ports.saveDialog.showSave({
      title: SAVE_PNG_DIALOG_TITLE,
      defaultPath: `${pngFilenameStem(title)}.png`,
    });
  } catch (error) {
    return {
      ok: false,
      code: 'dialog-failed',
      error: `Save image failed: ${errorMessage(error)}`,
    };
  }

  if (decision.canceled || !decision.filePath) {
    return { ok: true, saved: false };
  }

  try {
    await ports.fileWrite.writeAtomic(decision.filePath, png);
  } catch (error) {
    return {
      ok: false,
      code: 'write-failed',
      error: `Save image failed: ${errorMessage(error)}`,
    };
  }

  return { ok: true, saved: true, filePath: decision.filePath };
}
