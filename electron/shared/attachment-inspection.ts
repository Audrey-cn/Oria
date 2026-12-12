/** Content-based classification mirrored from packages/agent-core/src/attachments/inspect.ts. */
type AttachmentKind = 'image' | 'pdf' | 'text' | 'binary';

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
function sniffMimeType(bytes: Uint8Array): string | undefined {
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
function classifyKind(mime: string | undefined): AttachmentKind {
  if (!mime) return 'binary';
  if (mime === 'image/svg+xml') return 'image';
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (mime.startsWith('text/')) return 'text';
  return 'binary';
}

export function inspectAttachment(bytes: Uint8Array) {
  const mime = sniffMimeType(bytes) ?? 'application/octet-stream';
  return { mime, kind: classifyKind(mime) };
}
