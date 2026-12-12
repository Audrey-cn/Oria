/**
 * attachment inspect — sniff MIME type and image dimensions from raw bytes.
 *
 * Original New CC implementation. Filenames lie and browsers omit types, so the
 * store classifies attachments from content alone: magic-byte MIME sniffing plus
 * header-only dimension parsing for the common raster formats. Pure and
 * dependency-free (no image library), so it runs anywhere and is fully testable
 * with small byte fixtures.
 */

import type { AttachmentKind, AttachmentMeta } from '../contracts/attachments';

export interface ImageDimensions {
  width: number;
  height: number;
}

function startsWith(bytes: Uint8Array, sig: number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (bytes[offset + i] !== sig[i]) return false;
  }
  return true;
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let s = '';
  for (let i = 0; i < length && offset + i < bytes.length; i += 1) {
    s += String.fromCharCode(bytes[offset + i]);
  }
  return s;
}

function looksLikeText(bytes: Uint8Array): boolean {
  const sample = Math.min(bytes.length, 512);
  if (sample === 0) return true;
  let printable = 0;
  for (let i = 0; i < sample; i += 1) {
    const b = bytes[i];
    // Tab, LF, CR, or printable ASCII / high-byte (UTF-8 continuation).
    if (b === 0x09 || b === 0x0a || b === 0x0d || (b >= 0x20 && b !== 0x7f)) printable += 1;
  }
  return printable / sample > 0.9;
}

/** Detect a MIME type from content. Returns undefined when unrecognized. */
export function sniffMimeType(bytes: Uint8Array): string | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return 'image/gif'; // GIF8
  if (startsWith(bytes, [0x42, 0x4d])) return 'image/bmp'; // BM
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return 'application/pdf'; // %PDF
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && asciiAt(bytes, 8, 4) === 'WEBP') {
    return 'image/webp';
  }
  // Text-based formats: peek at the decoded head.
  const head = asciiAt(bytes, 0, 256).trimStart().toLowerCase();
  if (head.startsWith('<?xml') && head.includes('<svg')) return 'image/svg+xml';
  if (head.startsWith('<svg')) return 'image/svg+xml';
  if (looksLikeText(bytes)) return 'text/plain';
  return undefined;
}

/** Map a MIME type to a coarse attachment kind. */
export function classifyKind(mime: string | undefined): AttachmentKind {
  if (!mime) return 'binary';
  if (mime === 'image/svg+xml') return 'image';
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('text/')) return 'text';
  return 'binary';
}

function readUint32BE(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
function readUint16LE(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8);
}
function readUint16BE(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}
function readInt32LE(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24) | 0;
}

function pngDimensions(b: Uint8Array): ImageDimensions | undefined {
  if (b.length < 24) return undefined;
  return { width: readUint32BE(b, 16), height: readUint32BE(b, 20) };
}

function gifDimensions(b: Uint8Array): ImageDimensions | undefined {
  if (b.length < 10) return undefined;
  return { width: readUint16LE(b, 6), height: readUint16LE(b, 8) };
}

function bmpDimensions(b: Uint8Array): ImageDimensions | undefined {
  if (b.length < 26) return undefined;
  return { width: Math.abs(readInt32LE(b, 18)), height: Math.abs(readInt32LE(b, 22)) };
}

function webpDimensions(b: Uint8Array): ImageDimensions | undefined {
  if (b.length < 30) return undefined;
  const format = asciiAt(b, 12, 4);
  if (format === 'VP8 ') {
    // Lossy: 14-bit width/height at offset 26.
    const width = readUint16LE(b, 26) & 0x3fff;
    const height = readUint16LE(b, 28) & 0x3fff;
    return { width, height };
  }
  if (format === 'VP8L') {
    // Lossless: 1 signature byte (0x2f) then 14-bit width-1 / 14-bit height-1.
    const b0 = b[21];
    const b1 = b[22];
    const b2 = b[23];
    const b3 = b[24];
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height };
  }
  if (format === 'VP8X') {
    // Extended: 24-bit canvas width-1 / height-1 (little-endian) at offset 24.
    const width = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
    const height = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
    return { width, height };
  }
  return undefined;
}

function jpegDimensions(b: Uint8Array): ImageDimensions | undefined {
  // Walk JPEG marker segments looking for a Start-Of-Frame (SOFn).
  let offset = 2; // skip FFD8
  while (offset + 9 <= b.length) {
    if (b[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = b[offset + 1];
    // SOF markers carry dimensions; exclude DHT(C4)/DAC(CC)/RSTn.
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      const height = readUint16BE(b, offset + 5);
      const width = readUint16BE(b, offset + 7);
      return { width, height };
    }
    // Standalone markers without a length payload.
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segLength = readUint16BE(b, offset + 2);
    if (segLength < 2) return undefined;
    offset += 2 + segLength;
  }
  return undefined;
}

/** Parse raster image dimensions from header bytes; undefined if undecodable. */
export function readImageDimensions(bytes: Uint8Array, mime?: string): ImageDimensions | undefined {
  const type = mime ?? sniffMimeType(bytes);
  switch (type) {
    case 'image/png':
      return pngDimensions(bytes);
    case 'image/gif':
      return gifDimensions(bytes);
    case 'image/bmp':
      return bmpDimensions(bytes);
    case 'image/webp':
      return webpDimensions(bytes);
    case 'image/jpeg':
      return jpegDimensions(bytes);
    default:
      return undefined;
  }
}

/** Build attachment metadata from raw bytes (no hashing — the store adds that). */
export function inspectAttachment(bytes: Uint8Array): AttachmentMeta {
  const mime = sniffMimeType(bytes) ?? 'application/octet-stream';
  const kind = classifyKind(mime);
  const meta: AttachmentMeta = { kind, mime, byteSize: bytes.length };
  if (kind === 'image') {
    const dims = readImageDimensions(bytes, mime);
    if (dims) {
      meta.width = dims.width;
      meta.height = dims.height;
    }
  }
  return meta;
}
