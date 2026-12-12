import { hasOriaEnvFlag } from '../../shared/oria-env';
import { app } from 'electron';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  inspectAttachment,
  validateAttachment,
  type AttachmentLimits,
  type AttachmentRef,
  type AttachmentStore,
  type CoreModelFilePart,
  type CoreModelImagePart,
} from '@oria/agent-core';
import { LocalAttachmentStore } from '../../core/adapters/local-attachment-store';

export const DEFAULT_LOCAL_ATTACHMENT_LIMITS: AttachmentLimits = {
  maxBytes: 16 * 1024 * 1024,
  maxImageEdge: 8192,
  allowedMimes: [
    'text/plain',
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'image/bmp',
    'image/svg+xml',
    'application/pdf',
  ],
};

const ATTACHMENT_STORE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/;
let localAttachmentStore: AttachmentStore | null = null;

export function isLocalAttachmentId(value: unknown): value is string {
  return typeof value === 'string' && ATTACHMENT_STORE_ID_PATTERN.test(value);
}

export function getLocalAttachmentStoreRoot(): string {
  const e2eRoot = process.env.NEW_CC_E2E_ATTACHMENT_STORE_ROOT?.trim();
  if (hasOriaEnvFlag('E2E') && e2eRoot && path.isAbsolute(e2eRoot)) {
    return path.normalize(e2eRoot);
  }
  return path.join(app.getPath('userData'), 'attachments');
}

export function getLocalAttachmentStore(): AttachmentStore {
  if (!localAttachmentStore) {
    localAttachmentStore = new LocalAttachmentStore(
      getLocalAttachmentStoreRoot(),
      DEFAULT_LOCAL_ATTACHMENT_LIMITS
    );
  }
  return localAttachmentStore;
}

export async function storeLocalAttachmentBytes(
  bytes: Uint8Array,
  filename?: string
): Promise<AttachmentRef> {
  return getLocalAttachmentStore().put(bytes, filename);
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

function safeAttachmentFilename(filename: string | undefined, fallback: string): string {
  const basename = filename
    ?.trim()
    .split(/[\\/]+/)
    .pop()
    ?.trim();
  if (!basename) return fallback;
  let withoutControls = '';
  for (const char of basename) {
    const codePoint = char.codePointAt(0);
    if (codePoint !== undefined && codePoint >= 0x20 && codePoint !== 0x7f) {
      withoutControls += char;
    }
  }
  return withoutControls.replace(/\s+/g, ' ').slice(0, 255).trim() || fallback;
}

async function imagePartFromStoredAttachment(id: string): Promise<CoreModelImagePart | undefined> {
  if (!isLocalAttachmentId(id)) return undefined;
  const store = getLocalAttachmentStore();
  const ref = await store.get(id);
  if (ref?.meta.kind !== 'image') return undefined;
  const bytes = await store.getBytes(id);
  if (!bytes) return undefined;
  return { image: bytesToBase64(bytes), mediaType: ref.meta.mime };
}

async function imagePartFromFilesystemPath(
  filePath: string
): Promise<CoreModelImagePart | undefined> {
  if (isLocalAttachmentId(filePath)) return undefined;
  try {
    const file = await stat(filePath);
    if (!file.isFile()) return undefined;
    if (
      DEFAULT_LOCAL_ATTACHMENT_LIMITS.maxBytes !== undefined &&
      file.size > DEFAULT_LOCAL_ATTACHMENT_LIMITS.maxBytes
    ) {
      return undefined;
    }
    const bytes = await readFile(filePath);
    const meta = inspectAttachment(bytes);
    if (meta.kind !== 'image') return undefined;
    const validation = validateAttachment(meta, DEFAULT_LOCAL_ATTACHMENT_LIMITS);
    if (!validation.ok) return undefined;
    return { image: bytesToBase64(bytes), mediaType: meta.mime };
  } catch {
    return undefined;
  }
}

export async function collectLocalAttachmentImageParts(
  attachmentPaths?: readonly string[]
): Promise<CoreModelImagePart[]> {
  const parts: CoreModelImagePart[] = [];
  const seen = new Set<string>();
  for (const raw of attachmentPaths ?? []) {
    const attachmentPath = raw.trim();
    if (!attachmentPath || seen.has(attachmentPath)) continue;
    seen.add(attachmentPath);
    const part =
      (await imagePartFromStoredAttachment(attachmentPath)) ??
      (await imagePartFromFilesystemPath(attachmentPath));
    if (part) parts.push(part);
  }
  return parts;
}

async function filePartFromStoredAttachment(id: string): Promise<CoreModelFilePart | undefined> {
  if (!isLocalAttachmentId(id)) return undefined;
  const store = getLocalAttachmentStore();
  const ref = await store.get(id);
  if (ref?.meta.kind !== 'pdf' || ref.meta.mime !== 'application/pdf') return undefined;
  const bytes = await store.getBytes(id);
  if (!bytes) return undefined;
  const meta = inspectAttachment(bytes);
  const validation = validateAttachment(meta, DEFAULT_LOCAL_ATTACHMENT_LIMITS);
  if (!validation.ok || meta.kind !== 'pdf' || meta.mime !== 'application/pdf') return undefined;
  return {
    data: bytesToBase64(bytes),
    mediaType: meta.mime,
    filename: safeAttachmentFilename(ref.filename, 'attachment.pdf'),
  };
}

async function filePartFromFilesystemPath(
  filePath: string
): Promise<CoreModelFilePart | undefined> {
  if (isLocalAttachmentId(filePath)) return undefined;
  try {
    const file = await stat(filePath);
    if (!file.isFile()) return undefined;
    if (
      DEFAULT_LOCAL_ATTACHMENT_LIMITS.maxBytes !== undefined &&
      file.size > DEFAULT_LOCAL_ATTACHMENT_LIMITS.maxBytes
    ) {
      return undefined;
    }
    const bytes = await readFile(filePath);
    const meta = inspectAttachment(bytes);
    const validation = validateAttachment(meta, DEFAULT_LOCAL_ATTACHMENT_LIMITS);
    if (!validation.ok || meta.kind !== 'pdf' || meta.mime !== 'application/pdf') return undefined;
    return {
      data: bytesToBase64(bytes),
      mediaType: meta.mime,
      filename: safeAttachmentFilename(path.basename(filePath), 'attachment.pdf'),
    };
  } catch {
    return undefined;
  }
}

export async function collectLocalAttachmentFileParts(
  attachmentPaths?: readonly string[]
): Promise<CoreModelFilePart[]> {
  const parts: CoreModelFilePart[] = [];
  const seen = new Set<string>();
  for (const raw of attachmentPaths ?? []) {
    const attachmentPath = raw.trim();
    if (!attachmentPath || seen.has(attachmentPath)) continue;
    seen.add(attachmentPath);
    const part =
      (await filePartFromStoredAttachment(attachmentPath)) ??
      (await filePartFromFilesystemPath(attachmentPath));
    if (part) parts.push(part);
  }
  return parts;
}

export function resetLocalAttachmentStoreForTests(): void {
  localAttachmentStore = null;
}
