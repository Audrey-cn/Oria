/**
 * Pure helpers for the binary / data-URL file-read bridge (F6).
 *
 * The renderer reads binary files (right-rail image preview, attachment
 * flows) as base64 data URLs over IPC. Main owns the size budget: the
 * preview path honours a persisted MB cap (`data-url-read-max.json` under
 * userData, official default 16 MB), the attachment path uses the fixed
 * official 256 MiB upload cap. Everything decision-critical lives here as
 * pure logic over injected ports so clamp bounds, size-exceeded envelopes,
 * MIME mapping, and data-URL assembly can be unit-tested without real
 * binary I/O; the node:fs wiring, workspace path validation, and IPC
 * registration live in `./ipc.ts`.
 *
 * Ported from the official Hermes Desktop implementation
 * (`runtime/oria-engine/apps/desktop/electron/hardening.ts` —
 * `clampDataUrlReadMaxMb`, `dataUrlReadMaxBytesFromMb`,
 * `readFileDataUrlForIpc` — and `main.ts` ~L11034-11095 for the persisted
 * cap and the two reader handlers): same default/min/max MB bounds, same
 * base64 data-URL assembly, same fail-closed size-exceeded message, and
 * the official `MEDIA_MIME_TYPES` extension map for the MIME type.
 */

/** Official ship default for the data-URL read cap (hardening.ts). */
export const DATA_URL_READ_DEFAULT_MAX_MB = 16;
/** Official floor: values below clamp up to 1 MB (hardening.ts). */
export const DATA_URL_READ_MIN_MAX_MB = 1;
/** Official ceiling: typo/OOM guard, values above clamp down (hardening.ts). */
export const DATA_URL_READ_MAX_MAX_MB = 4096;

/**
 * Official fixed cap for the dedicated attachment reader (hardening.ts):
 * one base64 JSON-RPC frame must still fit the gateway ws_max_size after
 * base64 + framing. Attachment reads do NOT honour the Settings cap.
 */
export const ATTACHMENT_UPLOAD_DEFAULT_MAX_BYTES = 256 * 1024 * 1024;

/** Official persisted-cap file name under userData (main.ts L11034). */
export const DATA_URL_READ_MAX_CONFIG_FILE = 'data-url-read-max.json';

/**
 * Official extension → MIME map (main.ts `MEDIA_MIME_TYPES`). Anything
 * unmapped is `application/octet-stream` — never a guessed type.
 */
export const MEDIA_MIME_TYPES: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.avi': 'video/x-msvideo',
  '.bmp': 'image/bmp',
  '.flac': 'audio/flac',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.m4a': 'audio/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg; codecs=opus',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
};

/**
 * Official clamp (hardening.ts `clampDataUrlReadMaxMb`): non-finite input
 * falls back to the ship default; finite input rounds to whole MB and
 * clamps into [MIN, MAX]. This is the only path a persisted or
 * renderer-supplied cap ever takes.
 */
export function clampDataUrlReadMaxMb(value: unknown): number {
  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    return DATA_URL_READ_DEFAULT_MAX_MB;
  }

  return Math.min(DATA_URL_READ_MAX_MAX_MB, Math.max(DATA_URL_READ_MIN_MAX_MB, Math.round(parsed)));
}

/** Official byte budget for a cap in MB (hardening.ts). */
export function dataUrlReadMaxBytesFromMb(maxMb: unknown): number {
  return clampDataUrlReadMaxMb(maxMb) * 1024 * 1024;
}

/** Extension of `filePath` (lower-cased, empty string when none). */
function extnameLower(filePath: string): string {
  const name = filePath.replace(/\\/g, '/');
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot).toLowerCase();
}

/**
 * Official MIME resolution (main.ts `mimeTypeForPath`): extension map with
 * `application/octet-stream` fallback. No content sniffing — the official
 * desktop also resolves purely by extension.
 */
