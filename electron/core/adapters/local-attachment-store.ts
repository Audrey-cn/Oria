import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  inspectAttachment,
  validateAttachment,
  type AttachmentLimits,
  type AttachmentMeta,
  type AttachmentRef,
  type AttachmentStore,
} from '@oria/agent-core';
import { renameWithRetry } from '../../shared/durable-fs';

interface StoredAttachmentRecord {
  id: string;
  meta: AttachmentMeta;
  filename?: string;
}

interface AttachmentStoreIndex {
  attachments: Record<string, StoredAttachmentRecord>;
}

const ATTACHMENT_ID_PATTERN = /^sha256:[a-f0-9]{64}$/;
const VALID_ATTACHMENT_KINDS = new Set<AttachmentMeta['kind']>(['image', 'pdf', 'text', 'binary']);

function cloneRef(ref: AttachmentRef): AttachmentRef {
  return {
    id: ref.id,
    meta: { ...ref.meta },
    ...(ref.filename ? { filename: ref.filename } : {}),
  };
}

function normalizeFilename(filename?: string): string | undefined {
  const trimmed = filename?.trim();
  if (!trimmed) return undefined;
  const basename = trimmed
    .split(/[\\/]+/)
    .pop()
    ?.trim();
  if (!basename) return undefined;
  let withoutControls = '';
  for (const char of basename) {
    const codePoint = char.codePointAt(0);
    if (codePoint !== undefined && codePoint >= 0x20 && codePoint !== 0x7f) {
      withoutControls += char;
    }
  }
  const normalized = withoutControls.replace(/\s+/g, ' ').slice(0, 255).trim();
  return normalized || undefined;
}

function sanitizeIndex(value: unknown): AttachmentStoreIndex {
  if (!value || typeof value !== 'object') return { attachments: {} };
  const record = value as Record<string, unknown>;
  const rawAttachments = record.attachments;
  if (!rawAttachments || typeof rawAttachments !== 'object' || Array.isArray(rawAttachments)) {
    return { attachments: {} };
  }

  const attachments: Record<string, StoredAttachmentRecord> = {};
  for (const [id, raw] of Object.entries(rawAttachments)) {
    if (!ATTACHMENT_ID_PATTERN.test(id) || !raw || typeof raw !== 'object') continue;
    const attachment = raw as Record<string, unknown>;
    const meta = attachment.meta as Record<string, unknown> | undefined;
    if (
      !meta ||
      typeof meta !== 'object' ||
      typeof meta.kind !== 'string' ||
      !VALID_ATTACHMENT_KINDS.has(meta.kind as AttachmentMeta['kind']) ||
      typeof meta.mime !== 'string' ||
      typeof meta.byteSize !== 'number' ||
      !Number.isFinite(meta.byteSize) ||
      meta.byteSize < 0 ||
      meta.sha256 !== id.slice('sha256:'.length)
    ) {
      continue;
    }
    const safeFilename =
      typeof attachment.filename === 'string' ? normalizeFilename(attachment.filename) : undefined;
    attachments[id] = {
      id,
      meta: {
        kind: meta.kind as AttachmentMeta['kind'],
        mime: meta.mime,
        byteSize: meta.byteSize,
        ...(typeof meta.width === 'number' ? { width: meta.width } : {}),
        ...(typeof meta.height === 'number' ? { height: meta.height } : {}),
        sha256: meta.sha256,
      },
      ...(safeFilename ? { filename: safeFilename } : {}),
    };
  }

  return { attachments };
}

function hashBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * LocalAttachmentStore — Electron-side implementation of the core AttachmentStore port.
 *
 * Attachments are persisted as content-addressed objects:
 *   root/objects/<first-two-sha-chars>/<sha256>
 *
 * The small JSON index keeps only safe metadata (MIME, dimensions, byte size,
 * SHA256, sanitized filename). This gives the UI / model pipeline a stable
 * attachment id without leaking source paths into the core boundary.
 */
export class LocalAttachmentStore implements AttachmentStore {
  private readonly indexPath: string;
  private readonly objectRoot: string;

  constructor(
    private readonly rootDir: string,
    private readonly limits: AttachmentLimits = {}
  ) {
    this.indexPath = path.join(rootDir, 'index.json');
    this.objectRoot = path.join(rootDir, 'objects');
  }

  async put(bytes: Uint8Array, filename?: string): Promise<AttachmentRef> {
    const sha256 = hashBytes(bytes);
    const id = `sha256:${sha256}`;
    const meta: AttachmentMeta = { ...inspectAttachment(bytes), sha256 };
    const validation = validateAttachment(meta, this.limits);
    if (!validation.ok) {
      throw new Error(validation.reason ?? 'Attachment rejected by local store limits.');
    }

    await this.writeObject(sha256, bytes);
    const index = await this.readIndex();
    const existing = index.attachments[id];
    if (existing) return cloneRef(existing);

    const safeFilename = normalizeFilename(filename);
    const ref: AttachmentRef = {
      id,
      meta,
      ...(safeFilename ? { filename: safeFilename } : {}),
    };
    index.attachments[id] = ref;
    await this.writeIndex(index);
    return cloneRef(ref);
  }

  async get(id: string): Promise<AttachmentRef | undefined> {
    if (!ATTACHMENT_ID_PATTERN.test(id)) return undefined;
    const index = await this.readIndex();
    const ref = index.attachments[id];
    return ref ? cloneRef(ref) : undefined;
  }

  async getBytes(id: string): Promise<Uint8Array | undefined> {
    const ref = await this.get(id);
    if (!ref?.meta.sha256) return undefined;
    try {
      return await readFile(this.objectPath(ref.meta.sha256));
      // Missing/corrupt object read is treated as an absent attachment.
    } catch {
      return undefined;
    }
  }

  private objectPath(sha256: string): string {
    return path.join(this.objectRoot, sha256.slice(0, 2), sha256);
  }

  private async writeObject(sha256: string, bytes: Uint8Array): Promise<void> {
    const objectPath = this.objectPath(sha256);
    try {
      await readFile(objectPath);
      return;
    } catch {
      // Missing object: write it below. Other read errors will surface on write.
    }

    await mkdir(path.dirname(objectPath), { recursive: true });
    const tempPath = `${objectPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, bytes);
      await renameWithRetry(tempPath, objectPath);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
  }

  private async readIndex(): Promise<AttachmentStoreIndex> {
    try {
      return sanitizeIndex(JSON.parse(await readFile(this.indexPath, 'utf8')));
      // Unreadable index degrades to an empty attachment set rather than failing startup.
    } catch {
      return { attachments: {} };
    }
  }

  private async writeIndex(index: AttachmentStoreIndex): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
    const tempPath = `${this.indexPath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, `${JSON.stringify(sanitizeIndex(index), null, 2)}\n`, 'utf8');
      await renameWithRetry(tempPath, this.indexPath);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
  }
}
