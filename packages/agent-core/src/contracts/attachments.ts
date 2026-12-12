/**
 * attachments — owned contract for multimodal input (images, PDFs, text).
 *
 * Original New CC implementation. When a user attaches a file, the core needs a
 * stable description of it (kind, MIME, size, image dimensions, content hash)
 * independent of how it is stored or sent to a provider. The Electron store
 * persists bytes and dedupes by hash; the model adapter decides whether to send
 * it as a vision part or fall back to a text placeholder. Both speak these types.
 */

/** Coarse class of an attachment, used for routing/validation/fallback. */
export type AttachmentKind = 'image' | 'pdf' | 'text' | 'binary';

export interface AttachmentMeta {
  kind: AttachmentKind;
  /** Best-effort MIME type (sniffed from content, not the filename). */
  mime: string;
  byteSize: number;
  /** Pixel dimensions for raster images, when decodable. */
  width?: number;
  height?: number;
  /** Lowercase hex content hash (set by the storing adapter). */
  sha256?: string;
}

export interface AttachmentRef {
  id: string;
  meta: AttachmentMeta;
  /** Original filename, when supplied. */
  filename?: string;
}

/** Limits a store/adapter enforces before accepting an attachment. */
export interface AttachmentLimits {
  maxBytes?: number;
  /** Allowed MIME types; when omitted, any sniffed type is allowed. */
  allowedMimes?: string[];
  /** Reject raster images whose longest edge exceeds this many pixels. */
  maxImageEdge?: number;
}

export interface AttachmentValidation {
  ok: boolean;
  /** Human-readable reason when `ok` is false. */
  reason?: string;
}