export function mimeTypeForPath(filePath: string): string {
  return MEDIA_MIME_TYPES[extnameLower(String(filePath ?? ''))] ?? 'application/octet-stream';
}

/**
 * Raster-image extensions the right-rail preview renders through the
 * data-URL bridge (the official `MEDIA_MIME_TYPES` image/* set minus
 * `.svg`, which the preview sanitizes and renders from its text read).
 */
export const IMAGE_PREVIEW_EXTENSIONS: ReadonlySet<string> = new Set([
  '.avif',
  '.bmp',
  '.gif',
  '.ico',
  '.jpeg',
  '.jpg',
  '.png',
  '.webp',
]);

/** True when `filePath`'s extension maps to a previewable raster image. */
export function isImagePreviewPath(filePath: string): boolean {
  return IMAGE_PREVIEW_EXTENSIONS.has(extnameLower(String(filePath ?? '')));
}

/** Envelope style used across the New CC typed bridge. */
export type BinaryReadOk<T> = { ok: true } & T;
export type BinaryReadError = { ok: false; code: string; error: string };
export type BinaryReadResult<T> = BinaryReadOk<T> | BinaryReadError;

/** Official invalid-path message (hardening.ts `rejectUnsafePathSyntax`). */
export function invalidPathEnvelope(purpose: string): BinaryReadError {
  return { ok: false, code: 'invalid-path', error: `${purpose} failed: file path is required.` };
}

/**
 * Official size-exceeded envelope (hardening.ts `resolveReadableFileForIpc`
 * EFBIG message). Fail-closed: the caller never receives a partial data
 * URL — the whole read is refused and the limit is named.
 */
export function sizeExceededEnvelope(
  purpose: string,
  byteSize: number,
  maxBytes: number
): BinaryReadError {
  return {
    ok: false,
    code: 'file-too-large',
    error: `${purpose} failed: file is too large (${byteSize} bytes; limit ${maxBytes} bytes).`,
  };
}

/** Assemble the official wire format: `data:<mime>;base64,<payload>`. */
export function buildDataUrl(mimeType: string, data: Uint8Array): string {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

/** Minimal stat surface the reader needs from the fs port. */
export interface BinaryReadStat {
  size: number;
  isFile(): boolean;
  isDirectory(): boolean;
}

/** Error surface of the fs port: Node-style `code` on the thrown value. */
export interface BinaryReadFsError {
  code?: string;
  message?: string;
}

/**
 * Minimal filesystem surface the reader needs. Injected so tests drive
 * deterministic content; `./ipc.ts` binds the real `node:fs/promises`
 * implementations. Path trust (workspace containment) is enforced by the
 * caller before the path reaches this port.
 */
export interface BinaryReadFsPort {
  stat(filePath: string): Promise<BinaryReadStat>;
  readFile(filePath: string): Promise<Uint8Array>;
}

export interface ReadFileDataUrlOptions {
  fs: BinaryReadFsPort;
  /** Byte budget for this read; sizes above are refused (official EFBIG). */
  maxBytes: number;
  /** Official purpose label used in error messages ('File preview'...). */
  purpose: string;
  /** MIME override; defaults to the official extension map. */
  mimeType?: string;
}

export interface ReadFileDataUrlSuccess {
  dataUrl: string;
  mimeType: string;
  byteSize: number;
}

function fsErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = (error as BinaryReadFsError).code;
    if (typeof code === 'string' && code) return code;
  }
  return 'read-error';
}

function fsErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

/**
 * Read one already-validated file as a base64 data URL (official
 * `readFileDataUrlForIpc` semantics over injected ports). Fail-closed at
 * every step — missing path, stat failure, directory target, non-regular
 * file, oversize, and read failure all return error envelopes; nothing
 * throws across the IPC boundary and no partial data URL ever ships.
 */
