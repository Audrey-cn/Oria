/**
 * attachment validate — enforce limits and produce a text fallback.
 *
 * Original New CC implementation. Before an attachment is stored or sent, it is
 * checked against size / MIME / dimension limits. And when a model cannot accept
 * a given modality (no vision, or an unsupported type), the loop sends a concise
 * text placeholder instead of dropping the attachment silently — so the model
 * still knows something was attached.
 */

import type {
  AttachmentMeta,
  AttachmentRef,
  AttachmentLimits,
  AttachmentValidation,
} from '../contracts/attachments';

/** Human-readable byte size, e.g. "12.3 KB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

/** Validate metadata against limits. Returns the first failure reason. */
export function validateAttachment(
  meta: AttachmentMeta,
  limits: AttachmentLimits = {}
): AttachmentValidation {
  if (limits.maxBytes !== undefined && meta.byteSize > limits.maxBytes) {
    return {
      ok: false,
      reason: `Attachment is ${formatBytes(meta.byteSize)}, over the ${formatBytes(
        limits.maxBytes
      )} limit.`,
    };
  }
  if (limits.allowedMimes && !limits.allowedMimes.includes(meta.mime)) {
    return { ok: false, reason: `Unsupported attachment type: ${meta.mime}.` };
  }
  if (
    limits.maxImageEdge !== undefined &&
    meta.width !== undefined &&
    meta.height !== undefined &&
    Math.max(meta.width, meta.height) > limits.maxImageEdge
  ) {
    return {
      ok: false,
      reason: `Image is ${meta.width}×${meta.height}, longest edge over the ${limits.maxImageEdge}px limit.`,
    };
  }
  return { ok: true };
}

/**
 * A concise text placeholder for an attachment, used when the target model can't
 * accept the modality (e.g. no vision support).
 */
export function describeAttachmentForText(ref: AttachmentRef): string {
  const { meta, filename } = ref;
  const name = filename ? `${filename}, ` : '';
  if (meta.kind === 'image') {
    const dims = meta.width && meta.height ? `${meta.width}×${meta.height}, ` : '';
    return `[image attachment: ${name}${dims}${meta.mime}, ${formatBytes(meta.byteSize)}]`;
  }
  return `[${meta.kind} attachment: ${name}${meta.mime}, ${formatBytes(meta.byteSize)}]`;
}
