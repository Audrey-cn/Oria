import { describe, it, expect } from 'vitest';
import {
  sniffMimeType,
  classifyKind,
  readImageDimensions,
  inspectAttachment,
  validateAttachment,
  describeAttachmentForText,
  formatBytes,
} from './index';
import type { AttachmentRef } from '../contracts/attachments';

/** Build a fixed-length buffer, applying byte patches at given offsets. */
function buf(length: number, patches: Record<number, number[]>): Uint8Array {
  const b = new Uint8Array(length);
  for (const [offset, bytes] of Object.entries(patches)) {
    b.set(bytes, Number(offset));
  }
  return b;
}

const PNG = buf(24, {
  0: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  12: [0x49, 0x48, 0x44, 0x52],
  16: [0x00, 0x00, 0x03, 0x20], // width 800 BE
  20: [0x00, 0x00, 0x02, 0x58], // height 600 BE
});
const GIF = buf(10, {
  0: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], // GIF89a
  6: [0x10, 0x00], // width 16 LE
  8: [0x08, 0x00], // height 8 LE
});
const BMP = buf(26, {
  0: [0x42, 0x4d],
  18: [0x14, 0x00, 0x00, 0x00], // width 20 LE
  22: [0x0a, 0x00, 0x00, 0x00], // height 10 LE
});
const JPEG = buf(11, {
  0: [0xff, 0xd8], // SOI
  2: [0xff, 0xc0, 0x00, 0x11, 0x08], // SOF0, len 17, precision 8
  7: [0x02, 0x58], // height 600 BE
  9: [0x03, 0x20], // width 800 BE
});
const WEBP_VP8X = buf(30, {
  0: [0x52, 0x49, 0x46, 0x46], // RIFF
  8: [0x57, 0x45, 0x42, 0x50], // WEBP
  12: [0x56, 0x50, 0x38, 0x58], // VP8X
  24: [0x1f, 0x03, 0x00], // width-1 = 799 → 800
  27: [0x57, 0x02, 0x00], // height-1 = 599 → 600
});

describe('attachment inspect', () => {
  it('sniffs MIME from magic bytes', () => {
    expect(sniffMimeType(PNG)).toBe('image/png');
    expect(sniffMimeType(GIF)).toBe('image/gif');
    expect(sniffMimeType(BMP)).toBe('image/bmp');
    expect(sniffMimeType(JPEG)).toBe('image/jpeg');
    expect(sniffMimeType(WEBP_VP8X)).toBe('image/webp');
    expect(sniffMimeType(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe('application/pdf');
  });

  it('sniffs text and svg from content', () => {
    const text = new TextEncoder().encode('hello, world\nthis is plain text');
    expect(sniffMimeType(text)).toBe('text/plain');
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(sniffMimeType(svg)).toBe('image/svg+xml');
  });

  it('returns undefined for unrecognized binary', () => {
    expect(sniffMimeType(Uint8Array.from([0x00, 0x01, 0x02, 0xff, 0xfe]))).toBeUndefined();
  });

  it('classifies kinds from MIME', () => {
    expect(classifyKind('image/png')).toBe('image');
    expect(classifyKind('image/svg+xml')).toBe('image');
    expect(classifyKind('application/pdf')).toBe('pdf');
    expect(classifyKind('text/markdown')).toBe('text');
    expect(classifyKind('application/octet-stream')).toBe('binary');
    expect(classifyKind(undefined)).toBe('binary');
  });

  it('reads image dimensions for each format', () => {
    expect(readImageDimensions(PNG)).toEqual({ width: 800, height: 600 });
    expect(readImageDimensions(GIF)).toEqual({ width: 16, height: 8 });
    expect(readImageDimensions(BMP)).toEqual({ width: 20, height: 10 });
    expect(readImageDimensions(JPEG)).toEqual({ width: 800, height: 600 });
    expect(readImageDimensions(WEBP_VP8X)).toEqual({ width: 800, height: 600 });
  });

  it('inspectAttachment builds full metadata for an image', () => {
    const meta = inspectAttachment(PNG);
    expect(meta).toMatchObject({
      kind: 'image',
      mime: 'image/png',
      byteSize: 24,
      width: 800,
      height: 600,
    });
  });

  it('inspectAttachment falls back to octet-stream for unknown', () => {
    const meta = inspectAttachment(Uint8Array.from([0x00, 0x01, 0x02]));
    expect(meta.mime).toBe('application/octet-stream');
    expect(meta.kind).toBe('binary');
    expect(meta.width).toBeUndefined();
  });
});

describe('attachment validate', () => {
  it('rejects over-size attachments', () => {
    const meta = inspectAttachment(PNG);
    const v = validateAttachment(meta, { maxBytes: 10 });
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('over the');
  });

  it('rejects disallowed MIME types', () => {
    const v = validateAttachment(inspectAttachment(PNG), { allowedMimes: ['image/jpeg'] });
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('Unsupported');
  });

  it('rejects images over the max edge', () => {
    const v = validateAttachment(inspectAttachment(PNG), { maxImageEdge: 500 });
    expect(v.ok).toBe(false);
    expect(v.reason).toContain('longest edge');
  });

  it('accepts within limits', () => {
    const v = validateAttachment(inspectAttachment(PNG), {
      maxBytes: 1024,
      allowedMimes: ['image/png'],
      maxImageEdge: 4096,
    });
    expect(v.ok).toBe(true);
    expect(v.reason).toBeUndefined();
  });

  it('formatBytes is human readable', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});

describe('attachment text fallback', () => {
  it('describes an image with dimensions', () => {
    const ref: AttachmentRef = {
      id: 'a1',
      filename: 'photo.png',
      meta: inspectAttachment(PNG),
    };
    const text = describeAttachmentForText(ref);
    expect(text).toContain('image attachment');
    expect(text).toContain('photo.png');
    expect(text).toContain('800×600');
    expect(text).toContain('image/png');
  });

  it('describes a non-image attachment', () => {
    const ref: AttachmentRef = {
      id: 'a2',
      meta: { kind: 'pdf', mime: 'application/pdf', byteSize: 2048 },
    };
    const text = describeAttachmentForText(ref);
    expect(text).toContain('pdf attachment');
    expect(text).toContain('2.0 KB');
  });
});