export async function readFileDataUrlViaPort(
  filePath: unknown,
  options: ReadFileDataUrlOptions
): Promise<BinaryReadResult<ReadFileDataUrlSuccess>> {
  const purpose = options.purpose;

  if (typeof filePath !== 'string' || !filePath.trim()) {
    return invalidPathEnvelope(purpose);
  }

  let stat: BinaryReadStat;
  try {
    stat = await options.fs.stat(filePath);
  } catch (error) {
    const code = fsErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, code, error: `${purpose} failed: file does not exist.` };
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return { ok: false, code, error: `${purpose} failed: file is not readable.` };
    }
    return { ok: false, code, error: `${purpose} failed: ${fsErrorMessage(error)}` };
  }

  if (stat.isDirectory()) {
    return { ok: false, code: 'EISDIR', error: `${purpose} failed: path points to a directory.` };
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      code: 'EINVAL',
      error: `${purpose} failed: only regular files can be read.`,
    };
  }

  const maxBytes =
    Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : null;
  if (maxBytes !== null && stat.size > maxBytes) {
    return sizeExceededEnvelope(purpose, stat.size, maxBytes);
  }

  let data: Uint8Array;
  try {
    data = await options.fs.readFile(filePath);
  } catch (error) {
    const code = fsErrorCode(error);
    if (code === 'EACCES' || code === 'EPERM') {
      return { ok: false, code, error: `${purpose} failed: file is not readable.` };
    }
    return { ok: false, code, error: `${purpose} failed: ${fsErrorMessage(error)}` };
  }

  const mimeType = options.mimeType ?? mimeTypeForPath(filePath);
  return { ok: true, dataUrl: buildDataUrl(mimeType, data), mimeType, byteSize: stat.size };
}

// ─── Persisted max-MB setting ─────────────────────────────────────────────

/**
 * Persistence surface for the cap setting. `readText` returns the raw file
 * content or null when the file does not exist; `writeAtomic` must replace
 * the target durably (temp file + rename in the real binding).
 */
export interface DataUrlReadMaxStorePort {
  readText(): string | null;
  writeAtomic(json: string): void;
}

/**
 * Official load semantics (main.ts `readPersistedDataUrlReadMaxMb`): parse
 * `{ maxMb }`, clamp it, and fall back to the ship default on ANY failure
 * (missing file, bad JSON, wrong shape).
 */
export function loadPersistedDataUrlReadMaxMb(store: DataUrlReadMaxStorePort): number {
  try {
    const raw = store.readText();
    if (raw === null) return DATA_URL_READ_DEFAULT_MAX_MB;
    const parsed = JSON.parse(raw) as { maxMb?: unknown };
    return clampDataUrlReadMaxMb(parsed?.maxMb);
  } catch {
    return DATA_URL_READ_DEFAULT_MAX_MB;
  }
}

/** Payload shape persisted in `data-url-read-max.json` (official). */
export function serializeDataUrlReadMax(maxMb: number): string {
  return JSON.stringify({ maxMb }, null, 2);
}

export type DataUrlReadMaxSetResult = BinaryReadResult<{
  maxMb: number;
  defaultMaxMb: number;
  maxBytes: number;
}>;

/**
 * Validate a renderer-supplied cap input (fail-closed): finite numbers —
 * and strings the official `Number()` coercion accepts — clamp into the
 * official bounds; everything else is rejected with an error envelope.
 * The official desktop silently maps garbage to the default via the clamp;
 * the typed bridge reports the rejection so a settings UI can surface it.
 */
export function parseDataUrlReadMaxInput(value: unknown): BinaryReadResult<{ maxMb: number }> {
  const reject = (): BinaryReadError => ({
    ok: false,
    code: 'invalid-max-mb',
    error: 'Max data-URL read size must be a number of MB.',
  });

  if (typeof value !== 'number' && typeof value !== 'string') return reject();
  if (typeof value === 'string' && !value.trim()) return reject();

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return reject();

  return { ok: true, maxMb: clampDataUrlReadMaxMb(parsed) };
}
