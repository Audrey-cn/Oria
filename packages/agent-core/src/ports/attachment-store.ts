/**
 * AttachmentStore port — the multimodal-input persistence boundary.
 *
 * The core defines what an attachment is (contracts/attachments); the concrete
 * store (content-addressed files + SHA256 dedup + a database index) is an
 * Electron-side adapter wired at the composition root. Keeping this a port lets
 * the loop reference attachments by id without knowing where bytes live.
 */

import type { AttachmentRef } from '../contracts/attachments';

export interface AttachmentStore {
  /**
   * Persist bytes (deduplicating by content hash) and return a reference. The
   * adapter sniffs MIME / dimensions and computes the hash.
   */
  put(bytes: Uint8Array, filename?: string): Promise<AttachmentRef>;
  /** Look up a previously stored attachment. */
  get(id: string): Promise<AttachmentRef | undefined>;
  /** Raw bytes for an attachment, or undefined if unknown. */
  getBytes(id: string): Promise<Uint8Array | undefined>;
}
