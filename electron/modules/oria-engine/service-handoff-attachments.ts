import { createHash } from 'node:crypto';
import { inspectAttachment } from '../../shared/attachment-inspection';
import { getLocalAttachmentStore, isLocalAttachmentId } from '../attachments/service';

export async function serializeOriaCoreProfileHandoffAttachments(attachmentIds: string[]) {
  if (!Array.isArray(attachmentIds) || attachmentIds.length > 10) {
    throw new Error('Profile handoff attachments must contain at most 10 files');
  }
  if (new Set(attachmentIds).size !== attachmentIds.length) {
    throw new Error('Profile handoff attachment ids must not contain duplicates');
  }
  if (!attachmentIds.length) return [];
  const store = getLocalAttachmentStore();
  let totalBytes = 0;
  const serialized = [];
  for (const [index, id] of attachmentIds.entries()) {
    if (!isLocalAttachmentId(id)) {
      throw new Error('Profile handoff attachments must use local sha256 ids');
    }
    const ref = await store.get(id);
    if (!ref || ref.id !== id) {
      throw new Error(`Profile handoff attachment ${id} is unavailable`);
    }
    const bytes = await store.getBytes(id);
    if (!bytes) {
      throw new Error(`Profile handoff attachment bytes are unavailable for ${id}`);
    }
    if (bytes.byteLength > 16 * 1024 * 1024) {
      throw new Error(`Profile handoff attachment ${id} exceeds 16 MiB`);
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > 32 * 1024 * 1024) {
      throw new Error('Profile handoff attachments exceed 32 MiB total');
    }
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (`sha256:${digest}` !== id) {
      throw new Error(`Profile handoff attachment bytes changed for ${id}`);
    }
    const storedName = ref.filename
      ?.trim()
      .split(/[\\/]+/)
      .pop()
      ?.trim();
    serialized.push({
      id,
      filename: storedName || `attachment-${index + 1}`,
      mime: inspectAttachment(bytes).mime,
      bytes_base64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
        'base64'
      ),
    });
  }
  return serialized;
}
